/** Historical usage reconstruction from synthetic Codex logs only. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { constants, zstdCompressSync } from "node:zlib";
import {
  isCounterRegression, localDateKey, scanUsageHistory, tokenDelta
} from "../apps/desktop/dist/electron-main/usage-history.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ola-usage-history-"));
const active = path.join(root, "sessions", "2026", "01", "01");
const archived = path.join(root, "archived_sessions");
const from = new Date(2025, 11, 31, 23, 59, 59).getTime();
const stamp = ms => new Date(from + ms).toISOString();
const usage = (ms, total, last, extras = {}) => JSON.stringify({
  timestamp: stamp(ms), type: "event_msg", payload: {
    type: "token_count", info: {
      total_token_usage: { total_tokens: total, ...extras },
      last_token_usage: last === undefined ? undefined : { total_tokens: last }
    }
  }
});
const header = (parent, ms = 1000) => JSON.stringify({
  timestamp: stamp(ms), type: "session_meta",
  payload: { forked_from_id: parent, base_instructions: "private-test-data" }
});
function write(file, lines) {
  const content = Buffer.from(lines.join("\n") + "\n");
  fs.writeFileSync(file, file.endsWith(".zst") ? zstdCompressSync(content) : content);
  return file;
}
const live = (name, lines) => write(path.join(active, name + ".jsonl"), lines);
const archive = (name, lines) => write(path.join(archived, name + ".jsonl.zst"), lines);

try {
  assert.deepEqual(await scanUsageHistory(root), {
    totalTokens: 0, fileCount: 0, snapshotCount: 0, daily: [], checkpoints: []
  });
  fs.mkdirSync(active, { recursive: true });
  fs.mkdirSync(archived);

  assert.equal(tokenDelta(undefined, 500_100, 100), 100, "Do not import unrelated history from the first reading");
  assert.equal(tokenDelta(undefined, 10), 0);
  assert.equal(tokenDelta(undefined, 10, 11), 0);
  assert.equal(tokenDelta(250, 250, 10), 0);
  assert.equal(tokenDelta(250, 400, 30), 150, "A gap in logging must preserve the full positive delta");
  assert.equal(isCounterRegression(250, 110, 20), true);
  assert.equal(isCounterRegression(250, 110), true);
  assert.equal(isCounterRegression(250, 0), false);
  assert.equal(isCounterRegression(250, 110, 110), false);
  assert.equal(tokenDelta(250, 110, 110), 110);
  assert.equal(tokenDelta(250, 110, 20), 0);

  const id = "01911111-1111-7777-8888-000000000000";
  const input = [
    header(undefined, 0),
    usage(0, 1500, 50), usage(50, 1550, 50), usage(50, 1550, 50),
    usage(51, 1550, 17), usage(60, 1150, 49), usage(70, 1600, 50),
    usage(80, 20, 20), usage(90, 40, 20), usage(90, 10, 10),
    usage(1000, 60, 20), usage(1000, 70, 10)
  ];
  archive("rollout-" + id, input);
  const duplicate = live("live-" + id, input.slice(0, 6));
  const first = await scanUsageHistory(root);
  assert.equal(first.fileCount, 2);
  assert.equal(first.checkpoints.length, 1, "Live + archived copies are one usage timeline");
  assert.equal(first.totalTokens, 220);
  assert.deepEqual(first.daily, [
    { localDate: "2025-12-31", totalTokens: 190 },
    { localDate: "2026-01-01", totalTokens: 30 }
  ]);
  assert.deepEqual(first.checkpoints[0], {
    sessionId: id, firstAt: stamp(0), updatedAt: stamp(1000), totalTokens: 70
  });
  assert.equal(localDateKey(new Date(from)), first.daily[0].localDate);
  assert.deepEqual(await scanUsageHistory(root, first.checkpoints), first, "Rescans are idempotent");
  await assert.rejects(scanUsageHistory(root, [{ ...first.checkpoints[0], totalTokens: 111 }]), /checkpoint/);
  await assert.rejects(scanUsageHistory(root, [{ ...first.checkpoints[0], updatedAt: stamp(999) }]), /checkpoint/);
  await assert.rejects(scanUsageHistory(root, [{ ...first.checkpoints[0], sessionId: "missing" }]), /checkpoint/);
  fs.unlinkSync(duplicate);
  const archivedOnly = await scanUsageHistory(root);
  assert.equal(archivedOnly.fileCount, 1);
  assert.deepEqual(archivedOnly.daily, first.daily);
  assert.deepEqual(archivedOnly.checkpoints, first.checkpoints);

  // A fork has rewritten timestamps, a different file ID, and starts in the
  // middle of the parent. The matching section includes a duplicate reading.
  const childLines = [header(id), usage(1000, 1550, 50), usage(1000, 1550, 50),
    usage(1001, 1550, 17), usage(1002, 1650, 100)];
  const fork = live("child", childLines.slice(0, -1));
  const inherited = await scanUsageHistory(root);
  assert.equal(inherited.totalTokens, 220, "The copied prefix adds no usage");
  const inheritedPoint = inherited.checkpoints.find(point => point.sessionId === "child");
  assert.equal(inheritedPoint.updatedAt, stamp(1001));
  assert.equal(inheritedPoint.totalTokens, 1550);
  fs.appendFileSync(fork, childLines.at(-1) + "\n");
  const extended = await scanUsageHistory(root, inherited.checkpoints);
  assert.equal(extended.totalTokens, 320, "Only the new part of a fork contributes usage");
  assert.equal(extended.daily[1].totalTokens, 130);
  archive("child", childLines);
  assert.equal((await scanUsageHistory(root)).totalTokens, 320, "A copied fork must still match its parent");
  const orphan = live("orphan", [header("gone"), usage(1001, 700, 40), usage(1002, 710, 10)]);
  await assert.rejects(scanUsageHistory(root), /Missing parent/);
  fs.unlinkSync(orphan);
  live("independent", [header(id), usage(1003, 1550, 50, { input_tokens: 22 })]);
  assert.equal((await scanUsageHistory(root)).totalTokens, 370, "Different usage fields are not a copied prefix");
  live("standalone", [header(undefined, 0), usage(1000, 1550, 50)]);
  assert.equal((await scanUsageHistory(root)).totalTokens, 420, "Unrelated matching numbers must not collide");

  const privateText = 'simulated-private-reply'.repeat(85000);
  const large = live("large", [
    JSON.stringify({ type: "response_item", payload: { text: privateText } }),
    JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: null } }),
    usage(1200, 30, 30)
  ]);
  fs.appendFileSync(large, '{"type":"event_msg","payload":{"type":"token_count","info":');
  const result = await scanUsageHistory(root);
  assert.equal(result.totalTokens, 450, "Skip large unrelated records and a live partial last line");
  assert.equal(JSON.stringify(result).includes("private"), false);
  assert.deepEqual(await scanUsageHistory(root, result.checkpoints), result);

  // Equal copies must preserve append order. Sorting the stale reset places it
  // between the two valid readings and would add an extra 100 tokens.
  const unsorted = [usage(0, 100, 100), usage(3, 150, 50), usage(2, 10, 10)];
  const late = live("late", unsorted);
  assert.equal((await scanUsageHistory(root)).totalTokens, 600);
  const lateCopy = archive("late", unsorted);
  assert.equal((await scanUsageHistory(root)).totalTokens, 600);
  fs.unlinkSync(late);
  fs.unlinkSync(lateCopy);

  const resetParent = live("reset-parent", [usage(0, 100, 100), usage(1, 20, 20)]);
  const resetFork = live("reset-child", [header("reset-parent"), usage(1000, 100, 100),
    usage(1000, 20, 20), usage(6000, 50, 30)]);
  const resetResult = await scanUsageHistory(root);
  assert.equal(resetResult.totalTokens, 600, "A copied reset establishes the child's actual baseline");
  assert.equal(resetResult.checkpoints.find(p => p.sessionId === "reset-child").totalTokens, 50);
  fs.unlinkSync(resetParent);
  fs.unlinkSync(resetFork);

  const broken = archive("broken", [usage(1010, 200, 100)]);
  fs.truncateSync(broken, fs.statSync(broken).size - 1);
  await assert.rejects(scanUsageHistory(root), "Truncated archives must stop historical repair");
  for (const sizeFlag of [0, 1]) {
    for (const checksum of [0, 1]) {
      const data = Buffer.from((usage(1010, 200, 100) + "\n").repeat(2000));
      const compressed = zstdCompressSync(data, { params: {
        [constants.ZSTD_c_contentSizeFlag]: sizeFlag, [constants.ZSTD_c_checksumFlag]: checksum
      } });
      fs.writeFileSync(broken, compressed);
      assert.equal((await scanUsageHistory(root)).totalTokens, 550);
      fs.truncateSync(broken, compressed.length - 1);
      await assert.rejects(scanUsageHistory(root), "Incomplete Zstd data cannot replace existing statistics");
    }
  }
  fs.unlinkSync(broken);
  const invalid = live("invalid", ['{"type":"event_msg","payload":{"type":"token_count",']);
  await assert.rejects(scanUsageHistory(root), /Invalid Codex/);
  fs.unlinkSync(invalid);
  assert.equal((await scanUsageHistory(root)).totalTokens, 450);
  console.log("Historical token replay tests passed.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
