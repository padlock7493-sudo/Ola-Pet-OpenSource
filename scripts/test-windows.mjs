/** Run against the dev app or a packaged EXE; keep test data out of the real profile. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";

if (process.platform !== "win32") throw new Error("Run this smoke test on Windows");
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packaged = process.argv[2] && path.resolve(process.argv[2]);
const executablePath = packaged || require("electron");
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ola-windows-"));
const profile = path.join(temporaryRoot, "profile");
const codexHome = path.join(temporaryRoot, "codex");
fs.mkdirSync(codexHome);
const args = [...(packaged ? [] : [root]), `--user-data-dir=${profile}`, "--open-panel"];
const env = { ...process.env, CODEX_HOME: codexHome, OLA_CODEX_CLI: path.join(temporaryRoot, "missing-codex.exe") };
const errors = [];
let app;

async function launch() {
  const result = await _electron.launch({ executablePath, args, env, timeout: 30_000 });
  try {
    await result.firstWindow();
    assert.equal(path.resolve(await result.evaluate(({ app }) => app.getPath("userData"))), profile,
      "Smoke tests must use an isolated profile");
    return result;
  } catch (error) {
    await result.close();
    throw error;
  }
}

// Use native capture only inside this isolated test instance. No real power
// transition, system mouse movement or clicks are needed for these checks.
async function verifyInputRecovery() {
  const page = app.windows().find(w => w.url().endsWith("/pet.html"));
  assert.ok(page);
  await page.waitForFunction(() => typeof engine !== "undefined" && engine.currentAction);
  await page.mouse.move(90, 90);
  await page.mouse.down();
  try {
    await page.waitForFunction(() => engine.dragging);
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("lock-screen");
      powerMonitor.emit("unlock-screen");
    });
    await page.waitForFunction(() => !engine.dragging && engine.activePointerId === null,
      undefined, { timeout: 3000 });
  } finally {
    await page.mouse.up();
  }

  const results = await app.evaluate(async ({ app, BrowserWindow, powerMonitor, screen }) => {
    const req = process.getBuiltinModule("node:module").createRequire(app.getAppPath() + "/package.json");
    const user32 = req("koffi").load("user32.dll");
    const capture = user32.func("void * __stdcall GetCapture()");
    const getStyle = user32.func("int __stdcall GetWindowLongW(void *win, int index)");
    const post = user32.func("int __stdcall PostMessageW(void *win, uint msg, uintptr_t wp, intptr_t lp)");
    const claim = user32.func("void * __stdcall SetCapture(void *win)");
    const release = user32.func("int __stdcall ReleaseCapture()");
    const handle = win => {
      const value = win.getNativeWindowHandle();
      return value.length === 8 ? value.readBigUInt64LE() : BigInt(value.readUInt32LE());
    };
    const find = name => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("/" + name + ".html"));
    const pet = find("pet");
    const panel = find("panel");
    const other = new BrowserWindow({ show: false });
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function check(win, event) {
      const hwnd = handle(win);
      claim(hwnd);
      if (capture() !== hwnd) throw Error("Test could not establish capture");
      if (event === "idle-return") idleSeconds = 0;
      else if (event) powerMonitor.emit(event);
      await wait(event === "idle-return" ? 1600 : 450);
      const retained = capture() === hwnd;
      if (retained) release();
      return retained;
    }
    const original = Object.getOwnPropertyDescriptor(powerMonitor, "getSystemIdleTime");
    let idleSeconds = 600;
    try {
      Object.defineProperty(powerMonitor, "getSystemIdleTime", { configurable: true, value: () => idleSeconds });
      // No sleep and no SetCapture: a device notification just before idle return.
      // Move only this test pet, away from the actual pointer.
      const originalBounds = pet.getBounds();
      const area = screen.getPrimaryDisplay().workArea;
      const right = screen.getCursorScreenPoint().x < area.x + area.width / 2;
      pet.setPosition(right ? area.x + area.width - 200 : area.x + 20, area.y + 20);
      const passive = () => Boolean(getStyle(handle(pet), -20) & 0x20); // WS_EX_TRANSPARENT
      await wait(1250);
      const passiveWhileIdle = passive();
      if (!post(handle(pet), 0x0219, 7, 0)) throw Error("WM_DEVICECHANGE failed");
      idleSeconds = 0;
      await wait(1400);
      const passiveAfterReturn = passive() && capture() === null;
      pet.setBounds(originalBounds);
      idleSeconds = 600;
      await wait(1250);
      return {
        passiveWhileIdle, passiveAfterReturn,
        petFocusable: pet.isFocusable(),
        panelAfterIdle: await check(panel, "idle-return"),
        petRetained: await check(pet),
        panelAfterUnlock: await check(panel, "unlock-screen"),
        panelAfterResume: await check(panel, "resume"),
        unrelatedAfterUnlock: await check(other, "unlock-screen")
      };
    } finally {
      if (original) Object.defineProperty(powerMonitor, "getSystemIdleTime", original);
      else delete powerMonitor.getSystemIdleTime;
      other.destroy();
    }
  });
  assert.deepEqual(results, {
    passiveWhileIdle: true, passiveAfterReturn: true,
    petFocusable: false, panelAfterIdle: false, petRetained: false, panelAfterUnlock: false,
    panelAfterResume: false, unrelatedAfterUnlock: true
  });
}

async function panelPage() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const panel = app.windows().find(w => w.url().endsWith("panel.html"));
    if (panel) {
      await panel.waitForLoadState("load");
      panel.on("pageerror", e => errors.push(String(e)));
      await panel.locator("#reconnectButton").waitFor({ state: "visible" });
      return panel;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Statistics panel did not open");
}

try {
  const assetRelative = "apps/desktop/renderer/assets/characters/giant_panda/v1";
  const lock = JSON.parse(fs.readFileSync(path.join(root, assetRelative, "asset-lock.json"), "utf8"));
  const appRoots = [root, ...(packaged ? [path.join(path.dirname(packaged), "resources/app")] : [])];
  for (const appRoot of appRoots) {
    for (const [name, expected] of Object.entries(lock.files)) {
      const content = fs.readFileSync(path.join(appRoot, assetRelative, name));
      assert.equal(createHash("sha256").update(content).digest("hex"), expected, `Frozen asset changed: ${name}`);
    }
  }
  if (packaged) {
    const appRoot = appRoots[1];
    for (const excluded of [".git", "scripts", "art_sources", "package-lock.json", "diagnostics"]) {
      assert.equal(fs.existsSync(path.join(appRoot, excluded)), false, `Development files leaked into package: ${excluded}`);
    }
    // Git ignores do not apply to Packager. Check the output independently,
    // including renamed captures placed beside an approved illustration.
    const sourceDirs = ["apps/desktop/renderer", "docs/licenses"];
    const tracked = fs.existsSync(path.join(root, ".git"))
      ? new Set(execFileSync("git", ["ls-files", "-z", "--", ...sourceDirs],
        { cwd: root, encoding: "utf8", windowsHide: true }).split("\0"))
      : null;
    for (const entry of fs.readdirSync(appRoot, { recursive: true, withFileTypes: true })) {
      const relative = path.relative(appRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
      assert.doesNotMatch(entry.name, /^(?:\.codex|\.env(?:\..*)?|profile|Backups|auth\.json|Thumbs\.db|Desktop\.ini)$|\.(?:sqlite(?:-.*)?|log|dmp|jsonl(?:\.zst)?|pfx|p12|pem|key)$/i);
      if (!entry.isFile()) continue;
      if (tracked && sourceDirs.some(dir => relative.startsWith(dir + "/"))) {
        assert.ok(tracked.has(relative), "Untracked renderer or license file in portable build");
      }
    }
    const modules = path.join(appRoot, "node_modules");
    assert.deepEqual(fs.readdirSync(modules).sort(), ["@koromix", "koffi"]);
    assert.deepEqual(fs.readdirSync(path.join(modules, "@koromix")), [`koffi-win32-${process.arch}`]);
  }
  app = await launch();
  const panel = await panelPage();
  await verifyInputRecovery();
  const windows = await app.evaluate(async ({ BrowserWindow, nativeImage, screen, app }) => {
    const pet = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("pet.html"));
    const icon = app.getAppPath() + "/apps/desktop/renderer/assets/icons/ola-tray.png";
    await pet.webContents.executeJavaScript("document.fonts.ready");
    return { cornerAlpha: (await pet.webContents.capturePage()).toBitmap()[3], top: pet.isAlwaysOnTop(),
      bounds: pet.getBounds(),
      iconEmpty: nativeImage.createFromPath(icon).isEmpty(),
      displays: screen.getAllDisplays().map(d => ({ bounds: d.bounds, scaleFactor: d.scaleFactor })) };
  });
  assert.equal(windows.cornerAlpha, 0, "Pet window corners should be transparent");
  assert.equal(windows.top, true);
  assert.equal(windows.iconEmpty, false);
  await panel.evaluate(async () => {
    await window.petDesktop.window.setClickThrough(true);
    await window.petDesktop.window.setAlwaysOnTop(false);
  });
  assert.equal((await panel.evaluate(() => window.petDesktop.window.getState())).clickThrough, true);
  assert.equal((await panel.evaluate(() => window.petDesktop.window.getState())).alwaysOnTop, false);
  await panel.evaluate(async () => {
    await window.petDesktop.window.setClickThrough(false);
    await window.petDesktop.window.setAlwaysOnTop(true);
    await window.petDesktop.window.movePetBy({ x: -100000, y: -100000 });
    await window.petDesktop.profile.updateNames({ ownerName: "测试", petName: "Ola" });
    await window.petDesktop.codex.reconnect();
  });
  await app.evaluate(({ BrowserWindow, screen, powerMonitor }) => {
    const pet = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("pet.html"));
    pet.setPosition(-100000, -100000);
    screen.emit("display-metrics-changed", {}, screen.getPrimaryDisplay(), ["workArea", "scaleFactor"]);
    powerMonitor.emit("resume");
  });
  const onScreen = await app.evaluate(({ BrowserWindow, screen }) => {
    const pet = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("pet.html"));
    const b = pet.getBounds();
    const a = screen.getDisplayMatching(b).workArea;
    return b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
  });
  assert.equal(onScreen, true, "Display changes and resume must recover the pet");
  const revision = await panel.evaluate(async () => {
    const snapshot = await window.petDesktop.stats.getShareSnapshot();
    return snapshot?.shareRevision;
  });
  assert.equal(typeof revision, "number");
  const card = await panel.evaluate(() => window.petDesktop.share.capturePanel());
  assert.match(card, /^data:image\/png;base64,/);
  // Compatibility path. test-panel-ui exercises the actual daily and annual renderers.
  const [share] = await Promise.all([
    panel.context().waitForEvent("page", { timeout: 15_000 }),
    panel.evaluate(([data, rev]) => window.petDesktop.share.openPreview(data, undefined, rev), [card, revision])
  ]);
  await share.waitForURL("**/share.html");
  await share.locator("#sharePreview:visible").waitFor();
  assert.deepEqual(await share.locator("#sharePreview").evaluate(image =>
    [image.naturalWidth, image.naturalHeight]), [1080, 582]);
  const outputDir = path.join(root, "diagnostics/windows");
  fs.mkdirSync(outputDir, { recursive: true });
  await panel.screenshot({ path: path.join(outputDir, "panel.png") });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("pet.html")).hide();
  });
  const second = spawn(executablePath, args, { env, windowsHide: true, stdio: "ignore" });
  const exit = once(second, "exit");
  const timer = setTimeout(() => second.kill(), 15000);
  const [code] = await exit;
  clearTimeout(timer);
  assert.equal(code, 0, "Second launch should exit normally");
  assert.equal(await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("pet.html")).isVisible()), true);
  await app.close();
  app = await launch();
  const reloaded = await panelPage();
  const snapshot = await reloaded.evaluate(() => window.petDesktop.stats.getSnapshot());
  assert.equal(snapshot.profile.ownerName, "测试", "Profile must survive restart");
  assert.equal(snapshot.tokenSource, "account");
  assert.equal(snapshot.totalTokens, null, "A missing Codex CLI must not fall back to local totals");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ packaged: Boolean(packaged), ...windows }, null, 2));
  console.log("Windows smoke passed: windows, recovery, controls, sharing, single instance, and persistence.");
} finally {
  if (app) await app.close();
  fs.rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
