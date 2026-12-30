/**
 * Codex 本地监控：只提取生命周期、调用状态和 token 数字。
 * Local Codex monitor: extracts lifecycle, call state, and token numbers only.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isAccountReader } from "./account-usage.js";
import type {
  CodexMonitorSnapshot,
  CodexStatus
} from "./domain.js";

const execFileAsync = promisify(execFile);
const pollIntervalMs = 2_000;
const processCacheMs = 5_000;
const recentActivityMs = 120_000;
const terminalStateHoldMs = 8_000;
const inventoryRefreshMs = 30_000;
const initialTailBytes = 16 * 1024 * 1024;
const maxFiles = 12;

export type WaitingReason = "approval" | "input";
type ActivePhase = Extract<CodexStatus, "thinking" | "working">;

type PendingCall = {
  reason: WaitingReason;
  startedAt: number;
};

type SessionCursor = {
  filePath: string;
  sessionId: string;
  offset: number;
  skipPartial: boolean;
  lastActivity: number;
  activeTurnId: string | null;
  activePhase: ActivePhase;
  terminalStatus: "completed" | "failed" | null;
  terminalAt: number;
  tokenSeen: boolean;
  pendingCalls: Map<string, PendingCall>;
};

type CodexMonitorOptions = {
  onToken: (sessionId: string, totalTokens: number, occurredAt: Date) => void;
  onCompletedTask: (eventKey: string, sessionId: string, occurredAt: Date, inferred: boolean) => void;
  runBatch?: (write: () => void) => void;
  onUpdate: (snapshot: CodexMonitorSnapshot) => void;
};

type SessionFile = {
  filePath: string;
  mtimeMs: number;
  archived: boolean;
};

function sessionIdFromPath(filePath: string): string {
  const match = path
    .basename(filePath)
    .match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
  return match?.[1] ?? path.basename(filePath, ".jsonl");
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

function parseObject(text: string): JsonObject | null {
  try {
    return object(JSON.parse(text));
  } catch {
    return null;
  }
}

function stringId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function waitingCall(payload: JsonObject): WaitingReason | null {
  const name = stringId(payload.name);
  if (name?.includes("request_user_input")) return "input";
  if (name !== "exec_command") return null;
  const args = typeof payload.arguments === "string"
    ? parseObject(payload.arguments) : object(payload.arguments);
  return args?.sandbox_permissions === "require_escalated" ? "approval" : null;
}

export function classifyWaitingCall(line: string): WaitingReason | null {
  const payload = object(parseObject(line)?.payload);
  return payload && (payload.type === "function_call" || payload.type === "custom_tool_call")
    ? waitingCall(payload) : null;
}

export function waitingReasonToStatus(
  _reason: WaitingReason
): Extract<CodexStatus, "waiting"> {
  return "waiting";
}

function turnActivity(payload: JsonObject): ActivePhase | null {
  switch (payload.type) {
    case "message": return payload.role === "assistant" ? "thinking" : null;
    case "agent_reasoning":
    case "agent_message":
    case "reasoning":
    case "function_call_output":
    case "custom_tool_call_output":
      return "thinking";
    case "function_call":
    case "custom_tool_call":
      return "working";
    default: return null;
  }
}

export function classifyTurnActivity(line: string): ActivePhase | null {
  const payload = object(parseObject(line)?.payload);
  return payload ? turnActivity(payload) : null;
}

function missingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export function isWindowsCodexProcess(line: string, ownReader = isAccountReader): boolean {
  // tasklist /FO CSV starts with an image name and a PID, even on localized Windows.
  const match = /^\s*"codex(?:\.exe)?","(\d+)"/i.exec(line);
  return !!match && !ownReader(Number(match[1]));
}

export function isExternalCodexProcess(line: string): boolean {
  // The short-lived app-server started by Ola must not make Codex look open.
  const fields = /^\s*(\d+)\s+(.+)$/.exec(line);
  if (!fields || Number(fields[1]) === process.pid) return false;
  const executable = fields[2].trim();
  const basename = path.basename(executable).toLowerCase();
  return basename === "codex" || basename.startsWith("codex helper") ||
    /\/codex\.app\/contents\/macos\//i.test(executable);
}

async function collectJsonlFiles(root: string, archived: boolean, depth = 0): Promise<SessionFile[]> {
  if (depth > 5) return [];
  const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(error => {
    if (missingFile(error)) return [];
    throw error;
  });
  const files: SessionFile[] = [];
  for (let i = 0; i < entries.length; i += 32) {
    const batch = entries.slice(i, i + 32);
    for (const entry of batch) {
      if (entry.isDirectory()) {
        files.push(...await collectJsonlFiles(path.join(root, entry.name), archived, depth + 1));
      }
    }
    await Promise.all(batch.filter(entry => entry.isFile() && entry.name.endsWith(".jsonl")).map(async entry => {
      const filePath = path.join(root, entry.name);
      try {
        const { mtimeMs } = await fs.promises.stat(filePath);
        files.push({ filePath, mtimeMs, archived });
      } catch (error) {
        if (!missingFile(error)) throw error;
      }
    }));
  }
  return files;
}

export class CodexMonitor {
  private readonly options: CodexMonitorOptions;
  private readonly codexRoot = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), ".codex");
  private readonly sessionsRoot = path.join(this.codexRoot, "sessions");
  private readonly archivedRoot = path.join(this.codexRoot, "archived_sessions");
  private readonly cursors = new Map<string, SessionCursor>();
  private sessionFiles: SessionFile[] = [];
  private inventoryUpdatedAt = 0;
  private processCheckedAt = 0;
  private processRunning = false;
  private timer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;
  private stopped = false;
  private readonly retryFiles = new Set<string>();
  private liveSince = Date.now();
  private publishedDay = "";
  private retryUpdate = false;
  private snapshot: CodexMonitorSnapshot = {
    connectionStatus: "not_running",
    codexStatus: "idle",
    tokenDataAvailable: false,
    updatedAt: new Date(0).toISOString()
  };

  constructor(options: CodexMonitorOptions) {
    this.options = options;
  }

  start(): void {
    if (this.timer) {
      return;
    }

    this.stopped = false;
    void this.poll(true);
    this.timer = setInterval(() => {
      void this.poll(false);
    }, pollIntervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async reconnect(): Promise<void> {
    if (this.polling) await this.polling;
    this.processCheckedAt = 0;
    await this.poll(true);
  }

  private async detectCodexProcess(): Promise<boolean> {
    if (Date.now() - this.processCheckedAt < processCacheMs) {
      return this.processRunning;
    }

    this.processCheckedAt = Date.now();
    try {
      if (process.platform === "win32") {
        const { stdout } = await execFileAsync("tasklist.exe", [
          "/FO",
          "CSV",
          "/NH"
        ], { windowsHide: true, timeout: 5_000 });
        this.processRunning = stdout.split(/\r?\n/).some(line => isWindowsCodexProcess(line));
      } else {
        const { stdout } = await execFileAsync("/bin/ps", ["-axo", "ppid=,comm="]);
        this.processRunning = stdout.split(/\r?\n/).some(isExternalCodexProcess);
      }
    } catch {
      this.processRunning = false;
    }

    return this.processRunning;
  }

  private async refreshSessionInventory(force: boolean): Promise<void> {
    const now = Date.now();
    if (!force && now - this.inventoryUpdatedAt < inventoryRefreshMs) return;

    const candidates = (await Promise.all([
      collectJsonlFiles(this.sessionsRoot, false),
      collectJsonlFiles(this.archivedRoot, true)
    ])).flat().sort((left, right) =>
      Number(left.archived) - Number(right.archived) || right.mtimeMs - left.mtimeMs
    );
    // Keep the bounded historical tail, but never evict a file while it is
    // active, changed since our previous scan, or awaiting a failed write.
    const since = Math.min(this.inventoryUpdatedAt || now, now - recentActivityMs);
    this.sessionFiles = candidates.filter(({ filePath, mtimeMs, archived }, index) => {
      if (index < maxFiles || mtimeMs >= since || this.retryFiles.has(filePath)) return true;
      const cursor = this.cursors.get(filePath);
      return !archived && cursor && this.sessionStatus(cursor, now, false) !== "idle";
    }).sort((left, right) => right.mtimeMs - left.mtimeMs);
    this.inventoryUpdatedAt = now;

    const paths = new Set(this.sessionFiles.map(file => file.filePath));
    for (const path of this.cursors.keys()) {
      if (!paths.has(path)) this.cursors.delete(path);
    }
    for (const path of this.retryFiles) {
      if (!paths.has(path)) this.retryFiles.delete(path);
    }
  }

  private cursorFor(filePath: string): SessionCursor {
    const existing = this.cursors.get(filePath);
    if (existing) {
      return existing;
    }

    const cursor: SessionCursor = {
      filePath,
      sessionId: sessionIdFromPath(filePath),
      offset: -1,
      skipPartial: false,
      lastActivity: 0,
      activeTurnId: null,
      activePhase: "thinking",
      terminalStatus: null,
      terminalAt: 0,
      tokenSeen: false,
      pendingCalls: new Map()
    };
    this.cursors.set(filePath, cursor);
    return cursor;
  }

  private async readSession(filePath: string): Promise<boolean> {
    const stat = await fs.promises.stat(filePath);
    let cursor = this.cursorFor(filePath);
    if (this.stopped || stat.size === cursor.offset) return false;
    if (cursor.offset < 0 || stat.size < cursor.offset) {
      // Read the byte before the initial tail so a record exactly on the
      // boundary survives. Never skip a backlog appended to an open file.
      this.cursors.delete(filePath);
      cursor = this.cursorFor(filePath);
      cursor.offset = Math.max(0, stat.size - initialTailBytes);
      cursor.skipPartial = cursor.offset > 0;
    }
    if (stat.size <= cursor.offset) return false;

    const stream = fs.createReadStream(filePath, {
      start: cursor.offset - Number(cursor.skipPartial), end: stat.size - 1,
      highWaterMark: 128 * 1024
    });
    let offset = cursor.offset - Number(cursor.skipPartial);
    let skipping = cursor.skipPartial;
    let carry: Buffer[] = [];
    let carriedBytes = 0;
    let changed = false;
    let lastYield = performance.now();
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (this.stopped) return changed;
      let start = 0;
      while (start < chunk.length) {
        if (performance.now() - lastYield >= 8) {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (this.stopped) return changed;
          lastYield = performance.now();
        }
        const draft = { ...cursor, pendingCalls: new Map(cursor.pendingCalls) };
        const writes: Array<() => void> = [];
        let batchChanged = false;
        for (let i = 0; i < 64 && start < chunk.length; i++) {
          const end = chunk.indexOf(10, start);
          if (end < 0) {
            if (!skipping) {
              const rest = chunk.subarray(start);
              carriedBytes += rest.length;
              if (carriedBytes > initialTailBytes) {
                skipping = true;
                carry = [];
              } else carry.push(rest);
            }
            start = chunk.length;
            break;
          }
          if (!skipping) {
            const part = chunk.subarray(start, end);
            const line = carry.length ? Buffer.concat([...carry, part]) : part;
            batchChanged = this.processEventLine(line.toString("utf8"), draft, writes) || batchChanged;
          }
          skipping = false;
          carry = [];
          carriedBytes = 0;
          start = end + 1;
          draft.offset = offset + start;
          draft.skipPartial = false;
        }

        // No await within the transaction. A failed batch leaves both the
        // last complete byte offset and pending turn state untouched.
        if (writes.length) {
          const apply = () => { for (const write of writes) write(); };
          if (this.options.runBatch) this.options.runBatch(apply);
          else apply();
        }
        Object.assign(cursor, draft);
        changed ||= batchChanged;
      }
      offset += chunk.length;
    }
    // Any unfinished final line is re-read on the next poll. This also
    // avoids retaining raw conversation data in memory between polls.
    return changed;
  }

  private processEventLine(line: string, cursor: SessionCursor, writes: Array<() => void>): boolean {
    const event = parseObject(line);
    if (!event || (event.type !== "event_msg" && event.type !== "response_item")) return false;
    const payload = object(event.payload);
    if (!payload || typeof event.timestamp !== "string") return false;
    const occurredAt = new Date(event.timestamp);
    const at = occurredAt.getTime();
    if (!Number.isFinite(at)) return false;

    const sessionId = cursor.sessionId;
    const turnId = stringId(payload.turn_id);
    if (event.type === "event_msg") {
      switch (payload.type) {
        case "task_started":
          cursor.activeTurnId = turnId ?? "start@" + occurredAt.toISOString();
          cursor.activePhase = "thinking";
          cursor.lastActivity = at;
          cursor.terminalStatus = null;
          cursor.terminalAt = 0;
          cursor.pendingCalls.clear();
          return true;
        case "task_complete":
        case "turn_aborted": {
          const completed = payload.type === "task_complete";
          if (completed) {
            const id = turnId ?? cursor.activeTurnId ?? "end@" + occurredAt.toISOString();
            const key = sessionId + ":" + id + ":completed";
            writes.push(() => this.options.onCompletedTask(key, sessionId, occurredAt, !turnId));
          }
          if (cursor.activeTurnId && turnId && cursor.activeTurnId !== turnId &&
              !cursor.activeTurnId.startsWith("start@")) return completed;
          cursor.activeTurnId = null;
          cursor.pendingCalls.clear();
          cursor.terminalStatus = completed ? "completed" : "failed";
          cursor.terminalAt = at;
          return true;
        }
        case "token_count": {
          const info = object(payload.info);
          const total = object(info?.total_token_usage ?? payload.total_token_usage)?.total_tokens;
          if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) return false;
          cursor.tokenSeen = true;
          if (cursor.activeTurnId) cursor.lastActivity = at;
          writes.push(() => this.options.onToken(sessionId, total, occurredAt));
          return true;
        }
      }
    }

    const activity = turnActivity(payload);
    const phaseChanged = Boolean(cursor.activeTurnId && activity && cursor.activePhase !== activity);
    if (activity && cursor.activeTurnId) {
      cursor.activePhase = activity;
      cursor.lastActivity = at;
    }
    if (event.type !== "response_item") return phaseChanged;
    const callId = stringId(payload.call_id);
    if (!callId) return phaseChanged;
    if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      return cursor.pendingCalls.delete(callId) || phaseChanged;
    }
    if (activity === "working") {
      const reason = waitingCall(payload);
      if (reason) {
        cursor.pendingCalls.set(callId, { reason, startedAt: at });
        return true;
      }
    }
    return phaseChanged;
  }

  private sessionStatus(cursor: SessionCursor, now: number, archived: boolean): CodexStatus {
    if (!archived) {
      const pendingCalls = [...cursor.pendingCalls.values()];
      const activeWaitingCall = pendingCalls.find((call) => {
        const activeWindowMs =
          call.reason === "input" ? 24 * 60 * 60 * 1000 : 15_000;
        return now - call.startedAt <= activeWindowMs;
      });
      if (activeWaitingCall) {
        return waitingReasonToStatus(activeWaitingCall.reason);
      }
      // A stale start in an initial tail does not prove there is a live
      // task. Keep long tasks observed in this run, even between tool outputs.
      if (cursor.activeTurnId &&
          (cursor.lastActivity >= this.liveSince || now - cursor.lastActivity <= recentActivityMs)) {
        return cursor.activePhase;
      }
    }
    if (
      cursor.terminalStatus &&
      now - cursor.terminalAt <= terminalStateHoldMs
    ) {
      return cursor.terminalStatus;
    }
    return "idle";
  }

  private aggregateStatus(now: number): CodexStatus {
    const statuses = this.sessionFiles.flatMap(({ filePath, archived }) => {
      const cursor = this.cursors.get(filePath);
      return cursor ? [this.sessionStatus(cursor, now, archived)] : [];
    });
    // 多会话只发布一个最高优先级状态；归档会话不能贡献持续工作/等待态。
    // Publish one priority state across sessions; archived cursors cannot stay active.
    const priority: CodexStatus[] = [
      "waiting",
      "failed",
      "completed",
      "working",
      "thinking",
      "idle"
    ];
    return priority.find((status) => statuses.includes(status)) ?? "idle";
  }

  private publish(next: CodexMonitorSnapshot, dataChanged: boolean): void {
    const statusChanged =
      next.connectionStatus !== this.snapshot.connectionStatus ||
      next.codexStatus !== this.snapshot.codexStatus ||
      next.tokenDataAvailable !== this.snapshot.tokenDataAvailable;

    const today = new Date().toDateString();
    if (this.stopped || (!statusChanged && !dataChanged && !this.retryUpdate && today === this.publishedDay)) return;
    this.snapshot = { ...next, updatedAt: new Date().toISOString() };
    try {
      this.options.onUpdate(this.snapshot);
      this.publishedDay = today;
      this.retryUpdate = false;
    } catch {
      // Even the failure notification may encounter a locked database.
      // Retry delivery without rejecting a background timer promise.
      this.retryUpdate = true;
    }
  }

  private poll(force: boolean): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.polling ??= this.runPoll(force).finally(() => { this.polling = null; });
    return this.polling;
  }

  private async runPoll(force: boolean): Promise<void> {
    try {
      const processRunning = await this.detectCodexProcess();
      await this.refreshSessionInventory(force);
      if (this.stopped) return;
      const latestMtime = this.sessionFiles[0]?.mtimeMs ?? 0;
      const hasRecentActivity = Date.now() - latestMtime <= recentActivityMs;

      if (!processRunning && !hasRecentActivity && !this.retryFiles.size) {
        this.liveSince = Date.now();
        this.publish(
          {
            connectionStatus: "not_running",
            codexStatus: "idle",
            tokenDataAvailable: this.snapshot.tokenDataAvailable,
            updatedAt: this.snapshot.updatedAt
          },
          false
        );
        return;
      }

      if (!fs.existsSync(this.sessionsRoot) || this.sessionFiles.length === 0) {
        this.publish(
          {
            connectionStatus: "connection_failed",
            codexStatus: "idle",
            tokenDataAvailable: this.snapshot.tokenDataAvailable,
            updatedAt: this.snapshot.updatedAt
          },
          false
        );
        return;
      }

      let dataChanged = false;
      let failed = false;
      for (const { filePath } of this.sessionFiles) {
        if (this.stopped) return;
        try {
          dataChanged = await this.readSession(filePath) || dataChanged;
          this.retryFiles.delete(filePath);
        } catch (error) {
          if (missingFile(error)) {
            this.inventoryUpdatedAt = 0;
            this.cursors.delete(filePath);
            continue;
          }
          // A transient lock on one session must not starve the others.
          this.retryFiles.add(filePath);
          failed = true;
        }
      }

      this.publish(
        {
          connectionStatus: failed ? "connection_failed" : "connected",
          codexStatus: failed ? "idle" : this.aggregateStatus(Date.now()),
          tokenDataAvailable:
            this.snapshot.tokenDataAvailable ||
            [...this.cursors.values()].some((cursor) => cursor.tokenSeen),
          updatedAt: this.snapshot.updatedAt
        },
        dataChanged
      );
    } catch {
      this.publish(
        {
          connectionStatus: "connection_failed",
          codexStatus: "idle",
          tokenDataAvailable: this.snapshot.tokenDataAvailable,
          updatedAt: this.snapshot.updatedAt
        },
        false
      );
    }
  }
}
