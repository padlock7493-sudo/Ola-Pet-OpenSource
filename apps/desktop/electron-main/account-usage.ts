import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type AccountUsage = {
  lifetimeTokens: number | null;
  daily: { startDate: string; tokens: number }[] | null;
};

function validTokens(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Treat the service's date as a calendar label, without local timezone conversion.
function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseDaily(rows: unknown): AccountUsage["daily"] {
  if (!Array.isArray(rows) || !rows.length) return null;
  const dates = new Set<string>();
  const daily = [];
  for (const row of rows) {
    const { startDate, tokens } = row ?? {};
    if (!validDate(startDate) || dates.has(startDate) || !validTokens(tokens)) return null;
    dates.add(startDate);
    daily.push({ startDate, tokens });
  }
  return daily;
}

function parseUsage(result: unknown): AccountUsage | null {
  if (!result || typeof result !== "object") return null;
  const { summary, dailyUsageBuckets } = result as {
    summary?: { lifetimeTokens?: unknown }; dailyUsageBuckets?: unknown;
  };
  const lifetimeTokens = validTokens(summary?.lifetimeTokens) ? summary.lifetimeTokens : null;
  const daily = parseDaily(dailyUsageBuckets);
  return lifetimeTokens === null && !daily ? null : { lifetimeTokens, daily };
}

export function annualAccountUsage(usage: AccountUsage | null, throughDate: string): {
  annualTokens: number | null; usageThroughDate: string | null;
} {
  const unavailable = { annualTokens: null, usageThroughDate: null };
  const daily = parseDaily(usage?.daily);
  if (!daily || !validDate(throughDate)) return unavailable;
  const year = throughDate.slice(0, 4);
  let annualTokens = 0;
  let usageThroughDate = "";
  for (const { startDate, tokens } of daily) {
    if (!startDate.startsWith(year) || startDate > throughDate) continue;
    annualTokens += tokens;
    if (!Number.isSafeInteger(annualTokens)) return unavailable;
    if (startDate > usageThroughDate) usageThroughDate = startDate;
  }
  return usageThroughDate ? { annualTokens, usageThroughDate } : unavailable;
}

// Query the registered package instead of scanning WindowsApps or guessing a
// versioned folder. An Explorer launch need not inherit the Codex terminal PATH.
function windowsDesktopCli(): string[] {
  try {
    const koffi: typeof import("koffi", { with: { "resolution-mode": "import" } }) = require("koffi");
    const kernel = koffi.load("kernel32.dll");
    const packages = kernel.func("int32_t __stdcall GetPackagesByPackageFamily(const char16_t *family, _Inout_ uint32_t *count, void *names, _Inout_ uint32_t *length, void *buffer)");
    const location = kernel.func("int32_t __stdcall GetPackagePathByFullName(const char16_t *name, _Inout_ uint32_t *length, void *path)");
    const family = "OpenAI.Codex_2p2nqsd0c76g0";
    const moreData = 122; // ERROR_INSUFFICIENT_BUFFER
    const count = [0], chars = [0];
    if (packages(family, count, null, chars, null) !== moreData || !count[0]) return [];
    const names = Buffer.alloc(count[0] * koffi.sizeof("void *"));
    const buffer = Buffer.alloc(chars[0] * 2);
    if (packages(family, count, names, chars, buffer) !== 0) return [];
    const paths: string[] = [];
    for (const name of buffer.toString("utf16le").split("\0").filter(Boolean)) {
      const length = [0];
      if (location(name, length, null) !== moreData) continue;
      const folder = Buffer.alloc(length[0] * 2);
      if (location(name, length, folder) === 0) {
        const root = folder.toString("utf16le").split("\0")[0];
        if (path.isAbsolute(root)) paths.push(path.join(root, "app", "resources", "codex.exe"));
      }
    }
    return paths;
  } catch {
    return []; // No Store package or package APIs. Try the standalone CLI.
  }
}

function windowsClis(home: string): string[] {
  const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const candidates = [
    ...windowsDesktopCli(),
    path.join(local, "Programs/OpenAI/Codex/bin/codex.exe"),
    path.join(home, ".codex/packages/standalone/current/bin/codex.exe"),
    path.join(home, ".codex/bin/codex.exe"), path.join(home, ".local/bin/codex.exe")
  ];
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const npm = path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"),
    "npm/node_modules/@openai/codex");
  const vendor = path.join("vendor", arch + "-pc-windows-msvc", "codex", "codex.exe");
  candidates.push(path.join(npm, "node_modules/@openai/codex-win32-" + process.arch, vendor),
    path.join(npm, vendor));
  return candidates.filter(file => path.isAbsolute(file));
}

// Keep the PID through an in-flight tasklist snapshot (timeout 5 seconds).
const accountReaders = new Set<number>();
export function isAccountReader(pid: number): boolean {
  return accountReaders.has(pid);
}

function codexExecutable(home: string): string | null {
  // A Finder launch has a minimal PATH. Never search the current project or run a shell.
  const override = process.env.OLA_CODEX_CLI;
  if (override !== undefined) return path.isAbsolute(override) ? override : null;
  const candidates = process.platform === "win32" ? windowsClis(home) : [
    ...["/Applications", path.join(home, "Applications")].flatMap(root => [
      path.join(root, "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
      path.join(root, "Codex.app/Contents/Resources/codex")
    ]),
    "/opt/homebrew/bin/codex", "/usr/local/bin/codex",
    path.join(home, ".local/bin/codex"), path.join(home, ".codex/bin/codex")
  ];
  return candidates.find(file => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

/** A fresh server picks up the selected account. No auth files, account identifiers or log content. */
export function readAccountUsage(signal: AbortSignal): Promise<AccountUsage | null> {
  return new Promise<AccountUsage | null>(resolve => {
    if (signal.aborted) return resolve(null);
    const home = os.homedir();
    const cli = codexExecutable(home);
    if (!cli || !path.isAbsolute(home)) return resolve(null);
    // Resolve before changing cwd so a relative CODEX_HOME selects the same
    // account as the local monitor, even when Ola is started from a project.
    const env = { ...process.env };
    if (env.CODEX_HOME) env.CODEX_HOME = path.resolve(env.CODEX_HOME);
    else delete env.CODEX_HOME;
    // Launch a native executable directly. An explicit Node CLI entry point
    // also works in the portable build, without cmd.exe or a system Node.
    const script = process.platform === "win32" && /\.[cm]?js$/i.test(cli);
    if (process.platform === "win32" && !script && !/\.exe$/i.test(cli)) return resolve(null);
    if (script) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(script ? process.execPath : cli, script ? [cli, "app-server"] : ["app-server"], {
      cwd: home, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true
    });
    const pid = child.pid;
    if (process.platform === "win32" && pid) {
      accountReaders.add(pid);
      child.once("close", () => setTimeout(() => accountReaders.delete(pid), 5_000).unref());
    }
    let completed = false;
    let initialized = false;
    let buffered = "";
    let bytes = 0;
    const cancel = () => finish(null);
    const timeout = setTimeout(cancel, 20_000);

    function finish(usage: AccountUsage | null): void {
      if (completed) return;
      completed = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      child.stdin.end();
      child.stdout.destroy();
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        // Normally the server exits on EOF. Bound cleanup even if a request is stuck.
        if (!usage) child.kill();
        const force = setTimeout(() => child.kill("SIGKILL"), 750);
        force.unref();
        child.once("exit", () => clearTimeout(force));
      }
      resolve(usage);
    }

    function send(message: object): void {
      child.stdin.write(JSON.stringify(message) + "\n");
    }

    signal.addEventListener("abort", cancel, { once: true });
    child.on("error", cancel);
    child.once("close", cancel);
    child.stdin.on("error", cancel);
    child.stdout.on("error", cancel);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (completed) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > 1024 * 1024) return cancel();
      buffered += chunk;
      let end;
      while (!completed && (end = buffered.indexOf("\n")) !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line);
          if (message.method || message.id !== (initialized ? 2 : 1)) continue;
          if (message.error || !message.result) return cancel();
          if (initialized) return finish(parseUsage(message.result));
          initialized = true;
          send({ method: "initialized" });
          send({ id: 2, method: "account/usage/read", params: {} });
        } catch {
          return cancel();
        }
      }
    });
    send({
      id: 1, method: "initialize",
      params: { clientInfo: { name: "ola_pet", title: "Ola Pet", version: "0.1.0" }, capabilities: null }
    });
  }).catch(() => null);
}
