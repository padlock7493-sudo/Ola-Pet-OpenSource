/**
 * 熊猫 Renderer：加载 Action Manifest、播放透明 PNG 序列并处理桌面交互。
 * Panda renderer: loads the Action Manifest, plays transparent PNG sequences,
 * and handles desktop interactions.
 */
const api = window.petDesktop;
const root = document.getElementById("petRoot");
const petFxSprite = document.getElementById("petFxSprite");
const petSprite = document.getElementById("petSprite");
const debugOverlay = document.getElementById("debugOverlay");

const urlParams = new URLSearchParams(window.location.search);
const manifestUrl =
  "./assets/characters/giant_panda/v1/action_manifest.json";
const codexStatusPresentationsUrl =
  "./config/codex_status_presentations.json";
const codexStatuses = [
  "idle",
  "thinking",
  "working",
  "waiting",
  "completed",
  "failed"
];
const assetSessionVersion = Date.now().toString(36);
const debugOverlayEnabled = urlParams.get("debug") === "boxes";
const startupTestActionId = urlParams.get("testAction");
const startupTestEdge = urlParams.get("testEdge");
const startupTestCycleAll = urlParams.get("testCycle") === "all";
const softenedIdleFrames = new WeakMap();
const stageSize = { width: 180, height: 180 };
const edgeModeHiddenVisibleWindowCssPx = 44;
const edgeModePeekIntervalMsRange = [4500, 9000];
const edgeModeHideAfterHoverMs = 1400;
const edgeModeDragOutExitDistanceCssPx = 28;
const pickUpHoldStartDelayMs = 120;
const idleBlinkIntervalMsRange = [10000, 20000];
const offlineConnectionStatus = "not_running";
const debugBoxes = {
  safe: createDebugBox("safe"),
  click: createDebugBox("click"),
  body: createDebugBox("body")
};
debugOverlay.hidden = !debugOverlayEnabled;

// 动作引擎的唯一内存状态。 / Single in-memory state container for the action engine.
const engine = {
  manifest: null,
  actions: new Map(),
  codexStatusPresentations: new Map(),
  frames: new Map(),
  effectFrames: new Map(),
  currentAction: null,
  currentFrameIndex: 0,
  actionStartedAt: 0,
  lastTickAt: 0,
  cooldownUntil: new Map(),
  clickThrough: false,
  activeConnectionStatus: "",
  activeCodexStatus: "",
  codexTestUntil: 0,
  pendingCodexAction: null,
  testCycleEntries: [],
  testCycleIndex: 0,
  testCycleNextAt: 0,
  restPlan: null,
  idleRestAt: 0,
  dragging: false,
  activePointerId: null,
  pressSequence: 0,
  pressInput: null,
  dragPhase: "idle",
  moved: false,
  dragMovePromise: Promise.resolve(),
  nextScheduleAt: 0,
  walkPlan: null,
  edgePlan: null,
  edgeMode: null,
  holdCooldownSet: false,
  pendingPickUpTimer: null,
  pickUpPress: null,
  renderRect: { x: 26, y: 26, width: 128, height: 128, scale: 0.5 }
};

function createDebugBox(kind) {
  const box = document.createElement("div");
  box.className = `debug-box ${kind}`;
  debugOverlay.append(box);
  return box;
}

function setDraggingCursor(enabled) {
  root.classList.toggle("dragging", enabled);
  document.documentElement.classList.toggle("dragging-cursor", enabled);
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function actionById(actionId) {
  return engine.actions.get(actionId);
}

function setWindowState(state) {
  engine.clickThrough = Boolean(state.clickThrough);
}

function isUserInteractionActive() {
  return engine.dragging || Boolean(engine.pickUpPress) || Boolean(engine.edgeMode);
}

function codexPresentationFor(status) {
  return engine.codexStatusPresentations.get(status) || null;
}

function presentationKeyFor(state) {
  return state?.connectionStatus === offlineConnectionStatus
    ? offlineConnectionStatus
    : state?.codexStatus;
}

function resetRestPlan(now, sleepImmediately = false) {
  const presentation = codexPresentationFor(offlineConnectionStatus);
  engine.restPlan = presentation
    ? {
        phase: "awake",
        sleepAt: sleepImmediately ? now : now + randomBetween(...presentation.awakeMsRange),
        wakeAt: 0,
        wakeStartedAt: 0,
        activityIndex: 0,
        nextActivityAt: now + randomBetween(...presentation.activityDelayMsRange)
      }
    : null;
  engine.nextScheduleAt = 0;
}

function resumeAfterInteraction(now) {
  if (engine.activeCodexStatus === offlineConnectionStatus) {
    resetRestPlan(now);
  } else if (engine.activeCodexStatus === "idle") {
    engine.restPlan = null;
    engine.idleRestAt = engine.activeConnectionStatus === "connected"
      ? now + codexPresentationFor("idle").restAfterMs
      : 0;
    engine.nextScheduleAt = 0;
  } else if (["working", "thinking", "waiting"].includes(engine.activeCodexStatus) &&
             !engine.pendingCodexAction) {
    // A press replaced the live loop. Keep any newer event or scheduled repeat,
    // and let the normal scheduler wait for landing and persistent edge mode.
    const status = engine.activeCodexStatus;
    const actionId = codexPresentationFor(status)?.actionId;
    if (actionId && engine.currentAction?.actionId !== actionId) {
      engine.pendingCodexAction = { status, actionId };
    }
  }
}

function tryStartPendingCodexAction() {
  if (startupTestCycleAll) {
    return false;
  }

  const pending = engine.pendingCodexAction;
  if (!pending) {
    return false;
  }

  if (pending.status !== engine.activeCodexStatus) {
    engine.pendingCodexAction = null;
    return false;
  }

  if (isUserInteractionActive()) {
    return false;
  }

  if (Date.now() < engine.codexTestUntil) {
    return false;
  }

  if (pending.notBefore && Date.now() < pending.notBefore) {
    return false;
  }

  if (!startAction(pending.actionId, "codex_event")) {
    return false;
  }

  engine.pendingCodexAction = null;
  return true;
}

function tryPlayGreeting() {
  if (
    startupTestCycleAll ||
    !["idle", offlineConnectionStatus].includes(engine.activeCodexStatus) ||
    isUserInteractionActive() ||
    Date.now() < engine.codexTestUntil
  ) {
    return false;
  }

  return startAction("reminder", "greeting");
}

function renderCodexState(state) {
  const connectionStatus = state?.connectionStatus;
  const status = presentationKeyFor(state);
  const presentation = codexPresentationFor(status);
  if (!status || !presentation) {
    return;
  }

  if (status === engine.activeCodexStatus && connectionStatus === engine.activeConnectionStatus) {
    return;
  }

  engine.activeConnectionStatus = connectionStatus;
  engine.activeCodexStatus = status;
  if (status === offlineConnectionStatus) {
    resetRestPlan(performance.now());
  } else {
    engine.restPlan = null;
    engine.nextScheduleAt = 0;
  }
  engine.idleRestAt = status === "idle" && connectionStatus === "connected"
    ? performance.now() + codexPresentationFor("idle").restAfterMs
    : 0;
  const presentationAlreadyActive =
    engine.currentAction?.actionId === presentation.actionId;
  // 交互期间只缓存最新状态，避免拖拽结束后补播过期的 Codex 动作。
  // Keep only the latest state while interacting; never replay stale actions afterward.
  engine.pendingCodexAction = presentation.actionId && !presentationAlreadyActive
    ? { status, actionId: presentation.actionId }
    : null;
  tryStartPendingCodexAction();
}

// 资源模块只写入引擎缓存；渲染与交互仍由本文件负责。
// The asset module populates engine caches; rendering and interaction stay here.
const { loadManifestAndFrames } = window.createPetAssets({
  engine,
  manifestUrl,
  codexStatusPresentationsUrl,
  codexStatuses,
  offlineConnectionStatus,
  assetSessionVersion,
  getRenderRect
});

function getRenderRect(manifest) {
  const displayHeight = manifest.renderer.displayHeightCssPx;
  const scale = displayHeight / manifest.renderer.frameHeight;
  const width = manifest.renderer.frameWidth * scale;
  const height = manifest.renderer.frameHeight * scale;

  return {
    width,
    height,
    scale,
    x: Math.round((stageSize.width - width) / 2),
    y: Math.round((stageSize.height - height) / 2)
  };
}

// 时间轴：帧率、持续时间、停留帧和拎起循环。 / Timeline: FPS, duration, hold frames, and pick-up loops.
function getFrameDuration(action) {
  return 1000 / (action.fps || engine.manifest.renderer.defaultFps);
}

// 帧索引和拎起节奏由无状态模块计算，交互阶段仍在此处管理。
// Pure frame timing lives in its own module; interaction phases remain here.
const {
  getActionDuration,
  getActionHoldMinMs,
  getHoldLastFrameIndex,
  getRawFrameIndex,
  getFrameIndex,
  getPressHoldPlayback,
  getPickUpHoldFrameIndexes,
  getPickUpReleaseStartFrame,
  getPickUpPressStartFrame,
  getPickUpHoldFrameDurations,
  getTimedLoopIndex,
  getPickUpReleaseFrame
} = window.createPetTimeline({ getFrameDuration, clamp });

function isWithinActionMinHold(action, now) {
  if (!action?.holdLastFrame) {
    return false;
  }

  return now - engine.actionStartedAt < getActionDuration(action) + getActionHoldMinMs(action);
}

function getPickUpPressFrameIndex(action, frameCount, elapsed, now) {
  const press = engine.pickUpPress;

  if (!press || action.actionId !== "pick_up" || !getPressHoldPlayback(action)) {
    return null;
  }

  if (press.phase === "releasing") {
    return null;
  }

  const holdFrameIndexes = getPickUpHoldFrameIndexes(action, frameCount);
  const firstHoldFrame = holdFrameIndexes[0];
  const rawFrameIndex = getRawFrameIndex(action, elapsed);

  if (rawFrameIndex < firstHoldFrame) {
    return Math.min(rawFrameIndex, frameCount - 1);
  }

  if (press.phase === "lifting") {
    press.phase = "holding";
    press.holdStartedAt = now;
  }

  const holdElapsed = now - (press.holdStartedAt || now);
  const holdFrameDurations = getPickUpHoldFrameDurations(action, holdFrameIndexes.length);
  const holdFrameIndex = getTimedLoopIndex(holdElapsed, holdFrameDurations);
  return holdFrameIndexes[holdFrameIndex];
}

function setCooldown(action, now) {
  const range = action.cooldownMsRange || [0, 0];

  if (range[1] <= 0) {
    return;
  }

  engine.cooldownUntil.set(action.actionId, now + randomBetween(range[0], range[1]));
}

function isActionDue(actionId, now) {
  return now >= (engine.cooldownUntil.get(actionId) || 0);
}

function canInterrupt(reason) {
  const current = engine.currentAction;

  if (!current) {
    return true;
  }

  if (reason === "developer_test") {
    return true;
  }

  if (reason === "codex_event") {
    return true;
  }

  if (current.interruptible) {
    return true;
  }

  return current.interruptOverrides?.includes(reason);
}

// 位移计划：溜达轨迹与探边方向。 / Motion plans: walking path and edge-peek direction.
function makeWalkPlan(action) {
  const range = action.motion?.distanceCssPxRange || [48, 120];
  const direction = Math.random() > 0.5 ? 1 : -1;

  return {
    direction,
    distance: randomBetween(range[0], range[1]),
    moved: 0,
    mirrorX: action.motion?.mirrorX && direction < 0
  };
}

function isSupportedEdge(edge) {
  return edge === "left" || edge === "right";
}

function chooseEdge(action, requestedEdge) {
  const allowedEdges = action.edgeAttachment?.allowedEdges || ["left", "right"];

  if (isSupportedEdge(requestedEdge) && allowedEdges.includes(requestedEdge)) {
    return requestedEdge;
  }

  return allowedEdges[Math.floor(Math.random() * allowedEdges.length)] || "left";
}

function makeEdgePlan(action, options = {}) {
  if (!action.edgeAttachment?.anchorToScreenEdge) {
    return null;
  }

  const edge = chooseEdge(action, options.edge);

  return {
    edge,
    mirrorX: Boolean(action.edgeAttachment.mirrorX && edge === "right"),
    dockRequested: false,
    persistent: Boolean(options.persistentEdge)
  };
}

function restoreEdgeDock() {
  const edgePlan = engine.edgePlan;

  if (!edgePlan) {
    return;
  }

  engine.edgePlan = null;

  if (!edgePlan.dockRequested || !api.window.restorePetFromEdge) {
    return;
  }

  api.window.restorePetFromEdge().catch((error) => {
    console.error("Restore edge dock failed", error);
  });
}

function releaseEdgeDock() {
  engine.edgePlan = null;

  if (!api.window.releasePetEdgeDock) {
    return Promise.resolve();
  }

  return api.window.releasePetEdgeDock().catch((error) => {
    console.error("Release edge dock failed", error);
  });
}

function dockForEdgeAction(action, options = {}) {
  engine.edgePlan = makeEdgePlan(action, options);

  if (!engine.edgePlan || !api.window.dockPetToEdge) {
    return;
  }

  const plan = engine.edgePlan;
  plan.dockRequested = true;
  api.window
    .dockPetToEdge({
      edge: engine.edgePlan.edge,
      visibleWindowCssPx: options.visibleWindowCssPx ?? action.edgeAttachment?.visibleWindowCssPx
    })
    .then((result) => {
      if (engine.currentAction?.actionId !== action.actionId || engine.edgePlan !== plan) {
        return;
      }

      engine.edgePlan.edge = result.edge;
      engine.edgePlan.mirrorX = Boolean(action.edgeAttachment?.mirrorX && result.edge === "right");
    })
    .catch((error) => {
      console.error("Dock edge action failed", error);
    });
}

function getEdgeHiddenFrameIndex(action) {
  return Math.max(0, (action.asset?.frames || 1) - 1);
}

function getEdgeHoldFrameIndex(action) {
  const holdFrameIndexes = action.edgeAttachment?.holdFrameIndexes;

  if (Array.isArray(holdFrameIndexes) && holdFrameIndexes.length) {
    return holdFrameIndexes[Math.floor(holdFrameIndexes.length / 2)];
  }

  return Math.max(0, Math.floor((action.asset?.frames || 1) / 2));
}

function getEdgePeekVisibleWindowCssPx(action) {
  return action.edgeAttachment?.visibleWindowCssPx || 116;
}

function getEdgeRetreatFrameIndex(action) {
  const frameCount = Math.max(1, action.asset?.frames || 1);
  const configured = Number(action.edgeAttachment?.retreatFrameIndex);

  if (Number.isFinite(configured)) {
    return Math.max(0, Math.min(frameCount - 1, Math.round(configured)));
  }

  return Math.max(0, Math.floor(frameCount * 0.65));
}

// 探边模式持续驻留在边缘，直到用户把熊猫拖回屏幕。 / Edge mode stays docked until the user drags the panda back on screen.
function setEdgeModeFramePhase(phase, now = performance.now()) {
  const action = actionById("edge_peek");

  if (!engine.edgeMode || !action) {
    return;
  }

  engine.edgeMode.phase = phase;
  engine.currentAction = action;
  engine.actionStartedAt = now;
  engine.walkPlan = null;
  engine.holdCooldownSet = true;
  dockForEdgeAction(action, {
    edge: engine.edgeMode.edge,
    persistentEdge: true,
    visibleWindowCssPx:
      phase === "hidden" ? edgeModeHiddenVisibleWindowCssPx : getEdgePeekVisibleWindowCssPx(action)
  });
}

function startEdgeRetreatCycle(now = performance.now()) {
  const action = actionById("edge_peek");

  if (!engine.edgeMode || !action) {
    return false;
  }

  engine.edgeMode.phase = "retreating";
  engine.edgeMode.hideAfterHoverAt = 0;
  engine.currentAction = action;
  engine.actionStartedAt = now - getEdgeRetreatFrameIndex(action) * getFrameDuration(action);
  engine.walkPlan = null;
  engine.holdCooldownSet = false;
  dockForEdgeAction(action, {
    edge: engine.edgeMode.edge,
    persistentEdge: true,
    visibleWindowCssPx: getEdgePeekVisibleWindowCssPx(action)
  });
  return true;
}

function finishEdgePeekCycle(now) {
  if (!engine.edgeMode) {
    return false;
  }

  setEdgeModeFramePhase("hidden", now);
  engine.edgeMode.nextPeekAt = now + randomBetween(...edgeModePeekIntervalMsRange);
  engine.edgeMode.hideAfterHoverAt = 0;
  return true;
}

function startEdgePeekCycle(reason = "edge_idle") {
  const action = actionById("edge_peek");

  if (!engine.edgeMode || !action) {
    return false;
  }

  engine.edgeMode.phase = "peeking";
  engine.edgeMode.hideAfterHoverAt = 0;
  return startAction("edge_peek", reason, {
    edge: engine.edgeMode.edge,
    persistentEdge: true,
    visibleWindowCssPx: getEdgePeekVisibleWindowCssPx(action)
  });
}

function enterEdgeMode(edge) {
  if (!isSupportedEdge(edge)) {
    return false;
  }

  engine.edgeMode = {
    edge,
    phase: "peeking",
    hovered: true,
    draggingOut: false,
    dragOutDistanceCssPx: 0,
    dragStartScreenX: null,
    dragStartScreenY: null,
    dragCurrentScreenY: null,
    nextPeekAt: 0,
    hideAfterHoverAt: 0
  };
  const started = startEdgePeekCycle("drag_edge");

  if (!started) {
    engine.edgeMode = null;
  }

  return started;
}

async function exitEdgeModeAfterDrag(pressId) {
  engine.edgeMode = null;
  engine.currentAction = null;
  engine.walkPlan = null;
  engine.holdCooldownSet = false;

  if (api.window.restorePetFromEdge) {
    engine.edgePlan = null;
    await api.window.restorePetFromEdge();
  } else {
    await releaseEdgeDock();
  }

  if (pressId !== engine.pressSequence) return;
  startAction("idle", "edge_drag_out");
}

function setEdgeModeHover(hovered) {
  if (!engine.edgeMode) {
    return;
  }

  engine.edgeMode.hovered = hovered;

  if (hovered) {
    engine.edgeMode.hideAfterHoverAt = 0;
    if (engine.edgeMode.phase !== "peeking") {
      setEdgeModeFramePhase("hold");
    }
  } else if (engine.edgeMode.phase === "hold") {
    engine.edgeMode.hideAfterHoverAt = performance.now() + edgeModeHideAfterHoverMs;
  }
}

function updateEdgeMode(now) {
  const edgeMode = engine.edgeMode;

  if (!edgeMode) {
    return;
  }

  if (engine.dragging) {
    // 首次触边仍属于按住手势：入口帧可推进，但不能自动缩回或重新停靠。
    // A held first-edge gesture may advance its entrance, but must not retreat or redock.
    if (
      engine.dragPhase === "edge_preview" &&
      edgeMode.phase === "peeking" &&
      engine.currentAction?.actionId === "edge_peek"
    ) {
      const retreatAt =
        getEdgeRetreatFrameIndex(engine.currentAction) * getFrameDuration(engine.currentAction);

      if (now - engine.actionStartedAt >= retreatAt) {
        setEdgeModeFramePhase("hold", now);
      }
    }
    return;
  }

  if (edgeMode.phase === "peeking" && edgeMode.hovered && engine.currentAction?.actionId === "edge_peek") {
    const retreatAt =
      getEdgeRetreatFrameIndex(engine.currentAction) * getFrameDuration(engine.currentAction);

    if (now - engine.actionStartedAt >= retreatAt) {
      setEdgeModeFramePhase("hold", now);
    }
    return;
  }

  if (edgeMode.hovered) {
    if (edgeMode.phase !== "hold") {
      setEdgeModeFramePhase("hold", now);
    }
    return;
  }

  if (edgeMode.phase === "hold" && edgeMode.hideAfterHoverAt && now >= edgeMode.hideAfterHoverAt) {
    startEdgeRetreatCycle(now);
    return;
  }

  if (edgeMode.phase === "hidden" && now >= edgeMode.nextPeekAt) {
    startEdgePeekCycle();
  }
}

// 动作状态切换与自然动作调度。 / Action state transitions and natural-action scheduling.
function startAction(actionId, reason = "auto", options = {}) {
  const action = actionById(actionId);

  if (!action || !canInterrupt(reason)) {
    return false;
  }

  if (engine.edgeMode && actionId !== "edge_peek" && reason !== "developer_test") {
    // 持续探边优先于任务状态，直到第二次手势明确将熊猫拖出屏幕边缘。
    // Persistent edge mode outranks task actions until a second gesture pulls the pet out.
    return false;
  }

  if (engine.currentAction?.actionId === "edge_peek" && !engine.edgeMode) {
    restoreEdgeDock();
  }

  engine.currentAction = action;
  engine.currentFrameIndex = 0;
  engine.actionStartedAt = performance.now();
  engine.walkPlan = actionId === "walk" ? makeWalkPlan(action) : null;
  engine.edgePlan = null;

  if (actionId === "edge_peek") {
    dockForEdgeAction(action, options);
  }

  engine.holdCooldownSet = false;
  return true;
}

function finishAction(now) {
  const finished = engine.currentAction;

  if (finished?.actionId === "edge_peek" && finishEdgePeekCycle(now)) {
    return;
  }

  if (finished) {
    setCooldown(finished, now);
  }

  if (finished?.actionId === "edge_peek") {
    restoreEdgeDock();
  }

  if (finished?.actionId === "pick_up") {
    engine.pickUpPress = null;
  }

  const nextActionId = finished?.next || "idle";
  const activePresentation = codexPresentationFor(engine.activeCodexStatus);
  const repeatDelayMsRange = activePresentation?.repeatDelayMsRange;
  const shouldRepeatCodexAction =
    finished?.actionId === activePresentation?.actionId &&
    Array.isArray(repeatDelayMsRange) &&
    repeatDelayMsRange.length === 2;
  engine.currentAction = null;
  engine.walkPlan = null;
  engine.edgePlan = null;
  engine.holdCooldownSet = false;
  startAction(nextActionId, "complete");

  if (shouldRepeatCodexAction) {
    engine.pendingCodexAction = {
      status: engine.activeCodexStatus,
      actionId: activePresentation.actionId,
      notBefore:
        Date.now() + randomBetween(repeatDelayMsRange[0], repeatDelayMsRange[1])
    };
  }
}

function maybeScheduleRest(now) {
  const plan = engine.restPlan;
  const presentation = codexPresentationFor(offlineConnectionStatus);
  if (!plan || !presentation) {
    return;
  }

  if (plan.phase !== "awake" && engine.currentAction.actionId === "idle") {
    resetRestPlan(now);
    return;
  }

  if (plan.phase === "awake" && engine.currentAction.actionId === "idle" &&
      plan.activityIndex < presentation.restActivityIds.length && now >= plan.nextActivityAt) {
    const actionId = presentation.restActivityIds[plan.activityIndex];
    if (startAction(actionId, "schedule")) {
      plan.activityIndex += 1;
      plan.nextActivityAt = now + getActionDuration(actionById(actionId)) +
        randomBetween(...presentation.activityDelayMsRange);
    }
    return;
  }

  if (plan.phase === "awake" && engine.currentAction.actionId === "idle" &&
      plan.activityIndex >= presentation.restActivityIds.length && now >= plan.sleepAt) {
    const napAction = actionById("lie_down");
    if (startAction("lie_down", "codex_event")) {
      plan.phase = "sleeping";
      plan.wakeAt = now + getActionDuration(napAction) +
        randomBetween(...presentation.napMsRange);
    }
    return;
  }

  if (engine.currentAction.actionId !== "lie_down") {
    return;
  }

  if (plan.phase === "sleeping" && now >= plan.wakeAt) {
    plan.phase = "waking";
    plan.wakeStartedAt = now;
    return;
  }

  if (plan.phase === "waking") {
    const wakeFrameCount = presentation.sleepFrameIndexes[0];
    const wakeDuration = (wakeFrameCount + 1) * getFrameDuration(engine.currentAction);
    if (now - plan.wakeStartedAt >= wakeDuration && startAction("idle", "codex_event")) {
      resetRestPlan(now);
    }
  }
}

function maybeSchedule(now) {
  if (
    startupTestCycleAll || isUserInteractionActive() || engine.clickThrough || !engine.currentAction ||
    Date.now() < engine.codexTestUntil
  ) {
    return;
  }

  if (!["idle", offlineConnectionStatus].includes(engine.activeCodexStatus)) {
    return;
  }

  if (
    engine.activeCodexStatus === "idle" &&
    engine.activeConnectionStatus === "connected" &&
    !engine.restPlan &&
    now >= engine.idleRestAt
  ) {
    resetRestPlan(now);
  }

  maybeScheduleRest(now);
  if (engine.currentAction.actionId !== "idle") {
    return;
  }

  if (isWithinActionMinHold(engine.currentAction, now)) {
    return;
  }

  if (!engine.nextScheduleAt) {
    engine.nextScheduleAt =
      now + randomBetween(idleBlinkIntervalMsRange[0], idleBlinkIntervalMsRange[1]);
    return;
  }

  if (now < engine.nextScheduleAt) {
    return;
  }

  engine.nextScheduleAt =
    now + randomBetween(idleBlinkIntervalMsRange[0], idleBlinkIntervalMsRange[1]);

  const idleAmbientActions = codexPresentationFor(engine.activeCodexStatus)?.ambientActionIds || [];
  const blinkActionId = idleAmbientActions.find(
    (actionId) => actionId === "blink" && isActionDue(actionId, now)
  );

  if (blinkActionId) {
    startAction(blinkActionId, "schedule");
  }
}

// 画面位移、缩放、镜像与特效合成。 / Compose movement, scale, mirroring, and visual effects.
function moveForWalk(now) {
  const action = engine.currentAction;

  if (!engine.walkPlan || !action) {
    return;
  }

  const duration = getActionDuration(action);
  const elapsed = Math.max(0, Math.min(now - engine.actionStartedAt, duration));
  let progress = elapsed / duration;

  if (action.motion?.movementStyle === "frame-step") {
    const stepCount = action.motion.stepCount || Math.max(1, action.asset.frames - 1);
    progress = Math.min(1, getRawFrameIndex(action, elapsed) / stepCount);
  } else if (action.motion?.movementStyle === "gait-step") {
    progress = getGaitStepProgress(action, elapsed, duration);
  }

  const targetMoved = engine.walkPlan.distance * progress;
  const delta = targetMoved - engine.walkPlan.moved;

  if (Math.abs(delta) >= 0.1) {
    engine.walkPlan.moved = targetMoved;
    api.window.movePetBy({
      x: delta * engine.walkPlan.direction, y: 0, avoidCursor: action.motion?.avoidCursor === true
    });
  }
}

function getGaitStepProgress(action, elapsed, duration) {
  const frames = Math.max(1, action.asset?.frames || 1);
  const rawFrameIndex = getRawFrameIndex(action, elapsed);
  const fallbackCycles = Math.max(1, Math.round(duration / (frames * getFrameDuration(action))));
  const cycles = Math.max(1, Number(action.playback?.cycles) || fallbackCycles);
  const totalFrames = frames * cycles;

  if (rawFrameIndex >= totalFrames || elapsed >= duration) {
    return 1;
  }

  const cycleIndex = Math.min(cycles - 1, Math.floor(rawFrameIndex / frames));
  const frameIndex = rawFrameIndex % frames;
  const gaitProgress = action.motion?.gaitProgressByFrame;
  const frameProgress =
    Array.isArray(gaitProgress) && Number.isFinite(Number(gaitProgress[frameIndex]))
      ? Number(gaitProgress[frameIndex])
      : frameIndex / Math.max(1, frames - 1);

  return Math.max(0, Math.min(1, (cycleIndex + Math.max(0, Math.min(1, frameProgress))) / cycles));
}

function getFrameBobOffset(action, frameIndex) {
  const bobCssPx = action.motion?.bobCssPx || 0;

  if (!bobCssPx || action.actionId !== "walk") {
    return 0;
  }

  const bobSequence = action.motion?.bobSequenceCssPx;

  if (Array.isArray(bobSequence) && bobSequence.length) {
    const offset = Number(bobSequence[frameIndex % bobSequence.length]);
    return Number.isFinite(offset) ? offset : 0;
  }

  return frameIndex % 2 === 1 ? -bobCssPx : 0;
}

function getSpriteTransform(action, frameIndex) {
  const mirrorX =
    (action.actionId === "walk" && engine.walkPlan?.mirrorX) ||
    (action.actionId === "edge_peek" && engine.edgePlan?.mirrorX)
      ? -1
      : 1;
  const bobY = getFrameBobOffset(action, frameIndex);
  return `translateY(${bobY}px) scaleX(${mirrorX})`;
}

function setSpriteRect(sprite, action, frameIndex) {
  sprite.style.left = `${engine.renderRect.x}px`;
  sprite.style.top = `${engine.renderRect.y}px`;
  sprite.style.width = `${engine.renderRect.width}px`;
  sprite.style.height = `${engine.renderRect.height}px`;
  sprite.style.transform = getSpriteTransform(action, frameIndex);

  if (sprite === petSprite) {
    sprite.classList.toggle("no-extra-shadow", action.actionId === "pick_up");
  }
}

function hideEffectSprite() {
  petFxSprite.hidden = true;
  petFxSprite.removeAttribute("src");
}

function drawEffectFrame(action, frameIndex) {
  const effects = engine.effectFrames.get(action.actionId);
  const effect = effects?.find((item) => item.layer === "under-pet") || effects?.[0];

  if (!effect?.frames?.length) {
    hideEffectSprite();
    return;
  }

  const effectFrameIndex =
    effect.sync === "action-frame"
      ? Math.min(frameIndex, effect.frames.length - 1)
      : frameIndex % effect.frames.length;
  const image = effect.frames[effectFrameIndex];

  if (!image) {
    hideEffectSprite();
    return;
  }

  petFxSprite.hidden = false;
  petFxSprite.src = image.src;
  petFxSprite.style.opacity = String(effect.opacity ?? 1);
  setSpriteRect(petFxSprite, action, frameIndex);
}

function getEdgeModeFrameOverride(action) {
  if (!engine.edgeMode || action.actionId !== "edge_peek") {
    return null;
  }

  if (engine.edgeMode.phase === "hold") {
    return getEdgeHoldFrameIndex(action);
  }

  if (engine.edgeMode.phase === "hidden") {
    return getEdgeHiddenFrameIndex(action);
  }

  return null;
}

function getRestFrameOverride(action, now, elapsed) {
  const plan = engine.restPlan;
  if (!plan || action.actionId !== "lie_down") {
    return null;
  }

  const presentation = codexPresentationFor(offlineConnectionStatus);
  if (plan.phase === "waking") {
    const firstFrame = presentation.sleepFrameIndexes[0];
    return Math.max(0, firstFrame - Math.floor(
      (now - plan.wakeStartedAt) / getFrameDuration(action)
    ));
  }

  if (plan.phase === "sleeping" && elapsed >= getActionDuration(action)) {
    const sleepElapsed = elapsed - getActionDuration(action);
    const index = Math.floor(sleepElapsed / presentation.sleepFrameDurationMs) %
      presentation.sleepFrameIndexes.length;
    return presentation.sleepFrameIndexes[index];
  }

  return null;
}

function drawFrame(now) {
  const action = engine.currentAction;

  if (!action) {
    return;
  }

  const frames = engine.frames.get(action.actionId);

  if (!frames?.length) {
    return;
  }

  const elapsed = Math.max(0, now - engine.actionStartedAt);
  const edgeModeFrameIndex = getEdgeModeFrameOverride(action);
  const restFrameIndex = getRestFrameOverride(action, now, elapsed);
  const pressHoldFrameIndex = getPickUpPressFrameIndex(action, frames.length, elapsed, now);
  const holdLastFrameIndex = getHoldLastFrameIndex(action, frames.length, elapsed);
  // 固定姿态先于普通时间轴：探边、睡眠和拎起不能被自动播放帧覆盖。
  // Pinned interaction/rest poses take precedence over the ordinary frame timeline.
  const frameIndex =
    edgeModeFrameIndex ??
    restFrameIndex ??
    pressHoldFrameIndex ??
    holdLastFrameIndex ??
    getFrameIndex(action, frames.length, elapsed);
  const image = frames[frameIndex];

  engine.currentFrameIndex = frameIndex;
  drawEffectFrame(action, frameIndex);
  petSprite.src = softenedIdleFrames.get(image) ?? image.src;
  setSpriteRect(petSprite, action, frameIndex);
  drawDebug(action);

  if (edgeModeFrameIndex !== null || pressHoldFrameIndex !== null) {
    return;
  }

  if (!action.loop && elapsed >= getActionDuration(action)) {
    if (action.holdLastFrame) {
      if (!engine.holdCooldownSet) {
        setCooldown(action, now);
        engine.holdCooldownSet = true;
      }
      return;
    }

    finishAction(now);
  }
}

function scaleBox(box) {
  return {
    x: engine.renderRect.x + box.x * engine.renderRect.scale,
    y: engine.renderRect.y + box.y * engine.renderRect.scale,
    width: box.width * engine.renderRect.scale,
    height: box.height * engine.renderRect.scale
  };
}

function setBoxElement(boxElement, box, visible) {
  boxElement.hidden = !visible;

  if (!visible) {
    return;
  }

  boxElement.style.left = `${box.x}px`;
  boxElement.style.top = `${box.y}px`;
  boxElement.style.width = `${box.width}px`;
  boxElement.style.height = `${box.height}px`;
}

function drawDebug(action) {
  if (!debugOverlayEnabled || !action.boxes) {
    Object.values(debugBoxes).forEach((box) => setBoxElement(box, null, false));
    return;
  }

  setBoxElement(debugBoxes.safe, scaleBox(action.boxes.safeBox), true);
  setBoxElement(debugBoxes.click, scaleBox(action.boxes.clickBox), true);
  setBoxElement(debugBoxes.body, scaleBox(action.boxes.bodyBox), true);
}

function buildActionTestCycle(actions) {
  return actions.flatMap((action) => action.actionId === "edge_peek"
    ? [
        { actionId: "edge_peek", edge: "left" },
        { actionId: "edge_peek", edge: "right" }
      ]
    : [{ actionId: action.actionId }]);
}

function updateActionTestCycle(now) {
  if (
    !startupTestCycleAll ||
    !engine.testCycleEntries.length ||
    engine.dragging ||
    engine.edgeMode ||
    now < engine.testCycleNextAt
  ) {
    return;
  }

  const entry = engine.testCycleEntries[engine.testCycleIndex];
  const action = actionById(entry.actionId);
  if (!action || !startAction(entry.actionId, "developer_test", { edge: entry.edge })) {
    engine.testCycleNextAt = now + 1000;
    return;
  }

  engine.testCycleIndex = (engine.testCycleIndex + 1) % engine.testCycleEntries.length;
  engine.testCycleNextAt = now + getActionDuration(action) +
    (action.holdLastFrame ? 1600 : 0) + 500;
}

// 每帧更新入口。 / Per-frame update entry point.
function tick(now) {
  if (!engine.lastTickAt) {
    engine.lastTickAt = now;
  }

  updateEdgeMode(now);
  updateActionTestCycle(now);
  tryStartPendingCodexAction();
  maybeSchedule(now);

  if (engine.currentAction?.actionId === "walk") {
    moveForWalk(now);
  }

  drawFrame(now);
  engine.lastTickAt = now;
  window.requestAnimationFrame(tick);
}

// 长按拎起交互：按下、循环挣扎、松开落下。 / Press-and-hold pick-up interaction: lift, loop, and release.
function clearPendingPickUpTimer() {
  if (!engine.pendingPickUpTimer) {
    return;
  }

  window.clearTimeout(engine.pendingPickUpTimer);
  engine.pendingPickUpTimer = null;
}

function cancelPickUpPress(options = {}) {
  const wasPickUpAction = engine.currentAction?.actionId === "pick_up";

  clearPendingPickUpTimer();
  engine.pickUpPress = null;

  if (options.startIdle && wasPickUpAction) {
    startAction("idle", options.reason || "pick_up_cancel");
  }
}

function isPrimaryButtonReleased(event) {
  return Number.isFinite(event?.buttons) && (event.buttons & 1) === 0;
}

function beginPickUpPressForId(pressId, options = {}) {
  const action = actionById("pick_up");
  const playback = action ? getPressHoldPlayback(action) : null;

  if (!action || !playback || engine.clickThrough || engine.edgeMode) {
    return false;
  }

  clearPendingPickUpTimer();
  engine.pickUpPress = {
    pressId,
    phase: "pending",
    holdStartedAt: 0
  };

  const configuredDelay = Number(playback.startDelayMs);
  const startDelay = Number.isFinite(configuredDelay) ? configuredDelay : pickUpHoldStartDelayMs;

  const startPickUpPress = () => {
    if (engine.pickUpPress?.pressId !== pressId) return;
    engine.pendingPickUpTimer = null;

    if (!engine.dragging || engine.clickThrough || engine.edgeMode) {
      engine.pickUpPress = null;
      return;
    }

    engine.pickUpPress.phase = "lifting";
    engine.pickUpPress.holdStartedAt = 0;

    if (!startAction("pick_up", "drag_start")) {
      engine.pickUpPress = null;
      return;
    }

    const frames = engine.frames.get("pick_up");

    if (frames?.length) {
      const now = performance.now();
      const pressStartFrame = getPickUpPressStartFrame(action, frames.length);
      engine.actionStartedAt = now - pressStartFrame * getFrameDuration(action);
      engine.currentFrameIndex = pressStartFrame;
    }
  };

  if (options.immediate) {
    startPickUpPress();
  } else {
    engine.pendingPickUpTimer = window.setTimeout(startPickUpPress, Math.max(0, startDelay));
  }

  return true;
}

function releasePickUpPress() {
  const press = engine.pickUpPress;

  clearPendingPickUpTimer();

  if (!press) {
    return false;
  }

  if (press.phase === "pending") {
    engine.pickUpPress = null;
    return false;
  }

  const action = actionById("pick_up");
  const frames = engine.frames.get("pick_up");

  if (!action || !frames?.length) {
    engine.pickUpPress = null;
    return false;
  }

  if (engine.currentAction?.actionId !== "pick_up" && !startAction("pick_up", "drag_start")) {
    engine.pickUpPress = null;
    return false;
  }

  const now = performance.now();
  const frameDuration = getFrameDuration(action);
  const releaseStartFrame = getPickUpReleaseStartFrame(action, frames.length);
  const pressStartFrame = getPickUpPressStartFrame(action, frames.length);
  const firstHoldFrame = getPickUpHoldFrameIndexes(action, frames.length)[0];
  const rawFrameIndex = getRawFrameIndex(action, Math.max(0, now - engine.actionStartedAt));
  const startFrame = getPickUpReleaseFrame(
    press.phase,
    rawFrameIndex,
    pressStartFrame,
    firstHoldFrame,
    releaseStartFrame,
    frames.length
  );

  press.phase = "releasing";
  press.holdStartedAt = 0;
  // 把时间原点移到落地帧；下一次 requestAnimationFrame 会从此帧继续，而非重播拎起。
  // Rebase the clock onto the landing frame so the next tick never replays the lift.
  engine.actionStartedAt = now - startFrame * frameDuration;
  engine.currentFrameIndex = startFrame;
  return true;
}

function recordPetInteraction(interactionType) {
  if (!api.stats?.recordInteraction) {
    return;
  }

  const interactionId =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  api.stats
    .recordInteraction({ interactionId, interactionType })
    .catch((error) => console.error("Record pet interaction failed", error));
}

function renderPetTestAction(state) {
  if (!state?.actionId) {
    return;
  }

  const action = actionById(state.actionId);
  const testDuration = action?.loop
    ? 60000
    : action
      ? Math.min(getActionDuration(action) + 300, 7000)
      : 2500;
  engine.codexTestUntil = Date.now() + testDuration;
  const started = startAction(state.actionId, "developer_test", {
    edge: state.edge
  });

  if (!started) {
    console.error(`Developer action is unavailable: ${state.actionId}`);
    return;
  }

  const currentPresentation = codexPresentationFor(engine.activeCodexStatus);
  engine.pendingCodexAction = currentPresentation?.actionId
    ? {
        status: engine.activeCodexStatus,
        actionId: currentPresentation.actionId
      }
    : null;

}

function renderPetTestCodexStatus(state) {
  const presentation = codexPresentationFor(state?.codexStatus);
  if (!presentation) {
    console.error(`Developer Codex status is unavailable: ${state?.codexStatus || "unknown"}`);
    return;
  }

  const action = actionById(presentation.actionId);
  const testDuration = action?.loop
    ? 60000
    : action
      ? Math.min(getActionDuration(action) + 300, 7000)
      : 2500;
  engine.codexTestUntil = Date.now() + testDuration;
  const started = startAction(presentation.actionId, "developer_test");

  if (!started) {
    console.error(`Developer status action is unavailable: ${presentation.actionId}`);
    return;
  }

  const currentPresentation = codexPresentationFor(engine.activeCodexStatus);
  engine.pendingCodexAction = currentPresentation?.actionId
    ? {
        status: engine.activeCodexStatus,
        actionId: currentPresentation.actionId
      }
    : null;

}

// 鼠标与指针事件统一驱动拖拽、拎起和探边。 / Pointer and mouse events drive dragging, pick-up, and edge-peek behavior.
root.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  void finishPointerPress({ type: "pointercancel" });
  api.window.showPetMenu();
});

root.addEventListener("dblclick", (event) => {
  if (event.button !== 0 || engine.clickThrough) {
    return;
  }

  event.preventDefault();
  cancelPickUpPress({ startIdle: true, reason: "panel_open" });
  api.panel.toggle();
  recordPetInteraction("double_click");
});

root.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !event.isPrimary || engine.clickThrough) {
    return;
  }

  engine.dragging = true;
  engine.pressInput = "pointer";
  engine.activePointerId = event.pointerId;
  engine.pressSequence += 1;
  engine.dragPhase = engine.edgeMode ? "edge_mode" : "free";
  engine.moved = false;
  engine.dragMovePromise = Promise.resolve();
  setDraggingCursor(true);

  try {
    root.setPointerCapture(event.pointerId);
  } catch (error) {
    console.error("Set pointer capture failed", error);
  }
  if (event.pointerType === "mouse") api.window.watchPetPress?.(engine.pressSequence);

  if (engine.edgeMode) {
    engine.edgeMode.draggingOut = true;
    engine.edgeMode.dragOutDistanceCssPx = 0;
    setEdgeModeDragAnchor(engine.edgeMode, getPointerScreenPosition(event));
    setEdgeModeHover(true);
  } else {
    startAction("idle", "drag_start");
    beginPickUpPressForId(engine.pressSequence);
  }
});

root.addEventListener("mousedown", (event) => {
  if (event.button !== 0 || engine.dragging || engine.clickThrough) {
    return;
  }

  engine.dragging = true;
  engine.pressInput = "mouse";
  engine.pressSequence += 1;
  api.window.watchPetPress?.(engine.pressSequence);
  engine.dragPhase = engine.edgeMode ? "edge_mode" : "free";
  engine.moved = false;
  engine.dragMovePromise = Promise.resolve();
  setDraggingCursor(true);

  if (engine.edgeMode) {
    engine.edgeMode.draggingOut = true;
    engine.edgeMode.dragOutDistanceCssPx = 0;
    setEdgeModeDragAnchor(engine.edgeMode, getPointerScreenPosition(event));
    setEdgeModeHover(true);
  } else {
    startAction("idle", "drag_start");
    beginPickUpPressForId(engine.pressSequence);
  }
});

function getPointerScreenPosition(event) {
  return {
    x: Number.isFinite(event?.screenX) ? event.screenX : null,
    y: Number.isFinite(event?.screenY) ? event.screenY : null
  };
}

function setEdgeModeDragAnchor(edgeMode, pointerScreenPosition) {
  edgeMode.dragStartScreenX = pointerScreenPosition?.x ?? null;
  edgeMode.dragStartScreenY = pointerScreenPosition?.y ?? null;
  edgeMode.dragCurrentScreenY = pointerScreenPosition?.y ?? null;
}

function recordEdgeModeDragOutDistance(delta, pointerScreenPosition) {
  const edgeMode = engine.edgeMode;

  if (!edgeMode?.draggingOut) {
    return;
  }

  if (Number.isFinite(pointerScreenPosition?.y)) {
    edgeMode.dragCurrentScreenY = pointerScreenPosition.y;
  }

  if (
    Number.isFinite(edgeMode.dragStartScreenX) &&
    Number.isFinite(pointerScreenPosition?.x)
  ) {
    const absoluteAwayDistance =
      edgeMode.edge === "left"
        ? pointerScreenPosition.x - edgeMode.dragStartScreenX
        : edgeMode.dragStartScreenX - pointerScreenPosition.x;
    edgeMode.dragOutDistanceCssPx = Math.max(0, absoluteAwayDistance);
    return;
  }

  const awayDelta = edgeMode.edge === "left" ? delta.x : -delta.x;

  if (awayDelta <= 0) {
    edgeMode.dragOutDistanceCssPx = Math.max(0, edgeMode.dragOutDistanceCssPx + awayDelta);
    return;
  }

  edgeMode.dragOutDistanceCssPx += awayDelta;
}

function getEdgeModeExitDelta(edgeMode) {
  const verticalDelta =
    Number.isFinite(edgeMode.dragStartScreenY) &&
    Number.isFinite(edgeMode.dragCurrentScreenY)
      ? edgeMode.dragCurrentScreenY - edgeMode.dragStartScreenY
      : 0;

  return {
    x: edgeMode.edge === "left"
      ? edgeMode.dragOutDistanceCssPx
      : -edgeMode.dragOutDistanceCssPx,
    y: verticalDelta
  };
}

async function maybeExitEdgeModeDuringDrag(pressId) {
  if (
    engine.dragPhase !== "edge_mode" ||
    !engine.edgeMode?.draggingOut ||
    !engine.moved ||
    engine.edgeMode.dragOutDistanceCssPx < edgeModeDragOutExitDistanceCssPx
  ) {
    return null;
  }

  const exitDelta = getEdgeModeExitDelta(engine.edgeMode);

  try {
    await exitEdgeModeAfterDrag(pressId);
    if (pressId !== engine.pressSequence) return null;
    engine.dragPhase = engine.dragging ? "free" : "idle";

    if (engine.dragging) {
      beginPickUpPressForId(pressId, { immediate: true });
    }
    return exitDelta;
  } catch (error) {
    console.error("Exit edge mode during drag failed", error);
  }

  return null;
}

function maybeEnterEdgePreviewDuringDrag(pressId, intent, pointerScreenPosition) {
  if (
    !engine.dragging ||
    engine.dragPhase !== "free" ||
    engine.edgeMode ||
    engine.clickThrough ||
    !intent?.eligible ||
    !isSupportedEdge(intent.edge)
  ) {
    return false;
  }

  cancelPickUpPress();
  engine.dragPhase = "edge_preview";

  if (!enterEdgeMode(intent.edge)) {
    engine.dragPhase = "free";
    beginPickUpPressForId(pressId, { immediate: true });
    return false;
  }

  // The first edge contact commits this gesture to magnetic preview.
  // 首次触边即锁定本次手势；只有松手后再次按住，才能把熊猫拖出边缘。
  engine.edgeMode.draggingOut = false;
  engine.edgeMode.dragOutDistanceCssPx = 0;
  setEdgeModeDragAnchor(engine.edgeMode, null);
  setEdgeModeHover(true);
  return true;
}

function queueDragMove(delta, pressId, pointerScreenPosition) {
  engine.dragMovePromise = engine.dragMovePromise
    .then(async () => {
      // Mouse pointerId may be reused, so bind queued work to the press sequence.
      if (pressId !== engine.pressSequence) return;
      recordEdgeModeDragOutDistance(delta, pointerScreenPosition);
      const edgeExitDelta = await maybeExitEdgeModeDuringDrag(pressId);
      if (pressId !== engine.pressSequence) return;

      if (edgeExitDelta) {
        await api.window.movePetBy(edgeExitDelta);
        return;
      }

      // Any active edge mode is magnetic. The first gesture stays locked;
      // only a later edge-mode press may accumulate an intentional exit.
      // 探边状态始终锁定停靠；只有后续再次按住，才允许累计拖出距离。
      if (engine.edgeMode) {
        return;
      }

      const moveResult = await api.window.movePetBy({ ...delta, dragging: true });
      if (pressId !== engine.pressSequence) return;
      maybeEnterEdgePreviewDuringDrag(
        pressId,
        moveResult?.edgeIntent,
        pointerScreenPosition
      );
    })
    .catch((error) => {
      console.error("Move pet during drag failed", error);
    });
}

async function maybeStartEdgePeekAfterDrag(pressId) {
  if (!engine.moved || engine.clickThrough || !api.window.getPetEdgeIntent) {
    return false;
  }

  try {
    const intent = await api.window.getPetEdgeIntent();
    if (pressId !== engine.pressSequence) return false;

    if (intent?.eligible && isSupportedEdge(intent.edge)) {
      enterEdgeMode(intent.edge);
      return true;
    }
  } catch (error) {
    console.error("Get pet edge intent failed", error);
  }

  return false;
}

async function finishEdgeModeDrag(finishedDragPhase, pressId) {
  const edgeMode = engine.edgeMode;

  if (!edgeMode) {
    return false;
  }

  const shouldExitEdgeMode =
    engine.moved && edgeMode.dragOutDistanceCssPx >= edgeModeDragOutExitDistanceCssPx;

  edgeMode.draggingOut = false;
  edgeMode.dragOutDistanceCssPx = 0;
  edgeMode.dragStartScreenX = null;
  edgeMode.dragStartScreenY = null;
  edgeMode.dragCurrentScreenY = null;

  if (!shouldExitEdgeMode) {
    if (finishedDragPhase === "edge_preview") {
      setEdgeModeHover(true);
      return true;
    }

    startEdgePeekCycle("drag_edge");
    return true;
  }

  await exitEdgeModeAfterDrag(pressId);
  return true;
}

window.addEventListener("pointermove", (event) => {
  if (!engine.dragging || engine.pressInput === "mouse" || event.pointerId !== engine.activePointerId) {
    return;
  }

  if (isPrimaryButtonReleased(event)) {
    void finishPointerPress(event);
    return;
  }

  if (Math.abs(event.movementX) + Math.abs(event.movementY) > 0) {
    engine.moved = true;
    queueDragMove(
      { x: event.movementX, y: event.movementY },
      engine.pressSequence,
      getPointerScreenPosition(event)
    );
  }
});

window.addEventListener("mousemove", (event) => {
  if (!engine.dragging || engine.pressInput !== "mouse") {
    return;
  }

  if (isPrimaryButtonReleased(event)) {
    void finishPointerPress(event);
    return;
  }

  if (Math.abs(event.movementX) + Math.abs(event.movementY) > 0) {
    engine.moved = true;
    queueDragMove(
      { x: event.movementX, y: event.movementY },
      engine.pressSequence,
      getPointerScreenPosition(event)
    );
  }
});

function releasePressCapture() {
  const pointerId = engine.activePointerId;
  engine.activePointerId = null;
  if (pointerId === null) return;
  try {
    if (root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
  } catch (error) {
    console.error("Release pointer capture failed", error);
  }
}

async function finishPointerPress(event) {
  if (!engine.dragging) {
    releasePressCapture();
    return;
  }

  const moved = engine.moved;
  const finishedPress = engine.pressSequence;
  const completedPickUp =
    engine.pickUpPress?.phase !== undefined &&
    engine.pickUpPress.phase !== "pending";
  const shouldRecordInteraction = event?.type !== "pointercancel";
  const finishedDragPhase = engine.dragPhase;
  engine.dragging = false;
  engine.pressInput = null;
  engine.dragPhase = "idle";
  setDraggingCursor(false);
  // Mouseup/blur do not carry pointerId. Release the original pointer capture
  // before any animation or async window moves can fail or be delayed.
  releasePressCapture();

  // Visual release must start before queued window-move IPC calls finish.
  // 视觉落下必须先于排队中的窗口移动 IPC 收尾开始。
  const pickUpReleaseStarted = releasePickUpPress();

  await engine.dragMovePromise;
  if (finishedPress !== engine.pressSequence) return;

  const handledEdgeModeDrag = await finishEdgeModeDrag(finishedDragPhase, finishedPress);
  if (finishedPress !== engine.pressSequence) return;
  const enteredEdgeMode = !handledEdgeModeDrag && await maybeStartEdgePeekAfterDrag(finishedPress);
  if (finishedPress !== engine.pressSequence) return;
  engine.dragPhase = "idle";

  if (handledEdgeModeDrag || enteredEdgeMode) {
    cancelPickUpPress();
  } else if (!pickUpReleaseStarted) {
    releasePickUpPress();
  }

  resumeAfterInteraction(performance.now());

  if (shouldRecordInteraction) {
    if (moved) {
      recordPetInteraction("drag_drop");
    } else if (completedPickUp) {
      recordPetInteraction("pick_up");
    }
  }
}

function finishPrimaryPress(event) {
  if (event.button !== 0 ||
      (event.type === "pointerup" && event.pointerId !== engine.activePointerId)) return;
  void finishPointerPress(event);
}

window.addEventListener("pointerup", finishPrimaryPress);
window.addEventListener("mouseup", finishPrimaryPress);
api.events.onPhysicalPetPressEnded?.((press) => {
  // An older recovery notification must never cancel a newer press.
  if ((press ?? 0) === engine.pressSequence) {
    void finishPointerPress({ type: "pointercancel" });
  }
});
window.addEventListener("blur", () => {
  void finishPointerPress({ type: "pointercancel" });
});
root.addEventListener("lostpointercapture", (event) => {
  if (engine.dragging && engine.pressInput !== "mouse" &&
      event.pointerId === engine.activePointerId && !root.hasPointerCapture(event.pointerId)) {
    void finishPointerPress(event);
  }
});
window.addEventListener("pointercancel", (event) => {
  if (event.pointerId !== engine.activePointerId) return;
  cancelPickUpPress({ startIdle: true, reason: "pointer_cancel" });
  finishPointerPress(event);
});

root.addEventListener("pointerenter", () => {
  setEdgeModeHover(true);
});

root.addEventListener("pointerleave", (event) => {
  if (
    engine.dragging &&
    engine.pressInput !== "mouse" &&
    event.pointerId === engine.activePointerId &&
    !root.hasPointerCapture(event.pointerId)
  ) {
    void finishPointerPress(event);
    return;
  }

  if (!engine.dragging) {
    setEdgeModeHover(false);
  }
});

function softenIdleEdges(frame, idleFrameIndex) {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return frame.src;
  ctx.drawImage(frame, 0, 0);
  const pixels = ctx.getImageData(0, 0, size, size);
  const alpha = new Uint8Array(size * size);
  for (let i = 0; i < alpha.length; i++) alpha[i] = pixels.data[i * 4 + 3];

  // Soften a one-source-pixel outline within the ear and foot regions only.
  // Use the original alpha for every sample so processing order cannot affect the result.
  const tight = (i) => Math.min(alpha[i], alpha[i - 1], alpha[i + 1], alpha[i - size], alpha[i + size]);
  const regions = [[48, 55, 94, 108], [161, 55, 212, 108], [46, 188, 210, 228]];
  for (const [left, top, right, bottom] of regions) {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = y * size + x;
        const offset = i * 4;
        const nearLeft = tight(i - 1);
        const nearRight = tight(i + 1);
        const nearTop = tight(i - size);
        const nearBottom = tight(i + size);
        const outline = (4 * tight(i) + nearLeft + nearRight + nearTop + nearBottom) / 8;
        let opacity = alpha[i] * (0.2 + 0.8 * outline / 255);

        if (idleFrameIndex !== null) {
          const red = pixels.data[offset];
          const green = pixels.data[offset + 1];
          const blue = pixels.data[offset + 2];
          const brightness = Math.min(red, green, blue);
          // Idle frames 2 and 3 have detached light flecks just below the belly.
          if ((idleFrameIndex === 1 || idleFrameIndex === 2) &&
              x >= 128 && x <= 144 && y >= 198 && y <= 207) {
            const residue = Math.max(0, Math.min(1, (brightness - 60) / 40));
            opacity *= 1 - residue;
          }
          // Suppress light matte on the black contour while keeping its coverage.
          let outerAlpha = Math.min(nearLeft, nearRight, nearTop, nearBottom);
          const onEarRim = y < 108 && (x < 76 || x > 183 || y < 77);
          const onFootRim = y >= 209;
          if (onEarRim) {
            // The bright band extends inward from the alpha edge on these frames.
            const nearbyRim = Math.min(tight(i - 3), tight(i + 3), tight(i - 3 * size), tight(i + 3 * size));
            outerAlpha = (outerAlpha + nearbyRim) / 2;
          }
          const rimTone = onEarRim ? 29 : 38;
          const outsideFace = y < 103 && (x < 68 || x > 194);
          if ((onEarRim || onFootRim) && outerAlpha < 200 &&
              brightness > rimTone && (outsideFace || Math.max(red, green, blue) < 165)) {
            const tone = (rimTone + (brightness - rimTone) * outerAlpha / 255) / brightness;
            pixels.data[offset] = red * tone;
            pixels.data[offset + 1] = green * tone;
            pixels.data[offset + 2] = blue * tone;
          }
        }
        pixels.data[offset + 3] = opacity;
      }
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

// 启动时先完整预载动作资源，再进入渲染循环。 / Preload all action assets before starting the render loop.
async function boot() {
  try {
    await loadManifestAndFrames();
    if (api.idleEdgeCleanup) {
      for (const actionId of ["idle", "blink"]) {
        (engine.frames.get(actionId) ?? []).forEach((frame, index) => {
          softenedIdleFrames.set(frame, softenIdleEdges(frame, actionId === "idle" ? index : null));
        });
      }
    }
    startAction("idle", "boot");
    setWindowState(await api.window.getState());
    api.events.onStateChanged(setWindowState);
    api.events.onPetTestAction(renderPetTestAction);
    api.events.onPetTestCodexStatus(renderPetTestCodexStatus);
    api.events.onPetGreetingRequested(tryPlayGreeting);
    api.events.onCodexStatusChanged(renderCodexState);
    renderCodexState(await api.codex.getSnapshot());

    if (!startupTestActionId && !startupTestCycleAll && (await api.greeting.consumeFirstLaunch())) {
      tryPlayGreeting();
    }

    if (startupTestCycleAll) {
      engine.testCycleEntries = buildActionTestCycle(engine.manifest.actions);
      updateActionTestCycle(performance.now());
    } else if (startupTestActionId) {
      renderPetTestAction({
        actionId: startupTestActionId,
        edge: startupTestEdge === "left" || startupTestEdge === "right" ? startupTestEdge : undefined
      });
    }

    window.requestAnimationFrame(tick);
  } catch (error) {
    console.error(error);
  }
}

boot();
