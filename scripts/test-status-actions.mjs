/**
 * Codex 六态动作映射回归测试。 / Codex six-state action-mapping regression test.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererRoot = path.join(repositoryRoot, "apps", "desktop", "renderer");
const petHtml = fs.readFileSync(path.join(rendererRoot, "pet.html"), "utf8");
const petScript = fs.readFileSync(path.join(rendererRoot, "pet.js"), "utf8");
const electronMainSource = fs.readFileSync(
  path.join(repositoryRoot, "apps", "desktop", "electron-main", "main.ts"),
  "utf8"
);
const config = JSON.parse(
  fs.readFileSync(
    path.join(rendererRoot, "config", "codex_status_presentations.json"),
    "utf8"
  )
);
const manifest = JSON.parse(
  fs.readFileSync(
    path.join(
      rendererRoot,
      "assets",
      "characters",
      "giant_panda",
      "v1",
      "action_manifest.json"
    ),
    "utf8"
  )
);

const expectedMappings = {
  idle: "idle",
  thinking: "roll",
  working: "typing",
  waiting: "walk",
  completed: "lie_down",
  failed: "white_flag"
};
const configuredStatuses = Object.keys(config.mappings).sort();
const expectedStatuses = Object.keys(expectedMappings).sort();
const availableActions = new Set(manifest.actions.map((action) => action.actionId));
const interactionOnlyActions = new Set(["pick_up", "edge_peek"]);

assert.equal(config.schemaVersion, 1);
assert.deepEqual(configuredStatuses, expectedStatuses);
assert.doesNotMatch(petHtml, /stateBubble|state-bubble/);
assert.doesNotMatch(petScript, /codexBubble|presentation\.message|messageDurationMs/);
assert.match(
  electronMainSource,
  /\{ actionId: "white_flag", label: "举白旗" \}/,
  "The developer action menu must expose the approved white-flag action",
);
assert.match(electronMainSource, /空闲 → 平静与眨眼/);
assert.match(electronMainSource, /思考 → 打滚/);
assert.match(electronMainSource, /等待处理 → 溜达/);
assert.match(electronMainSource, /失败 → 举白旗/);
assert.deepEqual(
  config.mappings.idle.ambientActionIds,
  ["blink"],
  "Blink must remain part of the idle state instead of becoming a standalone status",
);
assert.equal(config.mappings.idle.restAfterMs, 60000);
const restCycle = config.connectionModes.not_running;
assert.deepEqual(restCycle.ambientActionIds, ["blink", "lie_down"]);
assert.deepEqual(restCycle.sleepFrameIndexes, [13, 14, 15, 14]);
assert.equal(restCycle.actionId, "idle");
assert.deepEqual(config.mappings.thinking.repeatDelayMsRange, [3000, 5000]);
assert.deepEqual(config.mappings.waiting.repeatDelayMsRange, [4000, 7000]);
assert.equal(
  Object.values(config.mappings).some((presentation) => presentation.actionId === "reminder"),
  false,
  "Greeting must not be assigned to a Codex status",
);

for (const [status, actionId] of Object.entries(expectedMappings)) {
  const presentation = config.mappings[status];
  assert.equal(presentation.actionId, actionId, `${status} action mapping changed`);
  assert.equal(availableActions.has(actionId), true, `${actionId} is missing from V1`);
  assert.equal(
    interactionOnlyActions.has(actionId),
    false,
    `${status} must not use an interaction-only action`
  );
  assert.equal(
    "message" in presentation || "messageDurationMs" in presentation,
    false,
    `${status} must use action-only desktop feedback`
  );
}

const typingAction = manifest.actions.find((action) => action.actionId === "typing");
assert.equal(typingAction?.asset?.frames, 21);
assert.equal(typingAction?.loop, true);
assert.equal(
  typingAction?.asset?.sourceStatus,
  "status-actions-v1-typing-complete-scene-21f-transparent-approved",
);
assert.equal(typingAction?.playback?.frameDurationsMs?.length, 21);
assert.equal(
  typingAction.playback.frameDurationsMs.reduce((total, duration) => total + duration, 0),
  4620
);

const whiteFlagAction = manifest.actions.find((action) => action.actionId === "white_flag");
assert.equal(whiteFlagAction?.asset?.frames, 24);
assert.equal(whiteFlagAction?.loop, false);
assert.equal(whiteFlagAction?.holdLastFrame, true);
assert.equal(
  whiteFlagAction?.asset?.sourceStatus,
  "status-actions-v1-white-flag-complete-scene-24f-transparent-approved",
);
assert.deepEqual(
  whiteFlagAction?.playback?.holdLoopFrameIndexes,
  Array.from({ length: 12 }, (_, index) => index + 12),
);
assert.equal(whiteFlagAction?.playback?.holdLoopFrameDurationsMs?.length, 12);
assert.equal(
  whiteFlagAction.playback.frameDurationsMs.reduce((total, duration) => total + duration, 0),
  3435
);

function extractFunctionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} must exist`);
  const bodyStart = source.indexOf("{", start);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    depth += source[index] === "{" ? 1 : source[index] === "}" ? -1 : 0;
    if (depth === 0) {
      return source.slice(start, index + 1);
    }
  }
  assert.fail(`${name} body is incomplete`);
}

const restContext = {
  offlineConnectionStatus: "not_running",
  engine: {
    currentAction: { actionId: "idle" },
    restPlan: { phase: "awake", sleepAt: 10, wakeAt: 0, wakeStartedAt: 0, activityIndex: 0, nextActivityAt: 10 },
    nextScheduleAt: 0
  },
  codexPresentationFor: () => restCycle,
  actionById: (actionId) => manifest.actions.find((action) => action.actionId === actionId),
  getActionDuration: (action) => action.durationMs,
  getFrameDuration: () => 200,
  randomBetween: (low) => low,
  startAction: (actionId) => {
    restContext.engine.currentAction = { actionId };
    return true;
  },
  resetRestPlan: (now) => {
    restContext.engine.restPlan = {
      phase: "awake",
      sleepAt: now + restCycle.awakeMsRange[0],
      wakeAt: 0,
      wakeStartedAt: 0
    };
  }
};
vm.runInNewContext(
  ["presentationKeyFor", "maybeScheduleRest", "getRestFrameOverride"]
    .map((name) => extractFunctionSource(petScript, name))
    .join("\n"),
  restContext
);
assert.equal(
  restContext.presentationKeyFor({ connectionStatus: "not_running", codexStatus: "idle" }),
  "not_running"
);
assert.equal(
  restContext.presentationKeyFor({ connectionStatus: "connected", codexStatus: "working" }),
  "working"
);
restContext.maybeScheduleRest(10);
assert.equal(restContext.engine.currentAction.actionId, "walk");
assert.equal(restContext.engine.restPlan.phase, "awake");
restContext.engine.currentAction = { actionId: "idle" };
const secondActivityAt = restContext.engine.restPlan.nextActivityAt;
restContext.maybeScheduleRest(secondActivityAt - 1);
assert.equal(restContext.engine.currentAction.actionId, "idle", "Rest activities need a quiet interval");
restContext.maybeScheduleRest(secondActivityAt);
assert.equal(restContext.engine.currentAction.actionId, "roll");
restContext.engine.currentAction = { actionId: "idle" };
restContext.maybeScheduleRest(secondActivityAt + 6600);
assert.equal(restContext.engine.currentAction.actionId, "lie_down");
assert.equal(restContext.engine.restPlan.phase, "sleeping");
assert.equal(restContext.getRestFrameOverride({ actionId: "lie_down", durationMs: 2600 }, 3410, 3400), 14);
const wakeAt = restContext.engine.restPlan.wakeAt;
restContext.maybeScheduleRest(wakeAt);
assert.equal(restContext.engine.restPlan.phase, "waking");
assert.equal(restContext.getRestFrameOverride({ actionId: "lie_down" }, wakeAt + 400, 5000), 11);
restContext.maybeScheduleRest(wakeAt + 2800);
assert.equal(restContext.engine.currentAction.actionId, "idle");
assert.equal(restContext.engine.restPlan.phase, "awake");
assert.match(extractFunctionSource(petScript, "maybeSchedule"), /now >= engine\.idleRestAt/);
assert.match(extractFunctionSource(petScript, "maybeSchedule"), /resetRestPlan\(now\)/);
assert.match(
  extractFunctionSource(petScript, "maybeSchedule"),
  /engine\.activeConnectionStatus === "connected"/,
  "A failed connection must not enter the long-idle rest cycle"
);
assert.match(extractFunctionSource(petScript, "renderCodexState"), /engine\.restPlan = null/);

const stateContext = {
  offlineConnectionStatus: "not_running",
  engine: {
    activeConnectionStatus: "",
    activeCodexStatus: "",
    currentAction: { actionId: "idle" },
    restPlan: null,
    idleRestAt: 0,
    nextScheduleAt: 0,
    pendingCodexAction: null
  },
  codexPresentationFor: (key) => key === "not_running" ? restCycle : config.mappings[key],
  performance: { now: () => 5000 },
  resetRestPlan: () => { stateContext.engine.restPlan = { phase: "awake" }; },
  tryStartPendingCodexAction: () => false
};
vm.runInNewContext(
  `${extractFunctionSource(petScript, "presentationKeyFor")}\n` +
    extractFunctionSource(petScript, "renderCodexState"),
  stateContext
);
stateContext.renderCodexState({ connectionStatus: "not_running", codexStatus: "idle" });
assert.equal(stateContext.engine.restPlan.phase, "awake");
stateContext.renderCodexState({ connectionStatus: "connected", codexStatus: "working" });
assert.equal(stateContext.engine.restPlan, null);
assert.equal(stateContext.engine.pendingCodexAction.actionId, "typing");
stateContext.renderCodexState({ connectionStatus: "connection_failed", codexStatus: "idle" });
assert.equal(stateContext.engine.idleRestAt, 0);

stateContext.renderCodexState({ connectionStatus: "not_running", codexStatus: "idle" });
assert.equal(stateContext.engine.restPlan.phase, "awake");
stateContext.renderCodexState({ connectionStatus: "connection_failed", codexStatus: "idle" });
assert.equal(stateContext.engine.restPlan, null, "A read error must stop the offline rest plan");
stateContext.renderCodexState({ connectionStatus: "connected", codexStatus: "idle" });
assert.equal(stateContext.engine.idleRestAt, 65_000, "Reconnecting while idle must restart the 60s timer");
stateContext.performance.now = () => 10_000;
stateContext.renderCodexState({ connectionStatus: "connected", codexStatus: "idle" });
assert.equal(stateContext.engine.idleRestAt, 65_000, "An unchanged snapshot must not postpone rest");
stateContext.renderCodexState({ connectionStatus: "connection_failed", codexStatus: "idle" });
assert.equal(stateContext.engine.idleRestAt, 0);

assert.match(electronMainSource, /--cycle-all-actions/);
const cycleContext = {
  startupTestCycleAll: true,
  engine: {
    testCycleEntries: [],
    testCycleIndex: 0,
    testCycleNextAt: 0,
    dragging: false,
    edgeMode: null
  },
  actionById: (actionId) => manifest.actions.find((action) => action.actionId === actionId),
  getActionDuration: (action) => action.durationMs,
  startAction: (actionId, _reason, options) => {
    cycleContext.started.push({ actionId, edge: options.edge });
    return true;
  },
  started: []
};
vm.runInNewContext(
  `${extractFunctionSource(petScript, "buildActionTestCycle")}\n` +
    extractFunctionSource(petScript, "updateActionTestCycle"),
  cycleContext
);
cycleContext.engine.testCycleEntries = cycleContext.buildActionTestCycle(manifest.actions);
assert.equal(cycleContext.engine.testCycleEntries.length, manifest.actions.length + 1);
assert.deepEqual(
  Array.from(cycleContext.engine.testCycleEntries, (entry) => entry.actionId),
  ["idle", "blink", "pick_up", "walk", "typing", "white_flag", "edge_peek", "edge_peek", "roll", "lie_down", "reminder"]
);
cycleContext.updateActionTestCycle(0);
assert.equal(cycleContext.started[0].actionId, "idle");
cycleContext.updateActionTestCycle(1000);
assert.equal(cycleContext.started.length, 1, "The current action must finish before the next begins");
cycleContext.updateActionTestCycle(cycleContext.engine.testCycleNextAt);
assert.equal(cycleContext.started[1].actionId, "blink");

console.log(
  "Codex status-action verification passed: six states and the quiet rest cycle are valid."
);
