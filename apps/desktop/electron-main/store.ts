/**
 * 本地状态仓库：只保存个人资料、聚合统计、经验和去重检查点。
 * Local state store: persists profile, aggregate stats, XP, and checkpoints only.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type {
  CodexMonitorSnapshot,
  InteractionType,
  StatsPanelSnapshot
} from "./domain.js";
import {
  calculateLevel,
  growthForTotalXp
} from "./growth.js";

const dailyXpLimit = 2_000;
const dailyLoginXp = 500;
const interactionXp = 50;
const interactionDailyLimit = 10;
const tokenUnit = 100_000_000;
const tokenUnitXp = 100;
const tokenDailyUnitLimit = 10;
const xpRuleVersion = 3;
const levelCurveVersion = 2;

type ProfileRow = {
  pet_name: string;
  owner_name: string;
  avatar_asset: string | null;
};

type DailyUsageRow = {
  total_tokens: number;
  completed_task_count: number;
  login_claimed: number;
  interaction_count: number;
  token_units_awarded: number;
  xp_earned: number;
};

type ProgressRow = {
  total_tokens: number;
  total_xp: number;
  level: number;
  xp_rule_version: number;
  level_curve_version: number;
};

export function localDateKey(value = new Date()): string {
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${value.getFullYear()}-${month}-${day}`;
}

type TokenCheckpoint = { sessionId: string; totalTokens: number; updatedAt: string };

const retentionMs = 7 * 24 * 60 * 60 * 1000;

function completionReceipt(key: string): Buffer {
  return createHash("sha256").update(key).digest();
}

export class AppStore {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private lastLoginDate = "";

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  // Batches run synchronously. A failed write rolls back all rows in the batch.
  runBatch(write: () => void): void {
    this.transaction(write);
  }

  constructor(databasePath: string, mode: "normal" | "repair" = "normal") {
    if (mode === "repair" && !fs.existsSync(databasePath)) throw new Error("Missing Ola database");
    this.db = new DatabaseSync(databasePath);
    // Opening an existing profile for maintenance must not award a login or
    // migrate any tables prior to backup and checkpoint verification.
    if (mode === "repair") return;
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.installSchema();
    this.migrateDailyUsageRules();
    this.ensureDefaults();
    this.migrateGrowthRules();
    this.claimDailyLogin();
  }

  private installSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        pet_name TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        avatar_asset TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS codex_checkpoints (
        session_id TEXT PRIMARY KEY,
        last_event_id TEXT,
        last_sequence INTEGER,
        last_status TEXT NOT NULL,
        last_total_tokens INTEGER,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS processed_events (
        event_key TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS event_expiry ON processed_events(expires_at);
      CREATE TABLE IF NOT EXISTS completion_receipts (
        digest BLOB PRIMARY KEY
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS processed_interactions (
        interaction_id TEXT PRIMARY KEY,
        local_date TEXT NOT NULL,
        interaction_type TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS interaction_expiry ON processed_interactions(occurred_at);

      CREATE TABLE IF NOT EXISTS daily_usage (
        local_date TEXT PRIMARY KEY,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        completed_task_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_task_count >= 0),
        login_claimed INTEGER NOT NULL DEFAULT 0 CHECK (login_claimed IN (0, 1)),
        interaction_count INTEGER NOT NULL DEFAULT 0 CHECK (interaction_count BETWEEN 0 AND 10),
        token_units_awarded INTEGER NOT NULL DEFAULT 0 CHECK (token_units_awarded BETWEEN 0 AND 10),
        xp_earned INTEGER NOT NULL DEFAULT 0 CHECK (xp_earned BETWEEN 0 AND 2000),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS progress (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        total_tokens INTEGER NOT NULL DEFAULT 0,
        total_xp INTEGER NOT NULL DEFAULT 0,
        level INTEGER NOT NULL DEFAULT 0,
        xp_rule_version INTEGER NOT NULL DEFAULT 3,
        level_curve_version INTEGER NOT NULL DEFAULT 2,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private migrateDailyUsageRules(): void {
    const schema = this.db
      .prepare(`
        SELECT sql
        FROM sqlite_master
        WHERE type = 'table' AND name = 'daily_usage'
      `)
      .get() as { sql: string } | undefined;
    const normalizedSchema = schema?.sql.replace(/\s+/g, " ").toUpperCase() ?? "";
    if (
      normalizedSchema.includes("TOKEN_UNITS_AWARDED BETWEEN 0 AND 10") &&
      normalizedSchema.includes("XP_EARNED BETWEEN 0 AND 2000")
    ) {
      return;
    }

    this.transaction(() => {
      this.db.exec(`
        ALTER TABLE daily_usage RENAME TO daily_usage_legacy_rules;

        CREATE TABLE daily_usage (
          local_date TEXT PRIMARY KEY,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          completed_task_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_task_count >= 0),
          login_claimed INTEGER NOT NULL DEFAULT 0 CHECK (login_claimed IN (0, 1)),
          interaction_count INTEGER NOT NULL DEFAULT 0 CHECK (interaction_count BETWEEN 0 AND 10),
          token_units_awarded INTEGER NOT NULL DEFAULT 0 CHECK (token_units_awarded BETWEEN 0 AND 10),
          xp_earned INTEGER NOT NULL DEFAULT 0 CHECK (xp_earned BETWEEN 0 AND 2000),
          updated_at TEXT NOT NULL
        );

        INSERT INTO daily_usage (
          local_date, total_tokens, completed_task_count, login_claimed,
          interaction_count, token_units_awarded, xp_earned, updated_at
        )
        SELECT
          local_date,
          total_tokens,
          completed_task_count,
          login_claimed,
          interaction_count,
          MIN(CAST(total_tokens / 100000000 AS INTEGER), 10),
          MIN(xp_earned, 2000),
          updated_at
        FROM daily_usage_legacy_rules;

        DROP TABLE daily_usage_legacy_rules;
      `);
    });
  }

  private ensureDefaults(): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT OR IGNORE INTO profile (
          id, pet_name, owner_name, avatar_asset, updated_at
        ) VALUES (1, 'Ola', '主人', NULL, ?)
      `)
      .run(now);
    this.db
      .prepare(`
        INSERT OR IGNORE INTO progress (
          id, total_tokens, total_xp, level, xp_rule_version, level_curve_version, updated_at
        ) VALUES (1, 0, 0, 0, 3, 2, ?)
      `)
      .run(now);
    this.ensureDailyRow(localDateKey(), now);
  }

  private migrateGrowthRules(): void {
    const progress = this.getProgress();
    const level = calculateLevel(progress.total_xp);
    if (
      progress.xp_rule_version === xpRuleVersion &&
      progress.level_curve_version === levelCurveVersion &&
      progress.level === level
    ) {
      return;
    }

    this.db
      .prepare(`
        UPDATE progress
        SET level = ?, xp_rule_version = ?, level_curve_version = ?, updated_at = ?
        WHERE id = 1
      `)
      .run(
        level,
        xpRuleVersion,
        levelCurveVersion,
        new Date().toISOString()
      );
  }

  private transaction<T>(operation: () => T): T {
    if (this.db.isTransaction) return operation();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private ensureDailyRow(localDate: string, now = new Date().toISOString()): void {
    this.statement(`
        INSERT OR IGNORE INTO daily_usage (
          local_date, total_tokens, completed_task_count, login_claimed,
          interaction_count, token_units_awarded, xp_earned, updated_at
        ) VALUES (?, 0, 0, 0, 0, 0, 0, ?)
      `)
      .run(localDate, now);
  }

  private addXp(amount: number, localDate: string, now: string): void {
    if (amount <= 0) {
      return;
    }

    const daily = this.getDailyUsage(localDate);
    const awardedAmount = Math.min(
      amount,
      Math.max(0, dailyXpLimit - daily.xp_earned)
    );
    if (awardedAmount <= 0) {
      return;
    }

    this.statement(`
        UPDATE daily_usage
        SET xp_earned = xp_earned + ?, updated_at = ?
        WHERE local_date = ?
      `)
      .run(awardedAmount, now, localDate);

    const progress = this.getProgress();
    const totalXp = progress.total_xp + awardedAmount;
    const level = calculateLevel(totalXp);
    this.statement(`
        UPDATE progress
        SET total_xp = ?, level = ?, updated_at = ?
        WHERE id = 1
      `)
      .run(totalXp, level, now);
  }

  // Expire detailed rows in bounded transactions. Initial session tails can
  // include arbitrarily old completions. Keep only an opaque replay guard.
  pruneExpired(value = new Date()): number {
    const before = value.toISOString();
    const expired = this.statement(`
      SELECT event_key, session_id, occurred_at FROM processed_events
      WHERE expires_at <= ? ORDER BY expires_at LIMIT 128
    `).all(before) as { event_key: string; session_id: string; occurred_at: string }[];
    const cutoff = new Date(value.getTime() - retentionMs).toISOString();
    const interactions = this.statement(
      "SELECT 1 FROM processed_interactions WHERE occurred_at < ? LIMIT 1"
    ).get(cutoff);
    if (!expired.length && !interactions) return 0;
    return this.transaction(() => {
      const insert = this.statement("INSERT OR IGNORE INTO completion_receipts VALUES (?)");
      const remove = this.statement("DELETE FROM processed_events WHERE event_key = ?");
      for (const row of expired) {
        const key = row.event_key === row.session_id + ":unknown:completed"
          ? row.event_key + ":" + row.occurred_at : row.event_key;
        insert.run(completionReceipt(key));
        remove.run(row.event_key);
      }
      const deleted = this.statement(`
        DELETE FROM processed_interactions WHERE rowid IN (
          SELECT rowid FROM processed_interactions WHERE occurred_at < ? LIMIT 128
        )
      `).run(cutoff);
      return Number(deleted.changes) + expired.length;
    });
  }

  claimDailyLogin(value = new Date()): boolean {
    const localDate = localDateKey(value);
    if (this.lastLoginDate === localDate) return false;
    const now = value.toISOString();

    const claimed = this.transaction(() => {
      this.ensureDailyRow(localDate, now);
      const daily = this.getDailyUsage(localDate);
      if (daily.login_claimed === 1) {
        return false;
      }

      this.statement(`
          UPDATE daily_usage
          SET login_claimed = 1, updated_at = ?
          WHERE local_date = ?
        `)
        .run(now, localDate);
      this.addXp(dailyLoginXp, localDate, now);
      return true;
    });
    this.lastLoginDate = localDate;
    return claimed;
  }

  claimFirstLaunchGreeting(value = new Date()): boolean {
    const inserted = this.statement(`
        INSERT OR IGNORE INTO app_metadata (key, value, updated_at)
        VALUES ('first_launch_greeting_shown', '1', ?)
      `)
      .run(value.toISOString());

    return inserted.changes > 0;
  }

  getProfile(): ProfileRow {
    return this.statement(`
        SELECT pet_name, owner_name, avatar_asset
        FROM profile
        WHERE id = 1
      `)
      .get() as unknown as ProfileRow;
  }

  updateNames(petName: string, ownerName: string): void {
    this.statement(`
        UPDATE profile
        SET pet_name = ?, owner_name = ?, updated_at = ?
        WHERE id = 1
      `)
      .run(petName, ownerName, new Date().toISOString());
  }

  setAvatarAsset(avatarAsset: string | null): void {
    this.statement(`
        UPDATE profile
        SET avatar_asset = ?, updated_at = ?
        WHERE id = 1
      `)
      .run(avatarAsset, new Date().toISOString());
  }

  recordInteraction(
    interactionId: string,
    interactionType: InteractionType,
    value = new Date()
  ): boolean {
    const localDate = localDateKey(value);
    const now = value.toISOString();

    return this.transaction(() => {
      this.ensureDailyRow(localDate, now);
      const inserted = this.statement(`
          INSERT OR IGNORE INTO processed_interactions (
            interaction_id, local_date, interaction_type, occurred_at
          ) VALUES (?, ?, ?, ?)
        `)
        .run(interactionId, localDate, interactionType, now);

      if (inserted.changes === 0) {
        return false;
      }

      const daily = this.getDailyUsage(localDate);
      if (daily.interaction_count >= interactionDailyLimit) {
        return false;
      }

      this.statement(`
          UPDATE daily_usage
          SET interaction_count = interaction_count + 1, updated_at = ?
          WHERE local_date = ?
        `)
        .run(now, localDate);
      this.addXp(interactionXp, localDate, now);
      return true;
    });
  }

  recordCompletedTask(eventKey: string, sessionId: string, occurredAt: Date, inferred = false): boolean {
    const localDate = localDateKey(occurredAt);
    const now = occurredAt.toISOString();
    const expiresAt = new Date(occurredAt.getTime() + retentionMs).toISOString();

    return this.transaction(() => {
      const receipt = this.statement("SELECT 1 FROM completion_receipts WHERE digest = ?");
      if (receipt.get(completionReceipt(eventKey))) return false;
      // The start may fall outside the 16 MiB tail after a restart. Index
      // inferred completions by their finish time as well as the actual turn.
      // A known turn still wins over another known turn in the same millisecond.
      if (inferred) {
        const legacy = sessionId + ":unknown:completed";
        const tail = sessionId + ":end@" + now + ":completed";
        const hasKey = this.statement("SELECT 1 FROM processed_events WHERE event_key = ? AND occurred_at = ?");
        if (hasKey.get(legacy, now) || receipt.get(completionReceipt(legacy + ":" + now))) return false;
        const inferredAt = completionReceipt(sessionId + ":inferred@" + now);
        if (eventKey === tail) {
          if (receipt.get(inferredAt)) return false;
        } else {
          if (hasKey.get(tail, now) || receipt.get(completionReceipt(tail))) return false;
          this.statement("INSERT OR IGNORE INTO completion_receipts VALUES (?)").run(inferredAt);
        }
      }
      this.ensureDailyRow(localDate, now);
      const inserted = this.statement(`
          INSERT OR IGNORE INTO processed_events (
            event_key, session_id, status, occurred_at, expires_at
          ) VALUES (?, ?, 'completed', ?, ?)
        `)
        .run(eventKey, sessionId, now, expiresAt);

      if (inserted.changes === 0) {
        return false;
      }

      this.statement(`
          UPDATE daily_usage
          SET completed_task_count = completed_task_count + 1, updated_at = ?
          WHERE local_date = ?
        `)
        .run(now, localDate);
      return true;
    });
  }

  // Explicit repair only. Scan before taking the write lock and reject stale
  // results if another writer changed the profile in the meantime.
  async repairTokenUsage(codexRoot: string, backupDir: string) {
    const version = () => this.statement(
      "SELECT data_version AS external, total_changes() AS local FROM pragma_data_version"
    ).get() as { external: number; local: number };
    const before = version();
    const required = this.statement(`
      SELECT session_id AS sessionId, last_total_tokens AS totalTokens, updated_at AS updatedAt
      FROM codex_checkpoints WHERE last_total_tokens IS NOT NULL
    `).all() as TokenCheckpoint[];
    const { scanUsageHistory } = await import("./usage-history.js");
    const recordedDates = this.statement(
      "SELECT local_date FROM daily_usage WHERE total_tokens > 0"
    ).all() as { local_date: string }[];
    const history = await scanUsageHistory(codexRoot, required, recordedDates.map(row => row.local_date));
    const progress = this.getProgress();
    if (!history.totalTokens || (!required.length && progress.total_tokens > 0)) {
      throw new Error("Cannot verify previous usage against the available logs");
    }

    // VACUUM INTO includes committed WAL pages. Use a private, unique file and
    // verify it before touching any usage, growth or checkpoint rows.
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const now = new Date().toISOString();
    const backupPath = path.join(backupDir, "pre-token-repair-" + now.replace(/[:.]/g, "-") + "-" + randomUUID() + ".sqlite");
    fs.closeSync(fs.openSync(backupPath, "wx", 0o600));
    this.db.prepare("VACUUM INTO ?").run(backupPath);
    const backup = new DatabaseSync(backupPath, { readOnly: true });
    try {
      if (backup.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
        throw new Error("Cannot verify the usage backup");
      }
    } finally {
      backup.close();
    }

    return this.transaction(() => {
      const current = version();
      if (before.local !== current.local || before.external !== current.external) {
        throw new Error("Usage changed during the scan. Retry the repair.");
      }
      const daily = new Map(history.daily.map(row => [row.localDate, row.totalTokens]));
      for (const date of daily.keys()) this.ensureDailyRow(date, now);
      const rows = this.statement(`
        SELECT local_date, total_tokens, login_claimed, interaction_count, token_units_awarded, xp_earned
        FROM daily_usage
      `).all() as (Omit<DailyUsageRow, "completed_task_count"> & { local_date: string })[];
      let xpAdjustment = 0;
      let preservedDays = 0;
      for (const row of rows) {
        const tokens = daily.get(row.local_date) ?? 0;
        const units = Math.min(tokenDailyUnitLimit, Math.floor(tokens / tokenUnit));
        if (row.total_tokens === tokens && row.token_units_awarded === units) continue;
        // Early rule versions retained daily XP but not its breakdown. Never
        // guess how many login or interaction points to remove on those days.
        const otherXp = row.login_claimed * dailyLoginXp + row.interaction_count * interactionXp;
        const known = row.xp_earned === otherXp + row.token_units_awarded * tokenUnitXp;
        const xp = known ? otherXp + units * tokenUnitXp : row.xp_earned;
        if (!known) preservedDays++;
        xpAdjustment += xp - row.xp_earned;
        this.statement(`
          UPDATE daily_usage SET total_tokens = ?, token_units_awarded = ?, xp_earned = ?, updated_at = ?
          WHERE local_date = ?
        `).run(tokens, units, xp, now, row.local_date);
      }
      const totalXp = progress.total_xp + xpAdjustment;
      if (!Number.isSafeInteger(totalXp) || totalXp < 0) throw new Error("Inconsistent growth history");
      const level = calculateLevel(totalXp);
      this.statement(`
        UPDATE progress SET total_tokens = ?, total_xp = ?, level = ?, updated_at = ? WHERE id = 1
      `).run(history.totalTokens, totalXp, level, now);
      const checkpoint = this.statement(`
        INSERT INTO codex_checkpoints (session_id, last_status, last_total_tokens, updated_at)
        VALUES (?, 'working', ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          last_status = excluded.last_status, last_total_tokens = excluded.last_total_tokens, updated_at = excluded.updated_at
      `);
      for (const point of history.checkpoints) {
        checkpoint.run(point.sessionId, point.totalTokens, point.updatedAt);
      }
      const sum = this.statement("SELECT SUM(total_tokens) AS tokens FROM daily_usage").get();
      if (sum?.tokens !== history.totalTokens) throw new Error("Inconsistent reconstructed usage");
      return {
        backupPath, previousTokens: progress.total_tokens, totalTokens: history.totalTokens,
        totalXp, level, preservedDays, sessionCount: history.checkpoints.length
      };
    });
  }

  recordTokenSnapshot(sessionId: string, currentTotal: number, occurredAt: Date): number {
    const safeTotal = Math.max(0, Math.floor(currentTotal));
    const localDate = localDateKey(occurredAt);
    const now = occurredAt.toISOString();

    return this.transaction(() => {
      const checkpoint = this.statement(`
          SELECT last_total_tokens, updated_at
          FROM codex_checkpoints
          WHERE session_id = ?
        `)
        .get(sessionId) as { last_total_tokens: number | null; updated_at: string } | undefined;
      const previous = checkpoint?.last_total_tokens;
      // Reopening a session tail must not replay older usage or reset its checkpoint.
      if (checkpoint && (now < checkpoint.updated_at ||
          (now === checkpoint.updated_at && previous !== null && previous !== undefined && safeTotal <= previous))) {
        return 0;
      }
      // 首次读数只建立基线；计数重置也不倒扣，只有正增量进入每日统计。
      // First sighting establishes a baseline; counter resets never subtract past usage.
      const delta =
        previous === undefined || previous === null
          ? 0
          : Math.max(0, safeTotal - previous);

      this.statement(`
          INSERT INTO codex_checkpoints (
            session_id, last_event_id, last_sequence, last_status, last_total_tokens, updated_at
          ) VALUES (?, NULL, NULL, 'working', ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            last_total_tokens = excluded.last_total_tokens,
            updated_at = excluded.updated_at
        `)
        .run(sessionId, safeTotal, now);

      if (delta <= 0) {
        return 0;
      }

      this.ensureDailyRow(localDate, now);
      this.statement(`
          UPDATE daily_usage
          SET total_tokens = total_tokens + ?, updated_at = ?
          WHERE local_date = ?
        `)
        .run(delta, now, localDate);
      this.statement(`
          UPDATE progress
          SET total_tokens = total_tokens + ?, updated_at = ?
          WHERE id = 1
        `)
        .run(delta, now);

      const daily = this.getDailyUsage(localDate);
      const units = Math.min(
        tokenDailyUnitLimit,
        Math.floor(daily.total_tokens / tokenUnit)
      );
      const newUnits = Math.max(0, units - daily.token_units_awarded);

      if (newUnits > 0) {
        this.statement(`
            UPDATE daily_usage
            SET token_units_awarded = ?, updated_at = ?
            WHERE local_date = ?
          `)
          .run(units, now, localDate);
        this.addXp(newUnits * tokenUnitXp, localDate, now);
      }

      return delta;
    });
  }

  getSnapshot(
    monitor: CodexMonitorSnapshot,
    avatarUrl: string | null
  ): StatsPanelSnapshot {
    const now = new Date();
    const localDate = localDateKey(now);
    this.claimDailyLogin(now);
    const profile = this.getProfile();
    const daily = this.getDailyUsage(localDate);
    const progress = this.getProgress();
    const growth = growthForTotalXp(progress.total_xp);
    const hasTokenData =
      monitor.tokenDataAvailable || daily.total_tokens > 0 || progress.total_tokens > 0;

    return {
      profile: {
        petName: profile.pet_name,
        ownerName: profile.owner_name,
        avatarUrl
      },
      connectionStatus: monitor.connectionStatus,
      codexStatus: monitor.codexStatus,
      todayTokens: hasTokenData ? daily.total_tokens : null,
      tokenSource: "local",
      totalTokens: hasTokenData ? progress.total_tokens : null,
      dailyTokenUsage: this.getRecentDailyTokenUsage(now),
      completedTasksToday: daily.completed_task_count,
      totalXp: growth.totalXp,
      level: growth.level,
      currentXp: growth.currentXp,
      requiredXp: growth.requiredXp,
      rank: growth.rank,
      interactionsToday: daily.interaction_count,
      interactionLimit: interactionDailyLimit,
      updatedAt: now.toISOString()
    };
  }

  getAnnualUsage(throughDate: string): { annualTokens: number; completedTasks: number } {
    return this.statement(`
      SELECT
        COALESCE(SUM(total_tokens), 0) AS annualTokens,
        COALESCE(SUM(completed_task_count), 0) AS completedTasks
      FROM daily_usage
      WHERE local_date BETWEEN ? AND ?
    `).get(`${throughDate.slice(0, 4)}-01-01`, throughDate) as {
      annualTokens: number;
      completedTasks: number;
    };
  }

  private getRecentDailyTokenUsage(now: Date, days = 7): StatsPanelSnapshot["dailyTokenUsage"] {
    const statement = this.statement(`
      SELECT total_tokens
      FROM daily_usage
      WHERE local_date = ?
    `);
    const dates = Array.from({ length: days }, (_, index) => {
      const value = new Date(now);
      value.setHours(12, 0, 0, 0);
      value.setDate(value.getDate() - (days - index - 1));
      return localDateKey(value);
    });

    return dates.map((localDate) => {
      const row = statement.get(localDate) as
        | { total_tokens: number }
        | undefined;
      return {
        localDate,
        totalTokens: row?.total_tokens ?? 0
      };
    });
  }

  private getDailyUsage(localDate: string): DailyUsageRow {
    return this.statement(`
        SELECT
          total_tokens,
          completed_task_count,
          login_claimed,
          interaction_count,
          token_units_awarded,
          xp_earned
        FROM daily_usage
        WHERE local_date = ?
      `)
      .get(localDate) as unknown as DailyUsageRow;
  }

  private getProgress(): ProgressRow {
    return this.statement(`
        SELECT total_tokens, total_xp, level, xp_rule_version, level_curve_version
        FROM progress
        WHERE id = 1
      `)
      .get() as unknown as ProgressRow;
  }

  close(): void {
    this.db.close();
  }
}
