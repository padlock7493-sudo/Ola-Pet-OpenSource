/**
 * 本地数据规则回归测试。 / Local data-rule regression test.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AppStore,
  localDateKey
} from "../apps/desktop/dist/electron-main/store.js";
import {
  growthForTotalXp,
  levelStartXp,
  rankForLevel
} from "../apps/desktop/dist/electron-main/growth.js";

const temporaryDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), "ola-pet-store-test-")
);
const store = new AppStore(path.join(temporaryDirectory, "test.sqlite"));
const occurredAt = new Date();

try {
  assert.equal(
    store.claimFirstLaunchGreeting(occurredAt),
    true,
    "The first installation launch must claim one greeting."
  );
  assert.equal(
    store.claimFirstLaunchGreeting(occurredAt),
    false,
    "The first-launch greeting must never be claimed twice."
  );

  for (let index = 0; index < 12; index += 1) {
    store.recordInteraction(
      `interaction-${index}`,
      index % 2 === 0 ? "pick_up" : "double_click",
      occurredAt
    );
  }
  store.recordInteraction("interaction-0", "pick_up", occurredAt);

  assert.equal(
    store.recordTokenSnapshot("session-1", 10_000_000, occurredAt),
    0,
    "The first cumulative token value must establish a baseline."
  );
  for (let unit = 1; unit <= 10; unit += 1) {
    assert.equal(
      store.recordTokenSnapshot(
        "session-1",
        10_000_000 + unit * 100_000_000,
        occurredAt
      ),
      100_000_000,
      `Token unit ${unit} must record one complete 100M increment.`
    );
    assert.equal(
      store.getSnapshot(
        {
          connectionStatus: "connected",
          codexStatus: "working",
          tokenDataAvailable: true,
          updatedAt: occurredAt.toISOString()
        },
        null
      ).totalXp,
      1_000 + unit * 100,
      `Token unit ${unit} must award exactly 100 XP.`
    );
  }
  assert.equal(
    store.recordTokenSnapshot("session-1", 1_110_000_000, occurredAt),
    100_000_000,
    "Token XP must stop after ten 100M units in one day."
  );
  assert.equal(
    store.recordTokenSnapshot("session-1", 10_000_000, new Date(occurredAt.getTime() - 1)),
    0,
    "A replayed historical reading must not reset the checkpoint."
  );
  assert.equal(
    store.recordTokenSnapshot("session-1", 1_110_000_000, occurredAt),
    0,
    "Replaying the latest reading must not count usage again."
  );
  assert.equal(
    store.recordCompletedTask("task-1", "session-1", occurredAt),
    true
  );
  assert.equal(
    store.recordCompletedTask("task-1", "session-1", occurredAt),
    false,
    "Completed tasks must be idempotent."
  );

  store.updateNames("Ola", "Test");
  const snapshot = store.getSnapshot(
    {
      connectionStatus: "connected",
      codexStatus: "working",
      tokenDataAvailable: true,
      updatedAt: occurredAt.toISOString()
    },
    null
  );

  assert.equal(snapshot.profile.petName, "Ola");
  assert.equal(snapshot.profile.ownerName, "Test");
  assert.equal(snapshot.todayTokens, 1_100_000_000);
  assert.equal(snapshot.totalTokens, 1_100_000_000);
  assert.equal(snapshot.dailyTokenUsage.length, 7);
  assert.equal(snapshot.dailyTokenUsage.at(-1)?.localDate, localDateKey(occurredAt));
  assert.equal(snapshot.dailyTokenUsage.at(-1)?.totalTokens, 1_100_000_000);
  assert.equal(snapshot.completedTasksToday, 1);
  assert.equal(snapshot.interactionsToday, 10);
  assert.equal(snapshot.interactionLimit, 10);
  assert.equal(snapshot.totalXp, 2_000);
  assert.equal(snapshot.level, 3);
  assert.equal(snapshot.currentXp, 200);
  assert.equal(snapshot.requiredXp, 800);
  assert.deepEqual(snapshot.rank, {
    suns: 0,
    moons: 0,
    stars: 3,
    emptyStars: 1
  });

  assert.deepEqual(rankForLevel(0), {
    suns: 0,
    moons: 0,
    stars: 0,
    emptyStars: 1
  });
  assert.deepEqual(rankForLevel(1), {
    suns: 0,
    moons: 0,
    stars: 1,
    emptyStars: 1
  });
  assert.deepEqual(rankForLevel(4), {
    suns: 0,
    moons: 0,
    stars: 4,
    emptyStars: 1
  });
  assert.deepEqual(rankForLevel(5), {
    suns: 0,
    moons: 0,
    stars: 5,
    emptyStars: 0
  });
  assert.deepEqual(rankForLevel(6), {
    suns: 0,
    moons: 1,
    stars: 0,
    emptyStars: 0
  });
  assert.deepEqual(rankForLevel(11), {
    suns: 0,
    moons: 1,
    stars: 5,
    emptyStars: 0
  });
  assert.deepEqual(rankForLevel(35), {
    suns: 0,
    moons: 5,
    stars: 5,
    emptyStars: 0
  });
  assert.deepEqual(rankForLevel(36), {
    suns: 1,
    moons: 0,
    stars: 0,
    emptyStars: 0
  });
  assert.deepEqual(rankForLevel(42), {
    suns: 1,
    moons: 1,
    stars: 0,
    emptyStars: 0
  });
  assert.deepEqual(growthForTotalXp(499), {
    totalXp: 499,
    level: 0,
    currentXp: 499,
    requiredXp: 500,
    rank: { suns: 0, moons: 0, stars: 0, emptyStars: 1 }
  });
  assert.deepEqual(growthForTotalXp(500), {
    totalXp: 500,
    level: 1,
    currentXp: 0,
    requiredXp: 600,
    rank: { suns: 0, moons: 0, stars: 1, emptyStars: 1 }
  });
  assert.deepEqual(growthForTotalXp(levelStartXp(6) - 1).rank, {
    suns: 0,
    moons: 0,
    stars: 5,
    emptyStars: 0
  });
  assert.deepEqual(growthForTotalXp(levelStartXp(6)).rank, {
    suns: 0,
    moons: 1,
    stars: 0,
    emptyStars: 0
  });
  assert.deepEqual(growthForTotalXp(levelStartXp(36) - 1).rank, {
    suns: 0,
    moons: 5,
    stars: 5,
    emptyStars: 0
  });
  assert.deepEqual(growthForTotalXp(levelStartXp(36)).rank, {
    suns: 1,
    moons: 0,
    stars: 0,
    emptyStars: 0
  });

  const legacyPath = path.join(temporaryDirectory, "legacy.sqlite");
  const initialLegacyStore = new AppStore(legacyPath);
  initialLegacyStore.close();
  const legacyDatabase = new DatabaseSync(legacyPath);
  legacyDatabase.exec(`
    ALTER TABLE daily_usage RENAME TO daily_usage_v2;

    CREATE TABLE daily_usage (
      local_date TEXT PRIMARY KEY,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      completed_task_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_task_count >= 0),
      login_claimed INTEGER NOT NULL DEFAULT 0 CHECK (login_claimed IN (0, 1)),
      interaction_count INTEGER NOT NULL DEFAULT 0 CHECK (interaction_count BETWEEN 0 AND 10),
      token_units_awarded INTEGER NOT NULL DEFAULT 0 CHECK (token_units_awarded BETWEEN 0 AND 10),
      xp_earned INTEGER NOT NULL DEFAULT 0 CHECK (xp_earned BETWEEN 0 AND 500),
      updated_at TEXT NOT NULL
    );

    INSERT INTO daily_usage
    SELECT * FROM daily_usage_v2;

    DROP TABLE daily_usage_v2;
  `);
  legacyDatabase
    .prepare(`
      UPDATE progress
      SET total_xp = 6800, level = 9, xp_rule_version = 1, level_curve_version = 1
      WHERE id = 1
    `)
    .run();
  legacyDatabase.close();

  const migratedStore = new AppStore(legacyPath);
  const migratedSnapshot = migratedStore.getSnapshot(
    {
      connectionStatus: "connected",
      codexStatus: "idle",
      tokenDataAvailable: false,
      updatedAt: occurredAt.toISOString()
    },
    null
  );
  assert.equal(migratedSnapshot.totalXp, 6800);
  assert.equal(migratedSnapshot.level, 8);
  assert.deepEqual(migratedSnapshot.rank, {
    suns: 0,
    moons: 1,
    stars: 2,
    emptyStars: 0
  });
  migratedStore.close();

  const migratedDatabase = new DatabaseSync(legacyPath);
  const migratedProgress = migratedDatabase
    .prepare(`
      SELECT total_xp, level, xp_rule_version, level_curve_version
      FROM progress
      WHERE id = 1
    `)
    .get();
  const migratedDailySchema = migratedDatabase
    .prepare(`
      SELECT sql
      FROM sqlite_master
      WHERE type = 'table' AND name = 'daily_usage'
    `)
    .get();
  migratedDatabase.close();
  assert.deepEqual({ ...migratedProgress }, {
    total_xp: 6800,
    level: 8,
    xp_rule_version: 3,
    level_curve_version: 2
  });
  const normalizedDailySchema = migratedDailySchema.sql
    .replace(/\s+/g, " ")
    .toUpperCase();
  assert.match(normalizedDailySchema, /TOKEN_UNITS_AWARDED BETWEEN 0 AND 10/);
  assert.match(normalizedDailySchema, /XP_EARNED BETWEEN 0 AND 2000/);

  const cleanupPath = path.join(temporaryDirectory, "expiry.sqlite");
  const cleanup = new AppStore(cleanupPath);
  const oldDate = new Date(2020, 0, 1, 12);
  try {
    cleanup.recordCompletedTask("original", "old", oldDate);
    cleanup.recordCompletedTask("inferred:first:completed", "inferred", oldDate, true);
    cleanup.recordCompletedTask("inferred:second:completed", "inferred", oldDate, true);
    cleanup.recordCompletedTask("legacy:unknown:completed", "legacy", oldDate);
    cleanup.recordInteraction("old-drag", "pick_up", oldDate);
    assert.equal(cleanup.pruneExpired(new Date(2020, 0, 2)), 0);
    assert.equal(cleanup.pruneExpired(new Date(2020, 0, 9)), 5);
    assert.equal(cleanup.pruneExpired(new Date(2020, 0, 9)), 0);
  } finally {
    cleanup.close();
  }
  const reopened = new AppStore(cleanupPath);
  try {
    assert.equal(reopened.recordCompletedTask("original", "old", oldDate), false);
    assert.equal(reopened.recordCompletedTask(
      "inferred:end@" + oldDate.toISOString() + ":completed", "inferred", oldDate, true
    ), false, "A truncated replay without task_started must not duplicate an old completion");
    assert.equal(reopened.recordCompletedTask("legacy:first:completed", "legacy", oldDate, true), false);
    assert.equal(reopened.recordCompletedTask("legacy:second:completed", "legacy",
      new Date(oldDate.getTime() + 1000), true), true);
    assert.deepEqual({ ...reopened.getAnnualUsage("2020-12-31") }, { annualTokens: 0, completedTasks: 5 });
  } finally {
    reopened.close();
  }

  const annualStore = new AppStore(path.join(temporaryDirectory, "annual.sqlite"));
  try {
    assert.deepEqual({ ...annualStore.getAnnualUsage("2026-12-10") }, { annualTokens: 0, completedTasks: 0 });
    for (const [day, tokens] of [
      [new Date(2025, 11, 31, 12), 200],
      [new Date(2026, 0, 1, 12), 300],
      [new Date(2026, 11, 10, 12), 400],
      [new Date(2026, 11, 11, 12), 500],
      [new Date(2027, 0, 1, 12), 600]
    ]) {
      const key = localDateKey(day);
      annualStore.recordTokenSnapshot(key, 0, day);
      annualStore.recordTokenSnapshot(key, tokens, day);
      annualStore.recordCompletedTask(key, key, day);
    }
    assert.deepEqual({ ...annualStore.getAnnualUsage("2026-12-10") }, { annualTokens: 700, completedTasks: 2 });
    assert.deepEqual({ ...annualStore.getAnnualUsage("2027-01-01") }, { annualTokens: 600, completedTasks: 1 });
  } finally {
    annualStore.close();
  }

  console.log(
    "Local store verification passed: login, interaction, token, task, and level rules are stable."
  );
} finally {
  store.close();
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}
