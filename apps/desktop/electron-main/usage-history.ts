/**
 * Replay only numeric usage snapshots. No transcript, metadata or log path is
 * persisted. Only explicit offline repair uses the full log history.
 */
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";
import type { DailyTokenUsage } from "./domain.js";
import { localDateKey } from "./store.js";
import { ZstdFrameValidator } from "./zstd-frame.js";
export { localDateKey };

type Checkpoint = { sessionId: string; totalTokens: number; updatedAt: string };
export type UsageHistory = {
  daily: DailyTokenUsage[];
  checkpoints: (Checkpoint & { firstAt: string })[];
  totalTokens: number;
  fileCount: number;
  snapshotCount: number;
};

type Reading = { at: number; total: number; last?: number; signature: string };
type HistoryLog = {
  readings: Reading[];
  hasStart?: boolean;
  parentId?: string;
  createdAt?: number;
};

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// An out-of-order parallel response can temporarily lower the total. Only an
// explicit zero or a new counter consisting entirely of this call proves reset.
export function isCounterRegression(previous: number | undefined, current: number, lastUsage?: number): boolean {
  return previous !== undefined && current < previous && current !== 0 && current !== lastUsage;
}

export function tokenDelta(previous: number | undefined, current: number, lastUsage?: number): number {
  if (previous !== undefined && current >= previous) return current - previous;
  if (isCounterRegression(previous, current, lastUsage)) return 0;
  // The first cumulative total may include an inherited or unavailable history.
  return valid(lastUsage) && lastUsage <= current ? lastUsage : 0;
}

function sessionIdFromPath(file: string): string {
  const base = path.basename(file).replace(/\.jsonl(?:\.zst)?$/, "");
  return base.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)?.[0] ?? base;
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(directory: string, optional = false): Promise<void> {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch(error => {
      if (optional && error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      if (entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name)) files.push(file);
    }
  }
  await walk(path.join(root, "sessions"), true);
  await walk(path.join(root, "archived_sessions"), true);
  return files;
}

const tokenMarker = Buffer.from('"token_count"');
const metaMarker = Buffer.from('"session_meta"');
const maxRecordBytes = 1024 * 1024;

function readRecord(log: HistoryLog, line: Buffer, partial = false): void {
  if (!line.includes(tokenMarker) && !line.subarray(0, 256).includes(metaMarker)) return;
  let event;
  try {
    event = JSON.parse(line.toString("utf8"));
  } catch {
    if (partial) return;
    throw new Error("Invalid Codex usage record");
  }
  if (event?.type === "session_meta") {
    if (!log.readings.length && event.payload && typeof event.payload === "object") log.hasStart = true;
    const parent = event.payload?.forked_from_id;
    if (typeof parent === "string" && parent && !log.parentId) {
      log.parentId = parent;
      log.createdAt = Date.parse(event.timestamp);
    }
    return;
  }
  if (event?.type !== "event_msg" || event.payload?.type !== "token_count") return;
  const usage = event.payload.info?.total_token_usage ?? event.payload.total_token_usage;
  if (!usage) return; // rate-limit-only event
  const at = Date.parse(event.timestamp);
  if (!valid(usage.total_tokens) || !Number.isFinite(at)) throw new Error("Invalid Codex token snapshot");
  const last = event.payload.info?.last_token_usage ?? event.payload.last_token_usage;
  const signature = [usage, last].flatMap(value => [
    value?.total_tokens, value?.input_tokens, value?.cached_input_tokens,
    value?.output_tokens, value?.reasoning_output_tokens
  ]).join(",");
  log.readings.push({
    at, total: usage.total_tokens, last: valid(last?.total_tokens) ? last.total_tokens : undefined, signature
  });
}

async function readLog(file: string): Promise<HistoryLog> {
  const log: HistoryLog = { readings: [] };
  const compressed = file.endsWith(".zst");
  const { size } = await fs.promises.stat(file);
  if (!size && !compressed) return log;
  if (compressed && !size) throw new Error("Empty zstd archive");
  const input = fs.createReadStream(file, { end: size - 1, highWaterMark: 512 * 1024 });
  let expanded = 0;
  async function collect(source: AsyncIterable<Buffer>): Promise<void> {
    let parts: Buffer[] = [];
    let length = 0;
    for await (const chunk of source) {
      expanded += chunk.length;
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
        length += part.length;
        if (length <= maxRecordBytes) {
          if (newline < 0) parts.push(part);
          else readRecord(log, parts.length ? Buffer.concat([...parts, part], length) : part);
        } else {
          // Large response items (e.g. image payloads) are not usage events.
          const head = (parts[0] ?? part).subarray(0, 512);
          if (head.includes(tokenMarker) || head.includes(metaMarker)) throw new Error("Oversize Codex usage record");
        }
        if (newline < 0) break;
        start = newline + 1;
        length = 0;
        parts = [];
      }
    }
    if (length && length <= maxRecordBytes) readRecord(log, Buffer.concat(parts), !compressed);
  }
  if (compressed) {
    if (typeof zlib.createZstdDecompress !== "function") {
      input.destroy();
      throw new Error("Zstd support is required to read Codex archives");
    }
    const decoder = zlib.createZstdDecompress({ chunkSize: 512 * 1024 });
    const frame = new ZstdFrameValidator();
    await pipeline(input, async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        frame.push(chunk);
        yield chunk;
      }
    }, decoder, collect);
    frame.finish(expanded);
    if (decoder.bytesWritten !== size) throw new Error("Codex archive changed during scan");
  } else {
    await pipeline(input, collect);
    if (expanded !== size) throw new Error("Codex log changed during scan");
  }
  return log;
}

// Forks can replay a contiguous portion of the parent, with timestamps rewritten
// to the fork time. Match the numerical usage fields against every possible start.
function inheritedCount(child: HistoryLog, parent?: HistoryLog): number {
  const points = child.readings;
  if (!points.length) return 0;
  if (!parent?.readings.length) {
    if (child.parentId && points.length > 1 &&
        (!Number.isFinite(child.createdAt) || points[1].at <= child.createdAt! + 1000)) {
      throw new Error("Missing parent usage history for a possible fork replay");
    }
    return 0;
  }
  const source = parent.readings;
  let best = 0;
  for (let i = 0; i + best < source.length && best < points.length; i++) {
    if (source[i].signature !== points[0].signature) continue;
    let length = 1;
    while (length < points.length && source[i + length]?.signature === points[length].signature) length++;
    best = Math.max(best, length);
  }
  return best;
}

function replay(log: HistoryLog, inherited: number, add: (at: number, delta: number) => void): Reading | undefined {
  // A fork can rewrite the whole inherited prefix to a single timestamp.
  // Its final copied counter is the baseline, including a reset inside that prefix.
  let previous = inherited ? log.readings[inherited - 1] : undefined;
  for (let i = inherited; i < log.readings.length; i++) {
    const point = log.readings[i];
    if (previous && (point.at < previous.at || (point.at === previous.at && point.total <= previous.total))) continue;
    if (isCounterRegression(previous?.total, point.total, point.last)) continue;
    const delta = tokenDelta(previous?.total, point.total, point.last);
    if (delta) add(point.at, delta);
    previous = point;
  }
  return previous;
}

export async function scanUsageHistory(
  codexRoot: string, required: readonly Checkpoint[] = [], recordedDates: readonly string[] = []
): Promise<UsageHistory> {
  const files = await listFiles(codexRoot);
  const sessions = new Map<string, HistoryLog>();
  let snapshotCount = 0;
  for (const file of files) {
    const log = await readLog(file);
    snapshotCount += log.readings.length;
    if (!log.readings.length) continue;
    const id = sessionIdFromPath(file);
    const existing = sessions.get(id);
    if (existing) {
      // An archive and a live copy share their filename UUID. Merge their
      // timelines rather than summing, keeping both sides of a partial copy.
      // Preserve append order (including stale snapshots) whenever one copy
      // contains the other. Sorting an identical replay can turn a stale
      // lower counter into a reset and award the same tokens again.
      const key = (p: Reading) => p.at + ":" + p.signature;
      const seen = new Set(existing.readings.map(key));
      const extra = log.readings.filter(p => !seen.has(key(p)));
      if (extra.length) {
        const other = new Set(log.readings.map(key));
        if (existing.readings.every(p => other.has(key(p)))) {
          existing.readings = log.readings;
        } else {
          const ordered = (points: Reading[]) => points.every((p, i) => !i || points[i - 1].at <= p.at);
          if (!ordered(log.readings) || !ordered(existing.readings)) {
            throw new Error("Cannot merge conflicting Codex usage history");
          }
          existing.readings = existing.readings.concat(extra).sort((a, b) => a.at - b.at);
        }
      }
      existing.hasStart ||= log.hasStart;
      existing.parentId ??= log.parentId;
      existing.createdAt ??= log.createdAt;
    } else sessions.set(id, log);
  }
  for (const checkpoint of required) {
    const at = Date.parse(checkpoint.updatedAt);
    const session = sessions.get(checkpoint.sessionId);
    if (!session?.readings.some(p => p.at === at && p.total === checkpoint.totalTokens)) {
      throw new Error("Missing Codex usage history for an existing checkpoint");
    }
    // The last reading may survive truncation. Never replace existing usage
    // from a tail with no session header and an unexplained opening balance.
    const first = session.readings[0];
    if (!session.hasStart && first.total !== 0 && first.total !== first.last) {
      throw new Error("Missing start of Codex session for an existing checkpoint");
    }
  }
  // Even a log with a valid header and final checkpoint can be missing its
  // middle. Refuse to erase a previously active day with no raw observations.
  // A copied or stale reading still proves the date exists, even if it earns 0.
  const unverifiedDates = new Set(recordedDates);
  for (const log of sessions.values()) {
    if (!unverifiedDates.size) break;
    for (const point of log.readings) unverifiedDates.delete(localDateKey(new Date(point.at)));
  }
  if (unverifiedDates.size) throw new Error("Missing Codex observations for existing usage dates");
  const days = new Map<string, number>();
  const checkpoints: UsageHistory["checkpoints"] = [];
  let totalTokens = 0;
  for (const [id, log] of sessions) {
    const inherited = log.parentId ? inheritedCount(log, sessions.get(log.parentId)) : 0;
    const last = replay(log, inherited, (at, delta) => {
      const date = localDateKey(new Date(at));
      days.set(date, (days.get(date) ?? 0) + delta);
      totalTokens += delta;
      if (!Number.isSafeInteger(totalTokens)) throw new Error("Invalid aggregate Codex token count");
    })!;
    checkpoints.push({
      sessionId: id, totalTokens: last.total,
      firstAt: new Date(log.readings[0].at).toISOString(), updatedAt: new Date(last.at).toISOString()
    });
  }
  const daily = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([localDate, totalTokens]) => ({ localDate, totalTokens }));
  return { daily, checkpoints, totalTokens, fileCount: files.length, snapshotCount };
}
