/**
 * 安全桥接层：向 Renderer 暴露最小化、白名单化的桌面能力。
 * Secure bridge: exposes a minimal allowlist of desktop capabilities to the renderer.
 */
import { contextBridge, ipcRenderer } from "electron";
import type {
  AnnualShareDetails,
  CodexMonitorSnapshot,
  CodexStatus,
  InteractionType,
  StatsPanelSnapshot
} from "../electron-main/domain.js";

type WindowState = {
  alwaysOnTop: boolean;
  clickThrough: boolean;
  petVisible: boolean;
};

type PetEdgeIntent = {
  eligible: boolean;
  edge: "left" | "right" | null;
};

type PetMoveResult = WindowState & {
  edgeIntent: PetEdgeIntent;
};

type PetTestAction = {
  actionId: string;
  label: string;
  edge?: "left" | "right";
  source: "context-menu";
  createdAt: string;
};

type PetTestCodexStatus = {
  codexStatus: CodexStatus;
  label: string;
  source: "context-menu";
  createdAt: string;
};

// Renderer 无法直接访问 Node.js 或 Electron。 / The renderer has no direct access to Node.js or Electron.
contextBridge.exposeInMainWorld("petDesktop", {
  idleEdgeCleanup: process.platform === "win32",
  window: {
    ...(process.platform === "win32" || process.platform === "darwin" ? {
      watchPetPress: (press: number) => ipcRenderer.send("window:watch-pet-press", press)
    } : {}),
    showPetMenu: () => ipcRenderer.invoke("window:show-pet-menu"),
    petMenuAction: (action: string) => ipcRenderer.invoke("window:pet-menu-action", action),
    movePetBy: (delta: { x: number; y: number; dragging?: boolean; avoidCursor?: boolean }): Promise<PetMoveResult> =>
      ipcRenderer.invoke("window:move-pet-by", delta),
    dockPetToEdge: (input: { edge?: "left" | "right"; visibleWindowCssPx?: number }) =>
      ipcRenderer.invoke("window:dock-pet-to-edge", input),
    getPetEdgeIntent: (): Promise<PetEdgeIntent> =>
      ipcRenderer.invoke("window:get-pet-edge-intent"),
    restorePetFromEdge: () => ipcRenderer.invoke("window:restore-pet-from-edge"),
    releasePetEdgeDock: () => ipcRenderer.invoke("window:release-pet-edge-dock"),
    setClickThrough: (value: boolean) =>
      ipcRenderer.invoke("window:set-click-through", value),
    setAlwaysOnTop: (value: boolean) =>
      ipcRenderer.invoke("window:set-always-on-top", value),
    getState: (): Promise<WindowState> => ipcRenderer.invoke("window:get-state")
  },
  panel: {
    toggle: (): Promise<boolean> => ipcRenderer.invoke("panel:toggle"),
    close: (): Promise<boolean> => ipcRenderer.invoke("panel:close")
  },
  greeting: {
    consumeFirstLaunch: (): Promise<boolean> =>
      ipcRenderer.invoke("greeting:consume-first-launch")
  },
  stats: {
    getSnapshot: (): Promise<StatsPanelSnapshot> => ipcRenderer.invoke("stats:get-snapshot"),
    getShareSnapshot: (): Promise<(StatsPanelSnapshot & { shareRevision: number }) | null> =>
      ipcRenderer.invoke("stats:get-share-snapshot"),
    recordInteraction: (input: {
      interactionId: string;
      interactionType: InteractionType;
    }): Promise<StatsPanelSnapshot> => ipcRenderer.invoke("stats:record-interaction", input)
  },
  profile: {
    updateNames: (input: {
      petName: string;
      ownerName: string;
    }): Promise<StatsPanelSnapshot> => ipcRenderer.invoke("profile:update-names", input),
    chooseAvatar: (): Promise<StatsPanelSnapshot | null> =>
      ipcRenderer.invoke("profile:choose-avatar"),
    resetAvatar: (): Promise<StatsPanelSnapshot> =>
      ipcRenderer.invoke("profile:reset-avatar")
  },
  codex: {
    getSnapshot: (): Promise<CodexMonitorSnapshot> =>
      ipcRenderer.invoke("codex:get-snapshot"),
    reconnect: (): Promise<StatsPanelSnapshot> => ipcRenderer.invoke("codex:reconnect")
  },
  share: {
    capturePanel: (): Promise<string> => ipcRenderer.invoke("share:capture-panel"),
    openPreview: (dataUrl: string, localDate?: string, revision?: number): Promise<boolean> =>
      ipcRenderer.invoke("share:open-preview", dataUrl, localDate, revision),
    getPreview: (): Promise<string> => ipcRenderer.invoke("share:get-preview"),
    getAnnualDetails: (): Promise<AnnualShareDetails | null> =>
      ipcRenderer.invoke("share:get-annual-details"),
    closePreview: (): Promise<boolean> =>
      ipcRenderer.invoke("share:close-preview"),
    copyCard: (dataUrl: string): Promise<boolean> =>
      ipcRenderer.invoke("share:copy-card", dataUrl),
    saveCard: (dataUrl: string): Promise<boolean> =>
      ipcRenderer.invoke("share:save-card", dataUrl)
  },
  events: {
    onPhysicalPetPressEnded: (callback: (press: number | null) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, press: number | null) => callback(press);
      ipcRenderer.on("pet:physical-press-ended", listener);
      return () => ipcRenderer.removeListener("pet:physical-press-ended", listener);
    },
    onStateChanged: (callback: (state: WindowState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: WindowState) => callback(state);
      ipcRenderer.on("app:state-changed", listener);
      return () => ipcRenderer.removeListener("app:state-changed", listener);
    },
    onPetTestAction: (callback: (state: PetTestAction) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: PetTestAction) => callback(state);
      ipcRenderer.on("pet:test-action", listener);
      return () => ipcRenderer.removeListener("pet:test-action", listener);
    },
    onPetTestCodexStatus: (callback: (state: PetTestCodexStatus) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        state: PetTestCodexStatus
      ) => callback(state);
      ipcRenderer.on("pet:test-codex-status", listener);
      return () => ipcRenderer.removeListener("pet:test-codex-status", listener);
    },
    onPetGreetingRequested: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on("pet:greeting-requested", listener);
      return () => ipcRenderer.removeListener("pet:greeting-requested", listener);
    },
    onStatsChanged: (callback: (state: StatsPanelSnapshot) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: StatsPanelSnapshot) =>
        callback(state);
      ipcRenderer.on("stats:snapshot-changed", listener);
      return () => ipcRenderer.removeListener("stats:snapshot-changed", listener);
    },
    onCodexStatusChanged: (callback: (state: CodexMonitorSnapshot) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        state: CodexMonitorSnapshot
      ) => callback(state);
      ipcRenderer.on("codex:status-changed", listener);
      return () => ipcRenderer.removeListener("codex:status-changed", listener);
    }
  }
});
