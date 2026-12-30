/** Verify backup, atomic replacement and live replay using only synthetic files. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { AppStore } from "../apps/desktop/dist/electron-main/store.js";
import { CodexMonitor } from "../apps/desktop/dist/electron-main/codex-monitor.js";
import { scanUsageHistory } from "../apps/desktop/dist/electron-main/usage-history.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ola-repair-"));
const dbPath = path.join(root, "profile.sqlite");
const backupDir = path.join(root, "backups");
const sessions = path.join(root, "sessions");
const archive = path.join(root, "archived_sessions");
const previousHome = process.env.CODEX_HOME;
const date = new Date(2020, 5, 1, 12);
const at = ms => new Date(date.getTime() + ms);
const usage = (ms, total, last) => JSON.stringify({
  type: "event_msg", timestamp: at(ms).toISOString(), payload: { type: "token_count", info: {
    total_token_usage: { total_tokens: total }, last_token_usage: { total_tokens: last }
  } }
}) + "\n";
const header = (id, parent) => JSON.stringify({
  type: "session_meta", timestamp: date.toISOString(), payload: { id, forked_from_id: parent }
}) + "\n";
const first = usage(1, 210_000_000, 10_000_000);
const next = usage(2, 240_000_000, 30_000_000);
const log = header("one") + first + next;
const full = path.join(sessions, "one.jsonl");
const prior = path.join(archive, "old.jsonl.zst");
const fork = path.join(sessions, "fork.jsonl");
const read = (db, sql) => ({ ...db.prepare(sql).get() });
const totals = db => read(db, "SELECT total_tokens, total_xp, level FROM progress");
let store, db, monitor;
try {
  process.env.CODEX_HOME = root;
  fs.mkdirSync(sessions);
  fs.mkdirSync(archive);
  assert.throws(() => new AppStore(dbPath, "repair"), /Missing/);
  assert.equal(fs.existsSync(dbPath), false);
  store = new AppStore(dbPath);
  store.updateNames("小熊", "测试");
  store.recordInteraction("gesture", "pick_up", date);
  store.recordCompletedTask("done", "one", date);
  store.recordTokenSnapshot("one", 240_000_000, at(2));
  store.close();
  db = new DatabaseSync(dbPath);
  db.exec(`
    UPDATE daily_usage SET total_tokens = 2400000000, token_units_awarded = 10,
        xp_earned = 1050 WHERE local_date = '2020-06-01';
    INSERT INTO daily_usage (local_date, total_tokens, token_units_awarded, xp_earned, updated_at)
        VALUES ('2019-06-01', 800000000, 8, 270, '2019-06-01');
    UPDATE progress SET total_tokens = 3200000000, total_xp = 2100, level = 3;
  `);
  const old = totals(db);
  store = new AppStore(dbPath);
  assert.deepEqual(totals(db), old, "Normal startup must preserve a pre-repair database");
  assert.equal(store.getAnnualUsage("2020-12-31").annualTokens, 2_400_000_000);
  store.close();
  store = new AppStore(dbPath, "repair");
  await assert.rejects(store.repairTokenUsage(root, backupDir), /checkpoint/);
  // A surviving checkpoint cannot prove that a log still contains its beginning.
  fs.writeFileSync(full, next);
  await assert.rejects(store.repairTokenUsage(root, backupDir), /Missing start/);
  assert.deepEqual(totals(db), old);
  fs.writeFileSync(full, log);
  await assert.rejects(store.repairTokenUsage(root, backupDir), /existing usage dates/);
  assert.deepEqual(totals(db), old);
  assert.equal(store.getAnnualUsage("2019-12-31").annualTokens, 800_000_000);
  assert.equal(fs.existsSync(backupDir), false, "Incomplete input must be rejected before replacement");
  const oldTime = new Date(2019, 5, 1, 12).getTime() - date.getTime();
  fs.writeFileSync(prior, zstdCompressSync(header("old") + usage(oldTime, 110_000_000, 110_000_000)));
  await assert.rejects(store.repairTokenUsage(root, full));
  assert.deepEqual(totals(db), old);
  const race = store.repairTokenUsage(root, backupDir);
  db.exec("UPDATE profile SET pet_name = '熊熊' WHERE id = 1");
  await assert.rejects(race, /changed/);
  assert.deepEqual(totals(db), old);
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON progress BEGIN SELECT RAISE(ABORT, 'rollback test'); END");
  await assert.rejects(store.repairTokenUsage(root, backupDir), /rollback test/);
  assert.equal(store.getAnnualUsage("2020-12-31").annualTokens, 2_400_000_000);
  assert.deepEqual(totals(db), old);
  db.exec("DROP TRIGGER fail");
  const result = await store.repairTokenUsage(root, backupDir);
  const backup = new DatabaseSync(result.backupPath, { readOnly: true });
  try {
    assert.deepEqual(totals(backup), old);
    assert.equal(read(backup, "PRAGMA integrity_check").integrity_check, "ok");
  } finally { backup.close(); }
  assert.equal(result.preservedDays, 1);
  assert.deepEqual(totals(db), { total_tokens: 150_000_000, total_xp: 1100, level: 2 });
  assert.deepEqual({ ...store.getAnnualUsage("2020-12-31") }, { annualTokens: 40_000_000, completedTasks: 1 });
  assert.equal(store.getAnnualUsage("2019-12-31").annualTokens, 110_000_000);
  assert.equal(store.recordCompletedTask("done", "one", date), false);
  assert.equal(store.recordInteraction("gesture", "pick_up", date), false);
  assert.equal(store.getProfile().pet_name, "熊熊");
  assert.equal(store.getProfile().owner_name, "测试");
  assert.equal(read(db, "SELECT xp_earned FROM daily_usage WHERE local_date = '2019-06-01'").xp_earned, 270);
  assert.equal(read(db, "SELECT xp_earned FROM daily_usage WHERE local_date = '2020-06-01'").xp_earned, 50);
  await store.repairTokenUsage(root, backupDir);
  assert.deepEqual(totals(db), { total_tokens: 150_000_000, total_xp: 1100, level: 2 });
  // Normal startup follows the Windows monitor's per-session baseline rules.
  // Only an explicit offline repair examines the full archive and fork ancestry.
  const restart = () => {
    monitor?.stop();
    store.close();
    store = new AppStore(dbPath);
    monitor = new CodexMonitor({
      runBatch: write => store.runBatch(write),
      onToken: (...args) => store.recordTokenSnapshot(...args),
      onCompletedTask: (...args) => store.recordCompletedTask(...args),
      onUpdate: () => {}
    });
    monitor.detectCodexProcess = async () => true;
  };
  const expectTokens = async (tokens, message) => {
    await monitor.reconnect();
    assert.equal(totals(db).total_tokens, tokens, message);
    assert.equal(store.getAnnualUsage("2020-12-31").annualTokens, tokens - 110_000_000);
    assert.equal(store.getAnnualUsage("2019-12-31").annualTokens, 110_000_000);
  };
  restart();
  await expectTokens(150_000_000, "Reopening repaired history must not replay the original log");
  fs.writeFileSync(fork, header("fork", "one"));
  fs.appendFileSync(fork, first);
  await expectTokens(150_000_000, "First live reading sets a baseline even with last_token_usage");
  assert.equal(read(db, "SELECT last_total_tokens FROM codex_checkpoints WHERE session_id = 'fork'").last_total_tokens,
    210_000_000);
  fs.appendFileSync(fork, next);
  await expectTokens(180_000_000, "Live sessions use their own positive delta, including forks");
  fs.appendFileSync(fork, first + usage(2, 100, 100) + next);
  await expectTokens(180_000_000, "Older, same-time lower and repeated readings must not roll back the counter");
  fs.appendFileSync(fork, usage(3, 250_000_000, 10_000_000));
  await expectTokens(190_000_000, "The next live delta starts at the last accepted checkpoint");
  fs.appendFileSync(full, usage(5, 220_000_000, 12) + usage(6, 240_000_000, 30_000_000));
  await expectTokens(210_000_000, "A lower total with a later timestamp resets the Windows baseline");
  fs.appendFileSync(full, usage(7, 500, 500) + usage(8, 600, 100));
  const fresh = path.join(sessions, "new.jsonl");
  fs.writeFileSync(fresh, usage(9, 900_000_000, 1000));
  await expectTokens(210_000_100, "Neither a reset nor a first reading credits last_token_usage");
  assert.equal((await scanUsageHistory(root)).totalTokens, 160_001_600,
    "Explicit offline reconstruction still handles forks, resets and first-call usage");
  const beforeRestart = totals(db);
  restart();
  await expectTokens(210_000_100, "A normal restart must preserve the ledger despite a different offline total");
  assert.deepEqual(totals(db), beforeRestart);
  fs.appendFileSync(fresh, usage(10, 900_000_050, 50));
  await expectTokens(210_000_150, "After restart, credit only the increment from the saved baseline");
  assert.equal(read(db, "PRAGMA integrity_check").integrity_check, "ok");
  console.log("Token repair passed: backups, rollback, XP, offline replay and Windows live counting rules.");
} finally {
  monitor?.stop();
  db?.close();
  store?.close();
  if (previousHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousHome;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
