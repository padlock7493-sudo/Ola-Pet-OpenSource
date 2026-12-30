import { app, powerMonitor, type BrowserWindow } from "electron";
import { appendFile, stat } from "node:fs/promises";
import path from "node:path";

type CompanionWindows = Record<"panel" | "menu" | "share", BrowserWindow | null>;
type InputChange = "suspend" | "resume" | "lock-screen" | "unlock-screen" | "idle-return" | "device";

function nativeHandle(win: BrowserWindow) {
  const handle = win.getNativeWindowHandle();
  return handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
}

// Only record recovery events. Keep a bounded local log with no coordinates,
// typed input, window titles, application names or device identifiers.
function recoveryLog() {
  const file = path.join(app.getPath("userData"), "input-recovery.log");
  let pending = Promise.resolve();
  return (entry: object) => {
    const line = JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n";
    pending = pending.then(async () => {
      const size = await stat(file).then(info => info.size, () => 0);
      await appendFile(file, line, { flag: size > 64 * 1024 ? "w" : "a" });
    }).catch(() => { /* Diagnostics must never block recovery. */ });
  };
}

// Keep all native input operations on the Electron UI thread.
export function createWindowsPetPressWatch(win: BrowserWindow, companions: () => CompanionWindows) {
  const koffi: typeof import("koffi", { with: { "resolution-mode": "import" } }) = require("koffi");
  const user32 = koffi.load("user32.dll");
  const getAsyncKeyState = user32.func("short __stdcall GetAsyncKeyState(int key)");
  const getSystemMetrics = user32.func("int __stdcall GetSystemMetrics(int index)");
  const getCapture = user32.func("void * __stdcall GetCapture()");
  const isChild = user32.func("int __stdcall IsChild(void *parent, void *child)");
  const releaseCapture = user32.func("int __stdcall ReleaseCapture()");
  const getGuiThreadInfo = user32.func("int __stdcall GetGUIThreadInfo(uint32_t thread, void *info)");
  const getCursor = user32.func("int __stdcall GetCursorPos(void *point)");
  const getRect = user32.func("int __stdcall GetWindowRect(void *win, void *rect)");
  const windowFromPoint = user32.func("void * __stdcall WindowFromPoint(int64_t point)");
  const pet = nativeHandle(win);
  const mouseButtons = [0x01, 0x02, 0x04, 0x05, 0x06];
  const isDown = (key: number) => (getAsyncKeyState(key) & 0x8000) !== 0;
  const log = recoveryLog();

  function owner(captured: bigint | null) {
    if (!captured) return "none";
    if (captured === pet || isChild(pet, captured)) return "pet";
    for (const [name, other] of Object.entries(companions())) {
      if (!other || other.isDestroyed()) continue;
      const handle = nativeHandle(other);
      if (captured === handle || isChild(handle, captured)) return name;
    }
    return "other";
  }

  // GetCapture only covers our own thread. Inspect the foreground thread
  // solely for diagnostics, never to change another application's capture.
  function foregroundCapture() {
    const word = win.getNativeWindowHandle().length;
    // GUITHREADINFO: two DWORDs, six HWNDs, then a RECT. hwndCapture is third.
    const info = Buffer.alloc(8 + 6 * word + 16);
    info.writeUInt32LE(info.length);
    if (!getGuiThreadInfo(0, info)) return "unknown";
    return owner(word === 8 ? info.readBigUInt64LE(24) : BigInt(info.readUInt32LE(16)));
  }

  // Use the same native screen coordinates for both readings on mixed-DPI
  // displays. Never forward global mouse messages to the passive window.
  const cursor = Buffer.alloc(8);
  const bounds = Buffer.alloc(16);
  let manualPassThrough = false;
  let passing: boolean | undefined;
  let watchingPress = false;

  function nearPet(padding: number) {
    if (!getCursor(cursor) || !getRect(pet, bounds)) return false;
    const x = cursor.readInt32LE(0), y = cursor.readInt32LE(4);
    return x >= bounds.readInt32LE(0) - padding && x < bounds.readInt32LE(8) + padding &&
      y >= bounds.readInt32LE(4) - padding && y < bounds.readInt32LE(12) + padding;
  }

  function syncMouseMode(ownsCapture: boolean) {
    // Arm before the pointer reaches the sprite and use a wider exit margin
    // to avoid toggling window styles repeatedly along the boundary.
    const holding = !passing && (ownsCapture || watchingPress);
    const ignore = manualPassThrough || (!holding && !nearPet(passing ? 48 : 80));
    if (passing === ignore) return;
    // Do not join a drag that started in another window.
    if (passing && !ignore && mouseButtons.some(isDown)) return;
    win.setIgnoreMouseEvents(ignore);
    passing = ignore;
  }

  // A snapshot at reconnect alone misses a problem that starts seconds later.
  // Record only the first sampled button and the first pet press after return.
  let probeUntil = 0;
  let sampledButton = false;
  let sawPetPress = false;

  function snapshot(reason: string) {
    // Win32 POINT is passed by value as two adjacent signed 32-bit fields.
    const underCursor = getCursor(cursor) ? owner(windowFromPoint(cursor.readBigInt64LE())) : "unknown";
    log({
      reason, capture: owner(getCapture()), foregroundCapture: foregroundCapture(),
      buttonDown: mouseButtons.some(isDown), petPress: watchingPress,
      passing, underCursor, overPetBounds: nearPet(0)
    });
  }

  win.webContents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" && !sawPetPress && Date.now() < probeUntil) {
      sawPetPress = true;
      snapshot("first-pet-press");
    }
  });

  function checkRecoveryWindow(now: number) {
    if (!probeUntil) return;
    if (now >= probeUntil) {
      probeUntil = 0;
      log({ reason: "recovery-window-end", sampledButton, sawPetPress, passing });
    } else if (!sampledButton && mouseButtons.some(isDown)) {
      sampledButton = true;
      snapshot("first-button-sample");
    }
  }

  let lastPress: number | null = null;
  let resetPending: InputChange | null = null;
  let previousCapture: bigint | null | undefined;
  let lastIdleCheck = Date.now();
  let wasIdle = false;

  function recoverAfterInputChange(reason: InputChange) {
    resetPending = reason;
    previousCapture = undefined;
    snapshot(reason);
    if (reason === "suspend" || reason === "lock-screen") {
      probeUntil = 0;
    } else {
      if (!probeUntil) sampledButton = sawPetPress = false;
      probeUntil = Date.now() + 20_000;
    }
  }

  // Coalesce WM_DEVICECHANGE bursts outside the native message handler.
  let deviceChanged = false;
  win.hookWindowMessage(0x0219, (wParam) => {
    if ([0x0007, 0x8000, 0x8004].includes(wParam.readUInt32LE())) deviceChanged = true;
  });

  let lastRecoveryCheck = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const captured: bigint | null = getCapture();
    const target = owner(captured);
    syncMouseMode(target === "pet");
    checkRecoveryWindow(now);
    if (now - lastRecoveryCheck < 80 && now >= lastRecoveryCheck) return;
    lastRecoveryCheck = now;
    if (deviceChanged) {
      deviceChanged = false;
      recoverAfterInputChange("device");
    }
    // A display can turn off without a suspend/resume pair. Also cover
    // gaps where the event loop did not run until the desktop came back.
    if (now - lastIdleCheck >= 1000 || now < lastIdleCheck) {
      const idle = powerMonitor.getSystemIdleTime() >= 60;
      if ((wasIdle && !idle) || now - lastIdleCheck >= 60_000) recoverAfterInputChange("idle-return");
      lastIdleCheck = now;
      wasIdle = idle;
    }

    // Other Ola windows can legitimately capture input during normal use.
    // Only include them when recovering from an interrupted session.
    const recoverable = target === "pet" ||
      (resetPending !== null && target !== "none" && target !== "other");
    if ((!recoverable && !watchingPress && !resetPending) || mouseButtons.some(isDown)) {
      previousCapture = undefined;
      return;
    }
    // Two button-up samples must refer to the same capture owner.
    if (previousCapture !== captured) {
      previousCapture = captured;
      return;
    }

    const reason = resetPending;
    previousCapture = undefined;
    if (recoverable && captured) {
      if (getCapture() !== captured) return;
      const released = Boolean(releaseCapture()) && getCapture() !== captured;
      log({ reason: reason ?? "stale-capture", capture: target, released });
      if (!released) return;
    }
    watchingPress = false;
    resetPending = null;
    if (!win.webContents.isDestroyed()) {
      win.webContents.send("pet:physical-press-ended", lastPress);
    }
  }, 32);
  timer.unref();
  win.once("closed", () => clearInterval(timer));

  return {
    setClickThrough(value: boolean) {
      manualPassThrough = value;
      syncMouseMode(owner(getCapture()) === "pet");
    },
    watchPress(press: number) {
      lastPress = press;
      // SM_SWAPBUTTON determines which physical button produces a primary click.
      const primaryKey = getSystemMetrics(23) ? 0x02 : 0x01;
      watchingPress = isDown(primaryKey) || owner(getCapture()) === "pet";
      previousCapture = undefined;
    },
    recoverAfterInputChange
  };
}
