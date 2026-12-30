/** Offline account usage regression tests. Never invoke a real Codex profile. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { annualAccountUsage, readAccountUsage } from "../apps/desktop/dist/electron-main/account-usage.js";

const day = (startDate, tokens) => ({ startDate, tokens });
const daily = [
  day("2025-12-31", 50), day("2026-10-15", 23),
  day("2026-01-01", 0), day("2027-01-01", 30), day("2026-12-31", 6)
];
const annual = (rows, through = "2026-11-01") =>
  annualAccountUsage({ lifetimeTokens: 5_000_000_000, daily: rows }, through);
const unknown = { annualTokens: null, usageThroughDate: null };
assert.deepEqual(annualAccountUsage(null, "2026-11-01"), unknown);
assert.deepEqual(annual(daily), { annualTokens: 23, usageThroughDate: "2026-10-15" });
assert.deepEqual(annual(daily, "2026-01-01"), { annualTokens: 0, usageThroughDate: "2026-01-01" });
assert.deepEqual(annual(daily, "2027-03-01"), { annualTokens: 30, usageThroughDate: "2027-01-01" });
assert.deepEqual(annual(daily, "2028-12-31"), unknown);
assert.deepEqual(annual(daily, "2026-02-29"), unknown);
assert.deepEqual(annual([day("2024-02-29", 7)], "2024-02-29"),
  { annualTokens: 7, usageThroughDate: "2024-02-29" });
for (const rows of [
  null, [], [null], [day("2026-02-29", 2)], [day("2026-03-01T00:00:00Z", 2)],
  [day("2026-1-1", 2)], [...daily, daily[1]], [...daily, {}],
  [...daily, day("2026-01-05", Number.MAX_SAFE_INTEGER)],
  ...[-1, 1.1, null, undefined, NaN, Infinity, "1", Number.MAX_SAFE_INTEGER + 1]
    .map(tokens => [...daily, day("2026-01-05", tokens)])
]) assert.deepEqual(annual(rows), unknown);

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ola profile usage-"));
  const cli = path.join(root, "codex test.cjs");
  const fixture = path.join(root, "fixture.json");
  const started = path.join(root, "started");
  const before = process.env.OLA_CODEX_CLI;
  const originalHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.relative(process.cwd(), path.join(root, "codex"));
  const read = (data, signal = new AbortController().signal) => {
    fs.writeFileSync(fixture, JSON.stringify(data));
    return readAccountUsage(signal);
  };
  try {
    fs.copyFileSync(path.join(import.meta.dirname, "fixtures/codex-account.cjs"), cli);
    fs.chmodSync(cli, 0o700);
    process.env.OLA_CODEX_CLI = "";
    assert.equal(await read({}), null);
    process.env.OLA_CODEX_CLI = "./codex";
    assert.equal(await read({}), null);
    process.env.OLA_CODEX_CLI = path.join(root, "absent");
    assert.equal(await read({}), null);
    process.env.OLA_CODEX_CLI = cli;
    const summary = { lifetimeTokens: 5_000_000_000, secret: "do not return" };
    const response = { summary, dailyUsageBuckets: daily, extra: "do not return" };
    assert.deepEqual(await read(response), { lifetimeTokens: summary.lifetimeTokens, daily });
    assert.deepEqual(await read({ summary: { lifetimeTokens: 0 } }), { lifetimeTokens: 0, daily: null });
    assert.deepEqual(await read({ ...response, summary: { lifetimeTokens: -1 } }),
      { lifetimeTokens: null, daily });
    assert.deepEqual(await read({ ...response, dailyUsageBuckets: [...daily, daily[1]] }),
      { lifetimeTokens: summary.lifetimeTokens, daily: null });
    for (const failure of [
      {}, { summary: { lifetimeTokens: null } }, { summary: { lifetimeTokens: Number.MAX_SAFE_INTEGER + 1 } },
      "invalid", "oversized", "error", "exit"
    ]) assert.equal(await read(failure), null);
    assert.equal(await read(response, AbortSignal.abort()), null);
    const controller = new AbortController();
    const waiting = read("hang", controller.signal);
    try {
      for (let i = 0; !fs.existsSync(started) && i < 150; i++) await delay(20);
      assert.ok(fs.existsSync(started));
    } finally {
      controller.abort();
    }
    assert.equal(await waiting, null);
    const pid = Number(fs.readFileSync(started, "utf8"));
    const stopped = () => {
      try { process.kill(pid, 0); return false; }
      catch (error) { return error.code === "ESRCH"; }
    };
    for (let i = 0; !stopped() && i < 100; i++) await delay(20);
    assert.ok(stopped(), "A cancelled profile query must not leave the server running");
  } finally {
    if (originalHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalHome;
    if (before === undefined) delete process.env.OLA_CODEX_CLI;
    else process.env.OLA_CODEX_CLI = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
console.log("Account usage tests passed.");
