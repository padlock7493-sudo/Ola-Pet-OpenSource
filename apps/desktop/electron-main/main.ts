/**
 * Electron 主进程：管理透明熊猫窗口、系统菜单、拖拽位移和屏幕边缘停靠。
 * Electron main process: owns the transparent panda window, system menus,
 * drag movement, and screen-edge docking.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  Tray,
  type MenuItemConstructorOptions
} from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { annualAccountUsage, readAccountUsage } from "./account-usage.js";
import { CodexMonitor } from "./codex-monitor.js";
import {
  defaultMonitorSnapshot,
  type AnnualShareDetails,
  type CodexMonitorSnapshot,
  type CodexStatus,
  type InteractionType,
  type StatsPanelSnapshot
} from "./domain.js";
import { chooseAvatar, getAvatarDataUrl, normalizeProfileName, resetAvatar } from "./profile.js";
import { capturePanelShareCard, decodeShareCard } from "./share-card.js";
import { AppStore, localDateKey } from "./store.js";
import { createWindowsPetPressWatch } from "./windows-pet-press.js";
import {
  clampPetPosition,
  clampVisibleWindowWidth,
  dockedPetBounds,
  dragWorkArea,
  initialPetBounds,
  joinedDisplayEdges,
  panelBounds,
  petEdgeIntent,
  petMenuBounds,
  shareBounds
} from "./window-geometry.js";

const productName = "Ola Pet";
const productNameZh = "Ola宠";
const appBundleId = "com.olapet.desktop";

app.setName(productName);
const repairingUsage = process.argv.includes("--repair-token-usage");
const hasInstanceLock = app.requestSingleInstanceLock({ repairingUsage });
if (!hasInstanceLock) {
  if (repairingUsage) {
    console.error("请先退出正在运行的 Ola Pet，再修复 Token 统计。");
    app.exit(1);
  } else app.quit();
}
app.on("second-instance", (_event, argv, _cwd, data) => {
  // Maintenance neither provides window IPC nor asks a running pet to appear.
  if (repairingUsage || argv.includes("--repair-token-usage") ||
      (data && typeof data === "object" && "repairingUsage" in data && data.repairingUsage === true)) return;
  if (app.isReady()) {
    setPetVisible(true);
    panelWindow?.show();
    panelWindow?.focus();
  }
});

type WindowState = {
  alwaysOnTop: boolean;
  clickThrough: boolean;
  petVisible: boolean;
};

type PetTestActionId =
  | "idle"
  | "blink"
  | "pick_up"
  | "walk"
  | "typing"
  | "white_flag"
  | "edge_peek"
  | "roll"
  | "lie_down"
  | "reminder";

type EdgePeekEdge = "left" | "right";

type PetTestActionMenuItem = {
  actionId: PetTestActionId;
  label: string;
  edge?: EdgePeekEdge;
};

type CodexTestStatusMenuItem = {
  codexStatus: CodexStatus;
  label: string;
};

type PetWindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

// 应用运行状态；当前版本不读取旧数据库。 / Runtime state; this build does not read the legacy database.
let petWindow: BrowserWindow | null = null;
let windowsPetPressWatch: ReturnType<typeof createWindowsPetPressWatch> | null = null;
let lastMacPetPress: number | null = null;
let petMenuWindow: BrowserWindow | null = null;
let panelWindow: BrowserWindow | null = null;
let shareWindow: BrowserWindow | null = null;
type MenuSource = "pet" | "tray";
let petMenuSource: MenuSource = "pet";
let shareContent:
  | { kind: "stats"; dataUrl: string; localDate: string }
  | { kind: "annual"; details: AnnualShareDetails; anchor?: PetWindowBounds; query?: AbortController; ready?: Promise<void> }
  | null = null;
let tray: Tray | null = null;
let store: AppStore | null = null;
let codexMonitor: CodexMonitor | null = null;
let monitorSnapshot: CodexMonitorSnapshot = { ...defaultMonitorSnapshot };
let reconnectCodex: (() => Promise<void>) | null = null;
const useAccountUsage = process.platform === "darwin" || process.platform === "win32";
let panelQuery: AbortController | null = null;
let panelAccountTotal: number | null = null;
let panelUsageRevision = 0;
let alwaysOnTop = true;
let clickThrough = false;
let petVisible = true;
let edgeDockRestoreBounds: PetWindowBounds | null = null;
let edgeDockInfo: { edge: EdgePeekEdge; visibleWindowCssPx: number } | null = null;

const petSize = { width: 180, height: 180 };
const panelSize = { width: 360, height: 194 };
const shareSize = { width: 780, height: 560 };
const annualShareSize = { width: 420, height: 600 };
const openPanelAtStartup = process.argv.includes("--open-panel");
const capturePanelAtStartup = process.argv.includes("--capture-panel");
const cycleAllActionsAtStartup = process.argv.includes("--cycle-all-actions");
const showDeveloperTests = process.argv.includes("--developer-tests");
const safeMargin = 24;
const edgeIntentThresholdPx = 18;
const petTestActions: PetTestActionMenuItem[] = [
  { actionId: "idle", label: "平静" },
  { actionId: "blink", label: "眨眼" },
  { actionId: "pick_up", label: "拎起" },
  { actionId: "walk", label: "溜达" },
  { actionId: "typing", label: "敲键盘" },
  { actionId: "white_flag", label: "举白旗" },
  { actionId: "edge_peek", label: "探边（左）", edge: "left" },
  { actionId: "edge_peek", label: "探边（右）", edge: "right" },
  { actionId: "roll", label: "打滚" },
  { actionId: "lie_down", label: "趴下" },
  { actionId: "reminder", label: "关注提示" }
];
const petTestActionIds = new Set<PetTestActionId>(
  petTestActions.map((action) => action.actionId)
);
const codexTestStatuses: CodexTestStatusMenuItem[] = [
  { codexStatus: "idle", label: "空闲 → 平静与眨眼" },
  { codexStatus: "thinking", label: "思考 → 打滚" },
  { codexStatus: "working", label: "工作 → 敲键盘" },
  { codexStatus: "waiting", label: "等待处理 → 溜达" },
  { codexStatus: "completed", label: "完成 → 趴下" },
  { codexStatus: "failed", label: "失败 → 举白旗" }
];
const interactionTypes = new Set<InteractionType>([
  "double_click",
  "pick_up",
  "drag_drop"
]);

const rendererPath = (...segments: string[]) =>
  path.join(__dirname, "../../renderer", ...segments);

const preloadPath = path.join(__dirname, "../preload/preload.js");

function requireStore(): AppStore {
  if (!store) {
    throw new Error("Local store is not ready");
  }
  return store;
}

function getStatsSnapshot(): StatsPanelSnapshot {
  const localStore = requireStore();
  const local = localStore.getSnapshot(monitorSnapshot, getAvatarDataUrl(localStore));
  if (!useAccountUsage) return local;
  return {
    ...local, tokenSource: "account", totalTokens: panelAccountTotal,
    accountUsageLoading: panelQuery !== null
  };
}

// Only hold the displayed number while the panel is open. A new explicit
// request supersedes pending reads, including a previous login's slow reply.
function clearPanelUsage() {
  panelUsageRevision++;
  // An annual preview owns its request even when the panel stops following it.
  if (shareContent?.kind !== "annual" || shareContent.query !== panelQuery) panelQuery?.abort();
  panelQuery = null;
  panelAccountTotal = null;
}

async function queryAccountUsage(query: AbortController, updatePanel: boolean) {
  if (updatePanel) {
    clearPanelUsage();
    panelQuery = query;
    broadcastStats();
  }
  const usage = await readAccountUsage(query.signal);
  if (query === panelQuery && store) {
    panelQuery = null;
    panelAccountTotal = usage?.lifetimeTokens ?? null;
    broadcastStats();
  }
  return usage;
}

async function refreshPanelUsage() {
  if (useAccountUsage) await queryAccountUsage(new AbortController(), true);
}

function broadcastStats(): StatsPanelSnapshot {
  const snapshot = getStatsSnapshot();
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send("stats:snapshot-changed", snapshot);
  }
  return snapshot;
}

function broadcastCodexState(): void {
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("codex:status-changed", monitorSnapshot);
  }
}

function requestPetGreeting(): void {
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("pet:greeting-requested");
  }
}

function getStartupTestAction() {
  const actionArgument = process.argv.find((argument) => argument.startsWith("--test-action="));
  const edgeArgument = process.argv.find((argument) => argument.startsWith("--test-edge="));
  const actionId = actionArgument?.slice("--test-action=".length) as PetTestActionId | undefined;
  const edgeValue = edgeArgument?.slice("--test-edge=".length);

  if (!actionId || !petTestActionIds.has(actionId)) {
    return null;
  }

  return {
    actionId,
    edge: edgeValue === "left" || edgeValue === "right" ? edgeValue : undefined
  };
}

function getState(): WindowState {
  return {
    alwaysOnTop,
    clickThrough,
    petVisible
  };
}

function broadcastState() {
  const state = getState();

  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("app:state-changed", state);
  }

  if (process.platform !== "win32") tray?.setContextMenu(buildTrayMenu());
  Menu.setApplicationMenu(buildApplicationMenu());
}

function createTrayImage() {
  if (process.platform === "win32") {
    return nativeImage.createFromPath(rendererPath("assets/icons/ola-tray.png"));
  }
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <circle cx="10" cy="9" r="5" fill="#111827"/>
      <circle cx="22" cy="9" r="5" fill="#111827"/>
      <circle cx="16" cy="17" r="12" fill="#f8fafc" stroke="#111827" stroke-width="2"/>
      <ellipse cx="11" cy="16" rx="4" ry="5" fill="#111827"/>
      <ellipse cx="21" cy="16" rx="4" ry="5" fill="#111827"/>
      <circle cx="11" cy="16" r="1.2" fill="#f8fafc"/>
      <circle cx="21" cy="16" r="1.2" fill="#f8fafc"/>
      <ellipse cx="16" cy="21" rx="3" ry="2" fill="#111827"/>
    </svg>
  `;

  const image = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`
  );

  if (process.platform === "darwin") {
    image.setTemplateImage(true);
  }

  return image.resize({ width: 18, height: 18 });
}

// 计算窗口位置并实现探边停靠。 / Calculate window geometry and implement edge docking.
function getInitialPetBounds(): PetWindowBounds {
  const { workArea } = screen.getPrimaryDisplay();
  return initialPetBounds(workArea, petSize, safeMargin);
}

function getDisplayJoins(display: ReturnType<typeof screen.getPrimaryDisplay>, center: { x: number; y: number }) {
  const others = screen.getAllDisplays().filter(({ id }) => id !== display.id);
  return joinedDisplayEdges(display.bounds, others.map(({ bounds }) => bounds), center);
}

function clampPetBounds(x: number, y: number, dragFrom?: PetWindowBounds) {
  const center = {
    x: Math.round(x + petSize.width / 2),
    y: Math.round(y + petSize.height / 2)
  };
  const display = screen.getDisplayNearestPoint(center);
  const previousDisplay = process.platform === "win32" && dragFrom && screen.getDisplayMatching(dragFrom);
  // On a DPI change, land fully on the destination so Windows cannot reinterpret a spanning window.
  const changesScale = previousDisplay && previousDisplay.scaleFactor !== display.scaleFactor;
  const workArea = dragFrom && !changesScale
    ? dragWorkArea(display.workArea, display.bounds, getDisplayJoins(display, center), petSize)
    : display.workArea;
  return clampPetPosition(x, y, workArea, petSize);
}

function normalizeEdge(edge: unknown): EdgePeekEdge {
  return edge === "right" ? "right" : "left";
}

function dockPetToEdge(input: { edge?: EdgePeekEdge; visibleWindowCssPx?: number } | undefined) {
  const edge = normalizeEdge(input?.edge);
  const visibleWindowCssPx = clampVisibleWindowWidth(input?.visibleWindowCssPx, petSize.width);

  if (!petWindow || petWindow.isDestroyed()) {
    return {
      docked: false,
      edge,
      visibleWindowCssPx
    };
  }

  const current = petWindow.getBounds();
  const center = {
    x: current.x + current.width / 2,
    y: current.y + current.height / 2
  };
  const { workArea } = screen.getDisplayNearestPoint(center);

  if (!edgeDockRestoreBounds) {
    // 探头与藏回会反复重停靠，但恢复点必须始终是首次磁吸前的位置。
    // Peek/hide redocking must retain the position from before the first magnetic snap.
    edgeDockRestoreBounds = current;
  }

  petWindow.setBounds(dockedPetBounds(current, workArea, edge, visibleWindowCssPx, petSize));
  edgeDockInfo = { edge, visibleWindowCssPx };

  return {
    docked: true,
    edge,
    visibleWindowCssPx
  };
}

function getPetEdgeIntent() {
  if (!petWindow || petWindow.isDestroyed() || clickThrough) {
    return {
      eligible: false,
      edge: null
    };
  }

  const bounds = petWindow.getBounds();
  const center = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2
  };
  const display = screen.getDisplayNearestPoint(center);
  const intent = petEdgeIntent(bounds, display.workArea, edgeIntentThresholdPx);
  if (intent.edge && getDisplayJoins(display, center)[intent.edge]) {
    return { eligible: false, edge: null };
  }
  return intent;
}

function restorePetFromEdge() {
  edgeDockInfo = null;
  if (!petWindow || petWindow.isDestroyed() || !edgeDockRestoreBounds) {
    edgeDockRestoreBounds = null;
    return getState();
  }

  const restoreBounds = edgeDockRestoreBounds;
  edgeDockRestoreBounds = null;
  const clamped = clampPetBounds(restoreBounds.x, restoreBounds.y);

  petWindow.setBounds({
    ...restoreBounds,
    ...clamped,
    width: petSize.width,
    height: petSize.height
  });

  return getState();
}

function releasePetEdgeDock() {
  edgeDockRestoreBounds = null;
  edgeDockInfo = null;
  return getState();
}

// 创建唯一的透明桌宠窗口。 / Create the single transparent desktop-pet window.
function createPetWindow() {
  petWindow = new BrowserWindow({
    ...getInitialPetBounds(),
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    // Receive the initial drag or double-click even when another Mac app is active.
    acceptFirstMouse: process.platform === "darwin",
    // The Windows pet remains draggable without taking the foreground from the user's app.
    focusable: process.platform !== "win32",
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop,
    show: false,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });

  petWindow.setAlwaysOnTop(alwaysOnTop, "floating");
  if (process.platform === "win32") {
    windowsPetPressWatch = createWindowsPetPressWatch(petWindow, () => ({
      panel: panelWindow, menu: petMenuWindow, share: shareWindow
    }));
  }
  applyPetClickThrough();
  petWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const startupTestAction = getStartupTestAction();
  let query: Record<string, string> | undefined;
  if (cycleAllActionsAtStartup) {
    query = { testCycle: "all" };
  } else if (startupTestAction) {
    query = {
      testAction: startupTestAction.actionId,
      ...(startupTestAction.edge ? { testEdge: startupTestAction.edge } : {})
    };
  }

  void petWindow.loadFile(rendererPath("pet.html"), query ? { query } : undefined);

  petWindow.once("ready-to-show", () => {
    petWindow?.showInactive();
    petVisible = true;
    broadcastState();
    broadcastCodexState();
  });

  petWindow.on("closed", () => {
    releasePetEdgeDock();
    lastMacPetPress = null;
    petWindow = null;
    windowsPetPressWatch = null;
  });
}

function getPanelBounds() {
  const petBounds = petWindow?.getBounds();
  const point = petBounds
    ? {
        x: petBounds.x + petBounds.width / 2,
        y: petBounds.y + petBounds.height / 2
      }
    : screen.getCursorScreenPoint();
  const { workArea } = screen.getDisplayNearestPoint(point);
  return panelBounds(workArea, panelSize, safeMargin, petBounds);
}

function createPanelWindow() {
  const panelBounds = getPanelBounds();
  panelWindow = new BrowserWindow({
    ...panelBounds,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });

  panelWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  panelWindow.webContents.once("did-finish-load", () => {
    panelWindow?.webContents.setZoomFactor(1);
  });
  void panelWindow.loadFile(rendererPath("panel.html"));
  if (useAccountUsage) {
    panelWindow.on("show", () => { void refreshPanelUsage(); });
    panelWindow.on("hide", () => {
      clearPanelUsage();
      if (store) broadcastStats();
    });
  }
  panelWindow.once("ready-to-show", () => {
    panelWindow?.show();
    panelWindow?.focus();
    broadcastStats();
    if (capturePanelAtStartup) {
      setTimeout(async () => {
        if (!panelWindow || panelWindow.isDestroyed()) {
          return;
        }
        const image = await panelWindow.webContents.capturePage();
        fs.writeFileSync(path.join(app.getPath("temp"), "ola-pet-panel-capture.png"), image.toPNG());
      }, 2_500);
    }
  });
  panelWindow.on("closed", () => {
    clearPanelUsage();
    closeShareWindow();
    panelWindow = null;
  });
}

function getShareBounds() {
  const source = shareContent?.kind === "annual"
    ? shareContent.anchor
    : panelWindow?.isVisible() ? panelWindow.getBounds() : undefined;
  const anchorBounds = source ?? petWindow?.getBounds() ?? screen.getPrimaryDisplay().bounds;
  const { workArea } = screen.getDisplayMatching(anchorBounds);
  return shareBounds(workArea, shareContent?.kind === "annual" ? annualShareSize : shareSize);
}

function closeShareWindow(): boolean {
  if (shareContent?.kind === "annual") shareContent.query?.abort();
  if (shareWindow && !shareWindow.isDestroyed()) {
    shareWindow.close();
  }
  shareWindow = null;
  shareContent = null;
  return true;
}

function trayAnchor(): PetWindowBounds {
  const bounds = tray?.getBounds();
  return bounds && bounds.width > 0 && bounds.height > 0
    ? bounds : { ...screen.getCursorScreenPoint(), width: 1, height: 1 };
}

function openAnnualShare(source: MenuSource = "pet") {
  const { totalTokens, profile, updatedAt, tokenSource } = getStatsSnapshot();
  const throughDate = localDateKey(new Date(updatedAt));
  const usage = requireStore().getAnnualUsage(throughDate);
  const details: AnnualShareDetails = {
    year: throughDate.slice(0, 4), throughDate, tokenSource,
    nickname: profile.ownerName, completedTasks: usage.completedTasks,
    usageThroughDate: useAccountUsage ? null : throughDate,
    annualTokens: useAccountUsage || (totalTokens === null && usage.annualTokens === 0) ? null : usage.annualTokens,
    totalTokens: useAccountUsage ? null : totalTokens
  };
  // Open the preview immediately. Its date, account response and exported
  // image belong to this window even if the panel is hidden or refreshed.
  const query = useAccountUsage ? new AbortController() : undefined;
  const ready = query && queryAccountUsage(query, Boolean(panelWindow?.isVisible())).then(account => {
    if (query.signal.aborted) return;
    Object.assign(details, annualAccountUsage(account, throughDate));
    details.totalTokens = account?.lifetimeTokens ?? null;
  });
  openShareWindow({
    kind: "annual",
    anchor: source === "tray" ? trayAnchor() : petWindow?.getBounds(),
    details, query, ready
  });
}

function openShareWindow(content: NonNullable<typeof shareContent>): boolean {
  closeShareWindow();
  shareContent = content;

  const bounds = getShareBounds();
  const nextShareWindow = new BrowserWindow({
    ...bounds,
    parent:
      content.kind === "stats" && panelWindow && !panelWindow.isDestroyed()
        ? panelWindow
        : undefined,
    title: content.kind === "annual" ? `${productNameZh}年度总结` : `${productNameZh}分享图`,
    frame: false,
    transparent: false,
    backgroundColor: "#eef2ef",
    resizable: true,
    minWidth: Math.min(content.kind === "annual" ? 320 : 560, bounds.width),
    minHeight: Math.min(400, bounds.height),
    maxWidth: 1200,
    maxHeight: 800,
    movable: true,
    hasShadow: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  });
  shareWindow = nextShareWindow;

  nextShareWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  nextShareWindow.webContents.once("did-finish-load", () => {
    if (!nextShareWindow.isDestroyed()) {
      nextShareWindow.webContents.setZoomFactor(1);
    }
  });
  void nextShareWindow.loadFile(rendererPath("share.html"));
  nextShareWindow.once("ready-to-show", () => {
    if (!nextShareWindow.isDestroyed()) {
      // Chromium may round the initial bounds using the primary monitor's
      // scale before the frameless window reaches a different-DPI display.
      if (process.platform === "win32") nextShareWindow.setBounds(getShareBounds());
      nextShareWindow.show();
      nextShareWindow.focus();
    }
  });
  nextShareWindow.on("closed", () => {
    if (content.kind === "annual") content.query?.abort();
    if (shareWindow === nextShareWindow) {
      shareWindow = null;
      shareContent = null;
    }
  });
  return true;
}

function togglePanel(): boolean {
  if (!panelWindow || panelWindow.isDestroyed()) {
    createPanelWindow();
    return true;
  }

  if (panelWindow.isVisible()) {
    closeShareWindow();
    panelWindow.hide();
    requestPetGreeting();
    return false;
  }

  const panelBounds = getPanelBounds();
  panelWindow.setBounds(panelBounds);
  panelWindow.show();
  panelWindow.focus();
  broadcastStats();
  return true;
}

function closePanel(): boolean {
  const wasVisible = Boolean(panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible());
  closeShareWindow();
  panelWindow?.hide();
  if (wasVisible) {
    requestPetGreeting();
  }
  return false;
}

function setAlwaysOnTop(value: boolean) {
  alwaysOnTop = value;
  petWindow?.setAlwaysOnTop(alwaysOnTop, "floating");
  broadcastState();
}

function applyPetClickThrough() {
  if (windowsPetPressWatch) windowsPetPressWatch.setClickThrough(clickThrough);
  else petWindow?.setIgnoreMouseEvents(clickThrough, { forward: true });
}

function interruptMacPetPress() {
  if (lastMacPetPress === null) return;
  // A delayed interruption must not cancel the next gesture after wake.
  petWindow?.webContents.send("pet:physical-press-ended", lastMacPetPress);
  lastMacPetPress = null;
}

function setClickThrough(value: boolean) {
  if (value) interruptMacPetPress();
  clickThrough = value;
  applyPetClickThrough();
  broadcastState();
}

function setPetVisible(value: boolean) {
  if (value && !petWindow) {
    createPetWindow();
  }

  petVisible = value;

  if (value) {
    petWindow?.showInactive();
    // AppKit moves a partially offscreen window inside the work area when shown.
    if (process.platform === "darwin" && edgeDockInfo) dockPetToEdge(edgeDockInfo);
  } else {
    // The renderer retains its edge pose while hidden. Keep the dock and its restore point.
    interruptMacPetPress();
    petWindow?.hide();
  }

  broadcastState();
}

// Developer previews remain available only when explicitly requested at launch.
function triggerPetTestAction(action: PetTestActionMenuItem) {
  if (!petWindow || petWindow.isDestroyed()) {
    createPetWindow();
  }

  if (!petVisible) {
    setPetVisible(true);
  }

  const sendAction = () => {
    petWindow?.webContents.send("pet:test-action", {
      actionId: action.actionId,
      label: action.label,
      edge: action.edge,
      source: "context-menu",
      createdAt: new Date().toISOString()
    });
  };

  if (petWindow?.webContents.isLoadingMainFrame()) {
    petWindow.webContents.once("did-finish-load", sendAction);
  } else {
    sendAction();
  }
}

function buildPetTestActionMenu() {
  return petTestActions.map((action) => ({
    label: action.label,
    click: () => triggerPetTestAction(action)
  }));
}

function triggerCodexTestStatus(status: CodexTestStatusMenuItem) {
  if (!petWindow || petWindow.isDestroyed()) {
    createPetWindow();
  }

  if (!petVisible) {
    setPetVisible(true);
  }

  const sendStatus = () => {
    petWindow?.webContents.send("pet:test-codex-status", {
      codexStatus: status.codexStatus,
      label: status.label,
      source: "context-menu",
      createdAt: new Date().toISOString()
    });
  };

  if (petWindow?.webContents.isLoadingMainFrame()) {
    petWindow.webContents.once("did-finish-load", sendStatus);
  } else {
    sendStatus();
  }
}

function buildCodexTestStatusMenu() {
  return codexTestStatuses.map((status) => ({
    label: status.label,
    click: () => triggerCodexTestStatus(status)
  }));
}

function buildDeveloperTestMenuItems(): MenuItemConstructorOptions[] {
  if (!showDeveloperTests) {
    return [];
  }

  return [
    { label: "测试动作", submenu: buildPetTestActionMenu() },
    { label: "测试 Codex 状态", submenu: buildCodexTestStatusMenu() },
    { type: "separator" }
  ];
}

function buildPetMenu() {
  return Menu.buildFromTemplate([
    ...buildDeveloperTestMenuItems(),
    { label: "年度总结", click: () => openAnnualShare("pet") },
    {
      label: "窗口置顶",
      type: "checkbox",
      checked: alwaysOnTop,
      click: (item) => setAlwaysOnTop(item.checked)
    },
    {
      label: "点击穿透",
      type: "checkbox",
      checked: clickThrough,
      click: (item) => setClickThrough(item.checked)
    },
    { type: "separator" },
    { label: "隐藏熊猫", click: () => setPetVisible(false) },
    { label: "退出", click: () => app.quit() }
  ]);
}

function openPetMenu(source: MenuSource = "pet") {
  if (source === "pet" && (!petWindow || petWindow.isDestroyed())) return;
  const openNativeMenu = () => {
    if (source === "tray") tray?.popUpContextMenu(buildTrayMenu());
    else if (petWindow && !petWindow.isDestroyed()) buildPetMenu().popup({ window: petWindow });
  };
  if (showDeveloperTests) {
    openNativeMenu();
    return;
  }

  petMenuWindow?.close();
  const cursor = screen.getCursorScreenPoint();
  const anchor = source === "tray" ? trayAnchor() : petWindow!.getBounds();
  const { workArea } = screen.getDisplayMatching(anchor);
  const menu = new BrowserWindow({
    ...petMenuBounds(workArea, anchor, cursor, { width: 156, height: 174 }),
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: "#f7f7f5",
    show: false,
    webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: true }
  });
  petMenuSource = source;
  petMenuWindow = menu;
  if (process.platform === "darwin") {
    menu.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  menu.on("blur", () => menu.close());
  menu.on("closed", () => {
    if (petMenuWindow === menu) petMenuWindow = null;
  });
  menu.once("ready-to-show", () => {
    if (petMenuWindow === menu && !menu.isDestroyed()) menu.show();
  });
  void menu.loadFile(rendererPath("pet-menu.html")).catch(() => {
    if (petMenuWindow !== menu) return;
    menu.close();
    openNativeMenu();
  });
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: petVisible ? "隐藏熊猫" : "显示熊猫",
      click: () => setPetVisible(!petVisible)
    },
    ...buildDeveloperTestMenuItems(),
    { label: "年度总结", click: () => openAnnualShare("tray") },
    {
      label: "窗口置顶",
      type: "checkbox",
      checked: alwaysOnTop,
      click: (item) => setAlwaysOnTop(item.checked)
    },
    {
      label: "点击穿透",
      type: "checkbox",
      checked: clickThrough,
      click: (item) => setClickThrough(item.checked)
    },
    { type: "separator" },
    { label: "退出", click: () => app.quit() }
  ]);
}

function buildApplicationMenu() {
  return Menu.buildFromTemplate([
    {
      label: productName,
      submenu: [
        {
          label: petVisible ? "隐藏熊猫" : "显示熊猫",
          click: () => setPetVisible(!petVisible)
        },
        ...buildDeveloperTestMenuItems(),
        {
          label: "窗口置顶",
          type: "checkbox",
          checked: alwaysOnTop,
          click: (item) => setAlwaysOnTop(item.checked)
        },
        {
          label: "点击穿透",
          type: "checkbox",
          checked: clickThrough,
          click: (item) => setClickThrough(item.checked)
        },
        { type: "separator" },
        { label: "退出", accelerator: "CommandOrControl+Q", click: () => app.quit() }
      ]
    },
    { role: "editMenu", label: "编辑" },
    { role: "viewMenu", label: "视图" },
    { role: "windowMenu", label: "窗口" }
  ]);
}

function createTray() {
  tray = new Tray(process.platform === "darwin" ? nativeImage.createEmpty() : createTrayImage());
  tray.setToolTip(productNameZh);

  if (process.platform === "darwin") {
    tray.setTitle(productNameZh);
  }

  if (process.platform === "win32") {
    // Let Explorer dismiss the hidden-icons flyout before focusing our menu.
    tray.on("right-click", () => setTimeout(() => openPetMenu("tray"), 120));
  } else {
    tray.setContextMenu(buildTrayMenu());
  }
  if (process.platform !== "darwin") tray.on("click", () => setPetVisible(true));
}

// Renderer 只能通过这些白名单 IPC 操作桌面窗口。 / The renderer may control the window only through these allowlisted IPC handlers.
function installIpcHandlers() {
  if (process.platform === "win32" || process.platform === "darwin") {
    ipcMain.on("window:watch-pet-press", (event, press: unknown) => {
      if (!petWindow || event.sender !== petWindow.webContents ||
          clickThrough || typeof press !== "number" || !Number.isSafeInteger(press)) return;
      if (process.platform === "darwin") lastMacPetPress = press;
      windowsPetPressWatch?.watchPress(press);
    });
  }
  ipcMain.handle("window:show-pet-menu", (event) => {
    if (event.sender === petWindow?.webContents) openPetMenu();
  });
  ipcMain.handle("window:pet-menu-action", (event, action: string) => {
    if (event.sender !== petMenuWindow?.webContents) return;
    petMenuWindow?.close();
    switch (action) {
      case "annual-share": openAnnualShare(petMenuSource); break;
      case "always-on-top": setAlwaysOnTop(!alwaysOnTop); break;
      case "click-through": setClickThrough(!clickThrough); break;
      case "toggle-visible": setPetVisible(!petVisible); break;
      case "quit": app.quit(); break;
    }
  });
  ipcMain.handle("window:move-pet-by", (_event, delta: { x: number; y: number; dragging?: boolean; avoidCursor?: boolean }) => {
    if (!petWindow || clickThrough) {
      return {
        ...getState(),
        edgeIntent: getPetEdgeIntent()
      };
    }

    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
      return {
        ...getState(),
        edgeIntent: getPetEdgeIntent()
      };
    }

    const bounds = petWindow.getBounds();
    const dragFrom = delta.dragging === true ? bounds : undefined;
    const next = clampPetBounds(bounds.x + delta.x, bounds.y + delta.y, dragFrom);
    const proposed = { ...bounds, ...next, ...(dragFrom ? petSize : {}) };
    // Never let an autonomous walk put the topmost window under a stationary cursor.
    if (process.platform === "win32" && delta.avoidCursor === true && !dragFrom) {
      const { x, y } = screen.getCursorScreenPoint();
      if (x >= proposed.x && x < proposed.x + proposed.width &&
          y >= proposed.y && y < proposed.y + proposed.height) {
        return { ...getState(), edgeIntent: getPetEdgeIntent() };
      }
    }
    if (dragFrom || next.x !== bounds.x || next.y !== bounds.y) petWindow.setBounds(proposed);
    return {
      ...getState(),
      edgeIntent: getPetEdgeIntent()
    };
  });
  ipcMain.handle(
    "window:dock-pet-to-edge",
    (_event, input: { edge?: EdgePeekEdge; visibleWindowCssPx?: number } | undefined) =>
      dockPetToEdge(input)
  );
  ipcMain.handle("window:get-pet-edge-intent", getPetEdgeIntent);
  ipcMain.handle("window:restore-pet-from-edge", restorePetFromEdge);
  ipcMain.handle("window:release-pet-edge-dock", releasePetEdgeDock);
  ipcMain.handle("window:set-click-through", (_event, value: boolean) => {
    setClickThrough(Boolean(value));
    return getState();
  });
  ipcMain.handle("window:set-always-on-top", (_event, value: boolean) => {
    setAlwaysOnTop(Boolean(value));
    return getState();
  });
  ipcMain.handle("window:get-state", () => getState());
  ipcMain.handle("panel:toggle", togglePanel);
  ipcMain.handle("panel:close", closePanel);
  ipcMain.handle("greeting:consume-first-launch", () =>
    requireStore().claimFirstLaunchGreeting()
  );
  ipcMain.handle("stats:get-snapshot", getStatsSnapshot);
  ipcMain.handle("stats:get-share-snapshot", async event => {
    if (event.sender !== panelWindow?.webContents || !panelWindow.isVisible()) return null;
    const refresh = refreshPanelUsage();
    const shareRevision = panelUsageRevision;
    await refresh;
    if (!store || !panelWindow?.isVisible() || shareRevision !== panelUsageRevision) return null;
    return { ...getStatsSnapshot(), shareRevision };
  });
  ipcMain.handle(
    "stats:record-interaction",
    (
      _event,
      input:
        | {
            interactionId?: unknown;
            interactionType?: unknown;
          }
        | undefined
    ) => {
      const interactionId =
        typeof input?.interactionId === "string" ? input.interactionId : "";
      const interactionType = input?.interactionType as InteractionType;

      if (
        !interactionId ||
        interactionId.length > 128 ||
        !interactionTypes.has(interactionType)
      ) {
        throw new Error("Invalid interaction");
      }

      requireStore().recordInteraction(interactionId, interactionType);
      return broadcastStats();
    }
  );
  ipcMain.handle(
    "profile:update-names",
    (
      _event,
      input:
        | {
            petName?: unknown;
            ownerName?: unknown;
          }
        | undefined
    ) => {
      const petName = normalizeProfileName(input?.petName, "宠物名字");
      const ownerName = normalizeProfileName(input?.ownerName, "主人称呼");
      requireStore().updateNames(petName, ownerName);
      return broadcastStats();
    }
  );
  ipcMain.handle("profile:choose-avatar", async () => {
    const changed = await chooseAvatar(panelWindow ?? petWindow, requireStore());
    return changed ? broadcastStats() : null;
  });
  ipcMain.handle("profile:reset-avatar", () => {
    resetAvatar(requireStore());
    return broadcastStats();
  });
  ipcMain.handle("codex:get-snapshot", () => monitorSnapshot);
  ipcMain.handle("codex:reconnect", async event => {
    const fromPanel = event.sender === panelWindow?.webContents && panelWindow.isVisible();
    await Promise.all([reconnectCodex?.(), fromPanel && refreshPanelUsage()]);
    return broadcastStats();
  });
  ipcMain.handle("share:capture-panel", (event) =>
    capturePanelShareCard(event.sender, panelWindow)
  );
  ipcMain.handle("share:copy-card", (event, dataUrl: unknown) => {
    const annualCard = shareContent?.kind === "annual" && event.sender === shareWindow?.webContents;
    clipboard.writeImage(decodeShareCard(dataUrl, annualCard));
    return true;
  });
  ipcMain.handle("share:save-card", async (event, dataUrl: unknown) => {
    const annual = shareContent?.kind === "annual" && event.sender === shareWindow?.webContents
      ? shareContent.details : null;
    const image = decodeShareCard(dataUrl, annual !== null);
    const date = shareContent?.kind === "stats" ? shareContent.localDate : localDateKey();
    const options = {
      title: "保存 Ola宠 分享图",
      defaultPath: path.join(
        app.getPath("pictures"),
        annual ? `Ola-Pet-Annual-${annual.year}.png` : `Ola-Pet-${date}.png`
      ),
      filters: [{ name: "PNG 图片", extensions: ["png"] }]
    };
    const parentWindow =
      shareWindow && !shareWindow.isDestroyed()
        ? shareWindow
        : panelWindow;
    const result = parentWindow
      ? await dialog.showSaveDialog(parentWindow, options)
      : await dialog.showSaveDialog(options);

    if (result.canceled || !result.filePath) {
      return false;
    }

    fs.writeFileSync(result.filePath, image.toPNG());
    return true;
  });
  ipcMain.handle("share:open-preview", (event, dataUrl: unknown, date: unknown, revision: unknown) => {
    // Rendering a daily PNG is asynchronous. Never replace a newer account or annual preview.
    if (useAccountUsage && (event.sender !== panelWindow?.webContents ||
        !panelWindow.isVisible() || revision !== panelUsageRevision)) return false;
    decodeShareCard(dataUrl);
    const localDate = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date : localDateKey();
    return openShareWindow({ kind: "stats", dataUrl: dataUrl as string, localDate });
  });
  ipcMain.handle("share:get-preview", () => shareContent?.kind === "stats" ? shareContent.dataUrl : "");
  ipcMain.handle("share:get-annual-details", async event => {
    const content = shareContent;
    if (content?.kind !== "annual" || event.sender !== shareWindow?.webContents) return null;
    await content.ready;
    return content === shareContent ? content.details : null;
  });
  ipcMain.handle("share:close-preview", closeShareWindow);
}

// Electron 应用生命周期。 / Electron application lifecycle.
app.whenReady().then(async () => {
  if (!hasInstanceLock) {
    return;
  }
  app.setAppUserModelId(appBundleId);
  if (process.platform === "darwin") {
    app.dock?.setIcon(rendererPath("assets/characters/giant_panda/v1/actions/idle/frame_000.png"));
  }
  const databasePath = path.join(app.getPath("userData"), "ola-pet.sqlite");
  // Explicit maintenance mode uses the same single-instance lock as the pet.
  // No monitor, cleanup job or renderer may write while the log scan runs.
  if (repairingUsage) {
    let status = 0;
    try {
      store = new AppStore(databasePath, "repair");
      const root = process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(os.homedir(), ".codex");
      const result = await store.repairTokenUsage(root, path.join(app.getPath("userData"), "Backups"));
      console.log(JSON.stringify(result));
    } catch (error) {
      console.error("Token 修复未完成，原统计已保留。", error instanceof Error ? error.message : "读取失败");
      status = 1;
    } finally {
      store?.close();
      store = null;
      app.exit(status);
    }
    return;
  }
  store = new AppStore(databasePath);
  codexMonitor = new CodexMonitor({
    runBatch: write => requireStore().runBatch(write),
    onToken: (sessionId, totalTokens, occurredAt) => {
      requireStore().recordTokenSnapshot(sessionId, totalTokens, occurredAt);
    },
    onCompletedTask: (eventKey, sessionId, occurredAt, inferred) => {
      requireStore().recordCompletedTask(eventKey, sessionId, occurredAt, inferred);
    },
    onUpdate: (snapshot) => {
      const shouldNotifyPet = snapshot.codexStatus !== monitorSnapshot.codexStatus ||
        snapshot.connectionStatus !== monitorSnapshot.connectionStatus;
      monitorSnapshot = snapshot;
      if (shouldNotifyPet) broadcastCodexState();
      broadcastStats();
    }
  });
  reconnectCodex = () => codexMonitor?.reconnect() ?? Promise.resolve();
  installIpcHandlers();
  createPetWindow();
  createTray();
  Menu.setApplicationMenu(buildApplicationMenu());
  codexMonitor.start();
  // Bound each cleanup pass so a large legacy database cannot stall startup.
  const maintainStore = () => {
    if (!store) return;
    let next = 60 * 60 * 1000;
    try {
      if (store.pruneExpired() >= 128) next = 2_000;
    } catch {
      next = 60_000;
    }
    setTimeout(maintainStore, next).unref();
  };
  setTimeout(maintainStore, 10_000).unref();
  const recoverWindowPositions = () => {
    if (petWindow && !petWindow.isDestroyed()) {
      const bounds = petWindow.getBounds();
      if (edgeDockInfo) {
        dockPetToEdge(edgeDockInfo);
      } else {
        const size = process.platform === "win32" ? petSize : bounds;
        petWindow.setBounds({ ...size, ...clampPetBounds(bounds.x, bounds.y) });
      }
    }
    if (panelWindow && !panelWindow.isDestroyed()) {
      panelWindow.setBounds(getPanelBounds());
    }
    if (shareWindow && !shareWindow.isDestroyed()) {
      shareWindow.setBounds(getShareBounds());
    }
  };
  screen.on("display-removed", () => {
    interruptMacPetPress();
    petMenuWindow?.close();
    recoverWindowPositions();
  });
  screen.on("display-added", recoverWindowPositions);
  screen.on("display-metrics-changed", recoverWindowPositions);
  if (process.platform === "win32" || process.platform === "darwin") {
    const interrupt = (reason: "lock-screen" | "suspend") => {
      interruptMacPetPress();
      windowsPetPressWatch?.recoverAfterInputChange(reason);
      petMenuWindow?.close();
    };
    powerMonitor.on("lock-screen", () => interrupt("lock-screen"));
    powerMonitor.on("suspend", () => interrupt("suspend"));
    powerMonitor.on("unlock-screen", () => {
      interruptMacPetPress();
      windowsPetPressWatch?.recoverAfterInputChange("unlock-screen");
    });
  }
  powerMonitor.on("resume", () => {
    interruptMacPetPress();
    windowsPetPressWatch?.recoverAfterInputChange("resume");
    recoverWindowPositions();
    void reconnectCodex?.();
    if (panelWindow?.isVisible()) void refreshPanelUsage();
  });
  if (openPanelAtStartup || capturePanelAtStartup) {
    setTimeout(togglePanel, 500);
  }

  app.on("activate", () => {
    if (!petWindow) {
      createPetWindow();
    } else {
      setPetVisible(true);
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  clearPanelUsage();
  if (shareContent?.kind === "annual") shareContent.query?.abort();
  codexMonitor?.stop();
  codexMonitor = null;
  reconnectCodex = null;
  store?.close();
  store = null;
});
