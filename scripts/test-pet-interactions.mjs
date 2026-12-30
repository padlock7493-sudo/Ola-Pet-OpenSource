/**
 * 桌宠指针交互的关键顺序回归测试。 / Critical ordering regression tests for pet pointer interactions.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopRoot = path.join(repositoryRoot, "apps", "desktop");
const rendererRoot = path.join(repositoryRoot, "apps", "desktop", "renderer");
const petScript = fs.readFileSync(path.join(rendererRoot, "pet.js"), "utf8");
const timelineScript = fs.readFileSync(path.join(rendererRoot, "pet-timeline.js"), "utf8");
const mainScript = fs.readFileSync(path.join(desktopRoot, "electron-main", "main.ts"), "utf8");
const preloadScript = fs.readFileSync(path.join(desktopRoot, "preload", "preload.ts"), "utf8");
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

assert.match(
  extractFunctionSource(petScript, "tryPlayGreeting"),
  /\["idle", offlineConnectionStatus\]\.includes\(engine\.activeCodexStatus\)/,
  "Greeting must remain available while idle or Codex is not running"
);
assert.match(
  mainScript,
  /panelWindow\.hide\(\);[\s\S]*?requestPetGreeting\(\)/,
  "Returning from the panel must request the low-priority greeting"
);
assert.match(
  preloadScript,
  /greeting:consume-first-launch/,
  "The renderer must consume the persisted first-launch greeting"
);

const finishPointerPress = petScript.match(
  /async function finishPointerPress\(event\) \{[\s\S]*?\n\}/
)?.[0];

assert.ok(finishPointerPress, "finishPointerPress must exist");

// Mouseup and blur have no pointerId: release the pointer recorded at press time.
const captureContext = {
  engine: { activePointerId: 7 },
  root: {
    hasPointerCapture: (id) => id === 7,
    releasePointerCapture: (id) => captureContext.released.push(id)
  },
  released: [],
  console
};
vm.runInNewContext(extractFunctionSource(petScript, "releasePressCapture"), captureContext);
captureContext.releasePressCapture();
assert.deepEqual(captureContext.released, [7]);
assert.equal(captureContext.engine.activePointerId, null);
captureContext.releasePressCapture();
assert.deepEqual(captureContext.released, [7], "Duplicate release events must be harmless");
assert.ok(finishPointerPress.indexOf("releasePressCapture();") < finishPointerPress.indexOf("await engine.dragMovePromise;"));
assert.match(petScript, /engine\.activePointerId = event\.pointerId/);
assert.match(petScript, /window\.addEventListener\("blur",[\s\S]*?finishPointerPress\(\{ type: "pointercancel" \}\)/);

function extractFunctionSource(source, functionName) {
  const start = source.indexOf(`function ${functionName}(`);
  assert.ok(start >= 0, `${functionName} must exist`);

  const bodyStart = source.indexOf("{", start);
  let depth = 0;

  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === "{") {
      depth += 1;
    } else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }

  assert.fail(`${functionName} body is incomplete`);
}

const timelineContext = { window: {} };
vm.runInNewContext(timelineScript, timelineContext);
const { getPickUpReleaseFrame, getTimedLoopIndex, getFrameIndex, getActionDuration } =
  timelineContext.window.createPetTimeline({
    getFrameDuration: (action) => 1000 / action.fps,
    clamp: (value, low, high) => Math.max(low, Math.min(high, value))
  });

const releaseIndex = finishPointerPress.indexOf(
  "const pickUpReleaseStarted = releasePickUpPress();"
);
const dragQueueWaitIndex = finishPointerPress.indexOf("await engine.dragMovePromise;");

assert.ok(releaseIndex >= 0, "Pointer release must start the pick-up landing sequence");
assert.ok(dragQueueWaitIndex >= 0, "Pointer release must still drain queued window moves");
assert.ok(
  releaseIndex < dragQueueWaitIndex,
  "The landing sequence must start before queued window-move IPC calls are drained"
);
assert.match(
  finishPointerPress,
  /releasePickUpPress\(\)/,
  "Pointer release must enter the pick-up landing path"
);
assert.match(
  petScript,
  /window\.addEventListener\("pointermove",[\s\S]*?isPrimaryButtonReleased\(event\)[\s\S]*?finishPointerPress\(event\)/,
  "Pointer movement must recover a missed pointerup when the primary button is already released"
);
assert.match(
  petScript,
  /root\.addEventListener\("lostpointercapture",[\s\S]*?engine\.dragging[\s\S]*?finishPointerPress\(event\)/,
  "Unexpected pointer-capture loss must finish the pick-up interaction"
);
assert.doesNotMatch(
  petScript.match(/root\.addEventListener\("lostpointercapture",[\s\S]*?\n\}\);/)?.[0] ?? "",
  /isPrimaryButtonReleased/,
  "Pointer-capture loss must finish the interaction even if the last event still reports buttons=1"
);
assert.match(
  petScript,
  /root\.addEventListener\("pointerleave",[\s\S]*?!root\.hasPointerCapture\(event\.pointerId\)[\s\S]*?finishPointerPress\(event\)/,
  "Leaving the window without pointer capture must not leave pick-up stuck"
);
assert.doesNotMatch(
  petScript,
  /suppressPointerUntil/,
  "Developer action previews must never disable pointer dragging"
);
assert.match(
  extractFunctionSource(petScript, "renderPetTestAction"),
  /engine\.codexTestUntil = Date\.now\(\) \+ testDuration/,
  "Developer action previews must still defer live Codex status replacement"
);

const enterEdgePreview = extractFunctionSource(petScript, "maybeEnterEdgePreviewDuringDrag");
const queueDragMove = extractFunctionSource(petScript, "queueDragMove");
const finishEdgeModeDrag = extractFunctionSource(petScript, "finishEdgeModeDrag");
const updateEdgeMode = extractFunctionSource(petScript, "updateEdgeMode");
const exitEdgeModeAfterDrag = extractFunctionSource(petScript, "exitEdgeModeAfterDrag");
const maybeExitEdgeModeDuringDrag = extractFunctionSource(
  petScript,
  "maybeExitEdgeModeDuringDrag"
);

assert.match(
  mainScript,
  /ipcMain\.handle\("window:move-pet-by",[\s\S]*?edgeIntent: getPetEdgeIntent\(\)/,
  "Every pet-window move must atomically return the resulting edge intent"
);
assert.match(
  preloadScript,
  /type PetMoveResult = WindowState &[\s\S]*?edgeIntent: PetEdgeIntent/,
  "The preload contract must expose edge intent on drag movement results"
);
assert.match(
  preloadScript,
  /movePetBy:[\s\S]*?Promise<PetMoveResult>/,
  "movePetBy must use the edge-aware result type"
);
assert.match(
  enterEdgePreview,
  /cancelPickUpPress\(\)[\s\S]*?engine\.dragPhase = "edge_preview"[\s\S]*?enterEdgeMode\(intent\.edge\)/,
  "Touching an eligible edge while held must replace pick-up with edge preview immediately"
);
assert.match(
  enterEdgePreview,
  /engine\.edgeMode\.draggingOut = false[\s\S]*?dragOutDistanceCssPx = 0[\s\S]*?setEdgeModeDragAnchor\(engine\.edgeMode, null\)/,
  "The first edge-contact gesture must commit to magnetic preview"
);
assert.match(
  petScript,
  /root\.addEventListener\("pointerdown",[\s\S]*?engine\.dragPhase = engine\.edgeMode \? "edge_mode" : "free"[\s\S]*?if \(engine\.edgeMode\)[\s\S]*?draggingOut = true/,
  "Only a new pointer press on an existing edge mode may begin dragging the panda out"
);
assert.match(
  maybeExitEdgeModeDuringDrag,
  /engine\.dragPhase !== "edge_mode"/,
  "The initial edge-preview gesture must never satisfy the edge-exit path"
);

const recordDistanceIndex = queueDragMove.indexOf(
  "recordEdgeModeDragOutDistance(delta, pointerScreenPosition);"
);
const exitEdgeIndex = queueDragMove.indexOf(
  "const edgeExitDelta = await maybeExitEdgeModeDuringDrag(pressId);"
);
const magneticGuardIndex = queueDragMove.indexOf("if (engine.edgeMode)");
const movePetIndex = queueDragMove.indexOf("await api.window.movePetBy({ ...delta, dragging: true });");
const enterPreviewIndex = queueDragMove.indexOf("maybeEnterEdgePreviewDuringDrag(");

assert.ok(recordDistanceIndex >= 0, "Queued movement must record inward drag distance");
assert.ok(exitEdgeIndex >= 0, "Queued movement must evaluate an intentional edge exit");
assert.ok(magneticGuardIndex >= 0, "A held edge preview must keep its dock coordinate locked");
assert.ok(movePetIndex >= 0, "Queued movement must move the pet window");
assert.ok(enterPreviewIndex >= 0, "Queued movement must evaluate immediate edge preview");
assert.ok(
  recordDistanceIndex < exitEdgeIndex &&
    exitEdgeIndex < magneticGuardIndex &&
    magneticGuardIndex < movePetIndex &&
    movePetIndex < enterPreviewIndex,
  "A queued delta must resolve or preserve an active edge gesture before ordinary window movement"
);
assert.match(
  exitEdgeModeAfterDrag,
  /restorePetFromEdge[\s\S]*?startAction\("idle", "edge_drag_out"\)/,
  "Leaving edge mode must restore the docked window before ordinary drag movement resumes"
);
assert.match(
  finishEdgeModeDrag,
  /finishedDragPhase === "edge_preview"[\s\S]*?setEdgeModeHover\(true\)[\s\S]*?return true/,
  "Releasing a held edge preview must confirm it without replaying the entrance"
);
assert.ok(
  finishEdgeModeDrag.indexOf('finishedDragPhase === "edge_preview"') <
    finishEdgeModeDrag.indexOf('startEdgePeekCycle("drag_edge")'),
  "Preview confirmation must run before the legacy edge-cycle restart"
);
assert.match(
  updateEdgeMode,
  /engine\.dragPhase === "edge_preview"[\s\S]*?setEdgeModeFramePhase\("hold", now\)/,
  "A held edge preview must stop on its visible pose instead of retreating"
);

const pickUpAction = manifest.actions.find((action) => action.actionId === "pick_up");
const pressHold = pickUpAction?.playback?.pressHold;
const holdFrameIndexes = pressHold?.holdFrameIndexes;
const holdFrameDurationsMs = pressHold?.holdFrameDurationsMs;
const releaseStartFrame = pickUpAction?.playback?.pressHold?.releaseStartFrame;
const frameCount = pickUpAction?.asset?.frames;
const releaseDurationMs = ((frameCount - releaseStartFrame) / pickUpAction.fps) * 1000;

assert.equal(manifest.assetVersion, "1.0.11");
assert.equal(pressHold?.holdFrameDurationMs, 95);
assert.equal(holdFrameIndexes?.length, 38);
assert.equal(holdFrameDurationsMs?.length, holdFrameIndexes?.length);
assert.equal(Math.min(...holdFrameDurationsMs), 75);
assert.equal(Math.max(...holdFrameDurationsMs), 170);
assert.equal(holdFrameDurationsMs.reduce((total, duration) => total + duration, 0), 3970);
assert.equal(getTimedLoopIndex(0, holdFrameDurationsMs), 0);
assert.equal(getTimedLoopIndex(129, holdFrameDurationsMs), 0);
assert.equal(getTimedLoopIndex(130, holdFrameDurationsMs), 1);
assert.equal(getTimedLoopIndex(3969, holdFrameDurationsMs), 37);
assert.equal(getTimedLoopIndex(3970, holdFrameDurationsMs), 0);
assert.equal(getActionDuration(pickUpAction), pickUpAction.durationMs);
assert.equal(getFrameIndex(pickUpAction, frameCount, 0), 0);
assert.match(
  petScript,
  /getPickUpHoldFrameDurations\(action, holdFrameIndexes\.length\)[\s\S]*?getTimedLoopIndex\(holdElapsed, holdFrameDurations\)/,
  "The held pick-up loop must use the approved per-frame cadence"
);
assert.equal(releaseStartFrame, 38);
assert.equal(frameCount, 44);
assert.equal(releaseDurationMs, 600);
assert.equal(getPickUpReleaseFrame("lifting", 0, 0, 10, 38, 44), 43);
assert.equal(getPickUpReleaseFrame("lifting", 1, 0, 10, 38, 44), 42);
assert.equal(getPickUpReleaseFrame("lifting", 4, 0, 10, 38, 44), 41);
assert.equal(getPickUpReleaseFrame("lifting", 8, 0, 10, 38, 44), 39);
assert.equal(getPickUpReleaseFrame("lifting", 10, 0, 10, 38, 44), 38);
assert.equal(getPickUpReleaseFrame("holding", 10, 0, 10, 38, 44), 38);

// Exercise the real pointer listeners and timeline. Only the DOM, clock and Electron IPC are fake.
const presentations = JSON.parse(fs.readFileSync(
  path.join(rendererRoot, "config/codex_status_presentations.json"), "utf8"
));
const flush = () => new Promise(resolve => setImmediate(resolve));

async function makePet() {
  let now = 1000;
  let capture;
  let frame;
  let state;
  const events = new Map();
  const listen = (type, callback) => events.set(type, callback);
  const element = {
    addEventListener: listen, append() {}, removeAttribute() {}, style: {}, classList: { toggle() {} },
    setPointerCapture(id) { capture = id; },
    hasPointerCapture(id) { return capture === id; },
    releasePointerCapture() { capture = null; }
  };
  const ipc = {
    getState: () => ({ clickThrough: false }),
    getPetEdgeIntent: async () => ({ eligible: false }),
    movePetBy: async () => ({}),
    dockPetToEdge: async ({ edge }) => ({ edge }),
    restorePetFromEdge: async () => {}
  };
  const context = {
    console, URLSearchParams, performance: { now: () => now },
    document: { documentElement: element, createElement: () => element, getElementById: () => element },
    window: {
      location: { search: "" }, addEventListener: listen,
      requestAnimationFrame: callback => { frame = callback; },
      setTimeout: callback => callback, clearTimeout() {},
      petDesktop: {
        window: ipc, panel: { toggle() {} }, greeting: { consumeFirstLaunch: () => false },
        codex: { getSnapshot: () => ({ connectionStatus: "connected", codexStatus: "idle" }) },
        events: {
          onStateChanged() {}, onPetTestAction() {}, onPetTestCodexStatus() {},
          onPetGreetingRequested() {}, onCodexStatusChanged() {}
        }
      },
      createPetAssets: ({ engine }) => ({
        loadManifestAndFrames() {
          state = engine;
          engine.manifest = manifest;
          for (const action of manifest.actions) {
            engine.actions.set(action.actionId, action);
            engine.frames.set(action.actionId, Array(action.asset.frames).fill({ src: action.actionId }));
          }
          engine.codexStatusPresentations = new Map(Object.entries({
            ...presentations.mappings, ...presentations.connectionModes
          }));
        }
      })
    }
  };
  vm.createContext(context);
  vm.runInContext(timelineScript, context);
  await vm.runInContext(petScript, context);
  assert.ok(frame, "The pet renderer must finish booting");
  return {
    state, ipc,
    status: codexStatus => context.renderCodexState({ connectionStatus: "connected", codexStatus }),
    tick(ms = 16) { now += ms; frame(now); },
    event(type, extra = {}) {
      events.get(type)({
        type, isPrimary: true, button: 0, pointerType: "mouse", pointerId: 1,
        screenX: 100, screenY: 100, buttons: 1, preventDefault() {}, ...extra
      });
    }
  };
}

for (const [status, pose] of [["working", "typing"], ["thinking", "roll"], ["waiting", "walk"]]) {
  const { status: update, event, state, tick } = await makePet();
  update(status);
  assert.equal(state.currentAction.actionId, pose);
  for (const release of ["pointerup", "pointercancel", "blur"]) {
    event("pointerdown");
    event(release);
    await flush();
    tick();
    assert.equal(state.currentAction.actionId, pose, status + " must resume after " + release);
  }
  event("pointerdown");
  event("pointerup");
  event("dblclick");
  await flush();
  tick();
  assert.equal(state.currentAction.actionId, pose, "Opening the panel must not lose the task action");
}

{
  const { status, event, state, tick } = await makePet();
  status("working");
  event("pointerdown");
  state.pendingPickUpTimer();
  event("pointermove", { movementX: 5, movementY: 0 });
  status("completed");
  status("waiting");
  event("pointerup");
  await flush();
  assert.equal(state.pickUpPress.phase, "releasing");
  assert.equal(state.currentAction.actionId, "pick_up", "Task actions must wait for landing");
  tick(700);
  tick();
  assert.equal(state.currentAction.actionId, "walk", "Only the latest state should resume");
  status("failed");
  event("pointerdown");
  event("pointerup");
  await flush();
  tick();
  assert.equal(state.currentAction.actionId, "idle", "Do not replay a terminal action already shown");
}

{
  const { status, event, state, tick, ipc } = await makePet();
  status("working");
  ipc.movePetBy = async () => ({ edgeIntent: { eligible: true, edge: "left" } });
  event("pointerdown");
  event("pointermove", { movementX: -10, movementY: 0 });
  await flush();
  event("pointerup");
  await flush();
  tick();
  assert.equal(state.currentAction.actionId, "edge_peek");
  event("pointerdown");
  event("pointermove", { movementX: 45, movementY: 0, screenX: 145 });
  await flush();
  assert.equal(state.currentAction.actionId, "pick_up");
  event("pointerup");
  await flush();
  tick(700);
  tick();
  assert.equal(state.currentAction.actionId, "typing", "Exiting edge mode must restore the active task");
}

// Mouse pointer IDs are reused. A late result for the previous press must not consume
// the next press's timer, even if the old result would have entered edge mode.
for (const delayed of ["movePetBy", "getPetEdgeIntent"]) {
  const { event, state, ipc } = await makePet();
  const reply = Promise.withResolvers();
  let calls = 0;
  ipc[delayed] = () => { calls++; return reply.promise; };
  event("pointerdown");
  event("pointermove", { movementX: 5, movementY: 0 });
  if (delayed === "movePetBy") event("pointermove", { movementX: 1, movementY: 0 });
  await flush();
  event("pointerup");
  await flush();
  assert.equal(calls, 1);
  event("pointerdown");
  const newTimer = state.pendingPickUpTimer;
  const intent = { eligible: true, edge: "right" };
  reply.resolve(delayed === "movePetBy" ? { edgeIntent: intent } : intent);
  await flush();
  assert.equal(calls, 1, "Discard old queued movement when a new gesture has started");
  assert.equal(state.dragPhase, "free");
  assert.equal(state.edgeMode, null);
  assert.equal(state.pendingPickUpTimer, newTimer);
  newTimer();
  assert.equal(state.currentAction.actionId, "pick_up");
}

console.log("Pet interactions passed: capture release, edge docking, gesture ordering and task resumption.");
