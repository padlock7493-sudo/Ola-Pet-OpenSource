/**
 * Codex 状态行分类回归测试。 / Codex status-line classification test.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { AppStore } from "../apps/desktop/dist/electron-main/store.js";
import path from "node:path";
import {
  CodexMonitor,
  isExternalCodexProcess,
  isWindowsCodexProcess,
  classifyTurnActivity,
  classifyWaitingCall,
  waitingReasonToStatus
} from "../apps/desktop/dist/electron-main/codex-monitor.js";

assert.equal(isExternalCodexProcess(`  ${process.pid} /Applications/ChatGPT.app/Contents/MacOS/codex`), false);
assert.equal(isExternalCodexProcess("  1 /Applications/ChatGPT.app/Contents/MacOS/codex"), true);
assert.equal(isExternalCodexProcess("  1 /Apps With Spaces/Codex.app/Contents/MacOS/Codex"), true);
assert.equal(isExternalCodexProcess("  1 /usr/bin/other"), false);

assert.equal(isWindowsCodexProcess('"Codex.exe","415","Console","1","1,234 K"'), true);
assert.equal(isWindowsCodexProcess('"codex.exe","416","Console","1","9 K"', pid => pid === 416), false);
assert.equal(isWindowsCodexProcess('"other.exe","417","Codex","1","9 K"'), false);

function functionCall(name, argumentsValue) {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    type: "response_item",
    payload: {
      type: "function_call",
      name,
      arguments: JSON.stringify(argumentsValue),
      call_id: "call-test"
    }
  });
}

function responseItem(type, extra = {}) {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    type: "response_item",
    payload: { type, ...extra }
  });
}

assert.equal(
  classifyWaitingCall(
    functionCall("exec_command", {
      cmd: "open Ola Pet",
      sandbox_permissions: "require_escalated"
    })
  ),
  "approval"
);

assert.equal(
  classifyWaitingCall(
    functionCall("exec_command", {
      cmd: "print the text require_escalated"
    })
  ),
  null,
  "A command merely mentioning the field must not look like an approval request."
);

assert.equal(
  classifyWaitingCall(
    functionCall("request_user_input", {
      questions: []
    })
  ),
  "input"
);

assert.equal(waitingReasonToStatus("approval"), "waiting");
assert.equal(waitingReasonToStatus("input"), "waiting");

assert.equal(classifyTurnActivity(responseItem("reasoning")), "thinking");
assert.equal(
  classifyTurnActivity(responseItem("message", { role: "assistant" })),
  "thinking"
);
assert.equal(
  classifyTurnActivity(functionCall("exec_command", { cmd: "date" })),
  "working"
);
assert.equal(
  classifyTurnActivity(
    responseItem("custom_tool_call_output", { call_id: "call-test" })
  ),
  "thinking"
);

assert.equal(classifyWaitingCall(functionCall("exec_command", { cmd: "date" })), null);

function eventMessage(type, turnId) {
  return JSON.stringify({
    timestamp: new Date().toISOString(),
    type: "event_msg",
    payload: { type, turn_id: turnId }
  });
}

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ola-pet-monitor-"));
const sessionsRoot = path.join(temporaryRoot, "sessions");
const archivedRoot = path.join(temporaryRoot, "archived_sessions");
fs.mkdirSync(sessionsRoot);
fs.mkdirSync(archivedRoot);

try {
  const workingPath = path.join(sessionsRoot, "working.jsonl");
  const thinkingPath = path.join(sessionsRoot, "thinking.jsonl");
  const privateContent = "private-work-content-must-not-leak";
  fs.writeFileSync(
    workingPath,
    `${eventMessage("task_started", "working-turn")}\n${functionCall("exec_command", { cmd: "date" })}\n`
  );
  fs.writeFileSync(
    thinkingPath,
    `${eventMessage("task_started", "thinking-turn")}\n${responseItem("message", { role: "assistant", content: privateContent })}\n`
  );

  const snapshots = [];
  const monitor = new CodexMonitor({
    onToken: () => {},
    onCompletedTask: () => {},
    onUpdate: (snapshot) => snapshots.push(snapshot)
  });
  monitor.sessionsRoot = sessionsRoot;
  monitor.archivedRoot = archivedRoot;
  monitor.detectCodexProcess = async () => true;

  await monitor.poll(true);
  assert.equal(snapshots.at(-1)?.codexStatus, "working");
  assert.equal(JSON.stringify(snapshots).includes(privateContent), false);

  const oldPath = path.join(sessionsRoot, "working.old");
  fs.renameSync(workingPath, oldPath);
  await monitor.poll(true);
  assert.equal(snapshots.at(-1)?.codexStatus, "thinking");
  assert.equal(monitor.cursors.has(workingPath), false, "Removed sessions must release their cursors");

  const archivedPath = path.join(archivedRoot, "working.jsonl");
  fs.renameSync(oldPath, archivedPath);
  await monitor.poll(true);
  assert.equal(snapshots.at(-1)?.codexStatus, "thinking", "Archived work must not mask a live session");

  for (let index = 0; index < 12; index += 1) {
    fs.writeFileSync(path.join(archivedRoot, `history-${index}.jsonl`), "");
  }
  await monitor.poll(true);
  assert.equal(
    monitor.sessionFiles.some((file) => file.filePath === thinkingPath),
    true,
    "Recent archived files must not crowd out a live session"
  );
  assert.equal(snapshots.at(-1)?.codexStatus, "thinking");

  fs.appendFileSync(thinkingPath, `${eventMessage("task_complete", "thinking-turn")}\n`);
  await monitor.poll(true);
  assert.equal(snapshots.at(-1)?.codexStatus, "completed");
  assert.equal(monitor.aggregateStatus(Date.now() + 9_000), "idle");
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}

console.log(
  "Codex monitor verification passed: classifications and multi-session lifecycle are stable."
);

// Exercise the actual SQLite callbacks and retry the exact same file after
// lock contention. All fixtures are synthetic and local to this test run.
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "ola-recovery-"));
const sessions = path.join(fixture, "sessions");
fs.mkdirSync(sessions);
const dbFile = path.join(fixture, "stats.sqlite");
const store = new AppStore(dbFile);
const second = new DatabaseSync(dbFile);
const file = path.join(sessions, "active.jsonl");
const year = new Date().getFullYear();
const through = year + "-12-31";
const at = new Date(year, 0, 1).toISOString();
const event = (type, extra = {}, timestamp = at) =>
  JSON.stringify({ timestamp, type: "event_msg", payload: { type, ...extra } }) + "\n";
const token = n => event("token_count", { info: { total_token_usage: { total_tokens: n } } });
const totals = () => ({ ...store.getAnnualUsage(through) });
const snapshots = [];
let failWrite = false;
let failUpdate = false;
const monitor = new CodexMonitor({
  runBatch: write => store.runBatch(write),
  onToken: (...args) => {
    store.recordTokenSnapshot(...args);
    if (failWrite) throw new Error("Simulated failure after a partial batch");
  },
  onCompletedTask: (...args) => store.recordCompletedTask(...args),
  onUpdate: snapshot => {
    if (failUpdate) throw new Error("Simulated UI refresh failure");
    snapshots.push(store.getSnapshot(snapshot, null));
  }
});
monitor.sessionsRoot = sessions;
monitor.archivedRoot = path.join(fixture, "archived_sessions");
monitor.detectCodexProcess = async () => true;
try {
  fs.writeFileSync(file, token(100));
  await monitor.reconnect();
  const baseline = fs.statSync(file).size;
  const extra = event("task_started", { turn_id: "first" }) + event("task_complete") +
    token(150) + event("task_started", { turn_id: "second" }) + event("task_complete");
  fs.appendFileSync(file, extra);
  second.exec("BEGIN IMMEDIATE");
  try {
    await monitor.reconnect();
    assert.equal(snapshots.at(-1).connectionStatus, "connection_failed");
    assert.equal(monitor.cursors.get(file).offset, baseline);
  } finally {
    second.exec("ROLLBACK");
  }

  failWrite = true;
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 0, completedTasks: 0 });
  assert.equal(monitor.cursors.get(file).offset, baseline);
  assert.equal(monitor.cursors.get(file).terminalStatus, null);
  failWrite = false;
  failUpdate = true;
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 50, completedTasks: 2 });
  failUpdate = false;
  await monitor.reconnect();
  assert.equal(snapshots.at(-1).connectionStatus, "connected");
  monitor.cursors.clear();
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 50, completedTasks: 2 });
  fs.appendFileSync(file, token(155));
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 55, completedTasks: 2 });

  // Malformed and split records must not hide the next valid event.
  fs.appendFileSync(file, '{broken}\n' + token(160).replaceAll('":', '": '));
  const split = Buffer.from(event("task_complete", { turn_id: "跨块" }));
  const point = split.indexOf("跨") + 1;
  fs.appendFileSync(file, split.subarray(0, point));
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 60, completedTasks: 2 });
  fs.appendFileSync(file, split.subarray(point));
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 60, completedTasks: 3 });

  const old = new Date(Date.now() - 48 * 3600_000).toISOString();
  fs.writeFileSync(path.join(sessions, "abandoned.jsonl"), event("task_started", { turn_id: "old" }, old));
  await monitor.reconnect();
  assert.equal(monitor.aggregateStatus(Date.now() + 9000), "idle");

  for (let i = 0; i < 13; i++) {
    fs.writeFileSync(path.join(sessions, "recent-" + i + ".jsonl"),
      token(100) + token(150) + event("task_complete", { turn_id: "finish" }));
  }
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 710, completedTasks: 16 });
  const before = fs.statSync(file).size;
  // A large backlog yields between batches, and an unterminated tail stays pending.
  fs.appendFileSync(file, Array.from({ length: 1000 }, (_, i) => token(161 + i)).join("") + "unfinished");
  await monitor.reconnect();
  assert.ok(monitor.cursors.get(file).offset > before);
  assert.equal(monitor.cursors.get(file).offset, fs.statSync(file).size - "unfinished".length);
  assert.deepEqual(totals(), { annualTokens: 1710, completedTasks: 16 });
  monitor.cursors.clear();
  await monitor.reconnect();
  assert.deepEqual(totals(), { annualTokens: 1710, completedTasks: 16 });

  // One unavailable session must not hide writes to the other files.
  const isolated = path.join(sessions, "isolated.jsonl");
  fs.writeFileSync(isolated, token(10) + token(20));
  const read = monitor.readSession.bind(monitor);
  monitor.readSession = async path => {
    if (path === isolated) throw new Error("File busy");
    return read(path);
  };
  fs.writeFileSync(path.join(sessions, "available.jsonl"), token(10) + token(30));
  const later = new Date(Date.now() + 1000);
  fs.utimesSync(isolated, later, later);
  await monitor.reconnect();
  assert.equal(snapshots.at(-1).connectionStatus, "connection_failed");
  assert.deepEqual(totals(), { annualTokens: 1730, completedTasks: 16 });
  monitor.readSession = read;
  await monitor.reconnect();
  assert.equal(snapshots.at(-1).connectionStatus, "connected");
  assert.deepEqual(totals(), { annualTokens: 1740, completedTasks: 16 });
} finally {
  monitor.stop();
  second.close();
  store.close();
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
}
console.log("Monitor recovery passed: lock, rollback, retry, replay, split JSONL, orphan and active sessions.");
