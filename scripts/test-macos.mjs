/** Exercise the Mac desktop integration with isolated Electron and Codex data. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { zstdCompressSync } from "node:zlib";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright-core";

if (process.platform !== "darwin") throw new Error("Run this smoke test on macOS");
const root = path.resolve(import.meta.dirname, "..");
const packaged = process.argv.includes("--packaged");
const executablePath = packaged
  ? path.join(root, "release/Ola Pet-darwin-arm64/Ola Pet.app/Contents/MacOS/Ola Pet")
  : createRequire(import.meta.url)("electron");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ola-mac-"));
const profile = path.join(temp, "profile");
// Exercise a missing CLI without contacting any real account on the machine.
const env = { ...process.env, CODEX_HOME: path.join(temp, "codex"), OLA_CODEX_CLI: path.join(temp, "missing-cli") };
const args = [...(packaged ? [] : [root]), "--user-data-dir=" + profile];
const errors = [];
let app;

async function launch() {
  app = await _electron.launch({ executablePath, args, env, cwd: root });
  app.context().on("weberror", error => errors.push(String(error.error())));
  const page = await app.firstWindow();
  const actual = await app.evaluate(({ app }) => app.getPath("userData"));
  assert.equal(fs.realpathSync(actual), fs.realpathSync(profile));
  page.setDefaultTimeout(8_000);
  await page.locator("#petSprite").waitFor({ state: "visible" });
  await page.waitForFunction(() => engine.currentAction && engine.activeConnectionStatus);
  return page;
}

async function interruptDrag(page, reason) {
  const interactions = () => page.evaluate(async () =>
    (await window.petDesktop.stats.getSnapshot()).interactionsToday);
  const before = await interactions();
  await page.mouse.move(90, 90);
  await page.mouse.down();
  try {
    await page.waitForFunction(() => engine.dragging && engine.currentAction?.actionId === "pick_up");
    await app.evaluate(({ powerMonitor, screen }, event) => {
      if (event === "display-removed") screen.emit(event, {}, screen.getPrimaryDisplay());
      else powerMonitor.emit(event);
    }, reason);
    await page.waitForFunction(() =>
      !engine.dragging && engine.activePointerId === null && !engine.pickUpPress &&
      !document.documentElement.classList.contains("dragging-cursor"));
  } finally {
    await page.mouse.up();
  }
  assert.equal(await interactions(), before, reason + " must not reward an interrupted press");
}

async function trayAction(label) {
  await app.evaluate((_, name) => {
    const item = globalThis.testTrayMenu.items.find(item => item.label === name);
    if (!item) throw new Error("Missing menu item: " + name);
    item.click();
  }, label);
}

// Split a real work area into two logical displays, keeping the window and drag IPC real.
async function checkMixedScaleDrag(page, win) {
  const seam = await app.evaluate(({ BrowserWindow, screen }) => {
    const pet = BrowserWindow.getAllWindows()[0];
    const original = pet.getBounds();
    const area = screen.getDisplayMatching(original).workArea;
    const half = Math.floor(area.width / 2);
    const seam = area.x + half;
    const displays = [2, 1].map((scaleFactor, id) => {
      const bounds = { ...area, width: half, x: area.x + id * half };
      return { id, scaleFactor, workArea: bounds, bounds };
    });
    const overrides = {
      getAllDisplays: () => displays,
      getDisplayNearestPoint: point => displays[Number(point.x >= seam)],
      getDisplayMatching: bounds => displays[Number(bounds.x + bounds.width / 2 >= seam)]
    };
    const originalMethods = Object.getOwnPropertyDescriptors(screen);
    globalThis.restoreDisplays = () => {
      for (const name of Object.keys(overrides)) {
        if (originalMethods[name]) Object.defineProperty(screen, name, originalMethods[name]);
        else delete screen[name];
      }
      pet.setBounds(original);
    };
    for (const [name, value] of Object.entries(overrides)) {
      Object.defineProperty(screen, name, { configurable: true, value });
    }
    pet.setPosition(seam - 180, area.y + 40);
    return seam;
  });
  try {
    for (const [delta, expected] of [[0, -180], [89, -91], [2, -89], [89, 0], [-91, -91]]) {
      const move = await page.evaluate(x =>
        window.petDesktop.window.movePetBy({ x, y: 0, dragging: true }), delta);
      assert.equal(move.edgeIntent.eligible, false, "A display join is not a docking edge");
      assert.equal(await win.evaluate(pet => pet.getBounds().x), seam + expected,
        "Crossing between 2x and 1x displays must not jump by half a window");
    }
  } finally {
    await app.evaluate(() => { globalThis.restoreDisplays(); delete globalThis.restoreDisplays; });
  }
}

try {
  fs.mkdirSync(env.CODEX_HOME);
  const page = await launch();
  const win = await app.browserWindow(page);
  const geometry = await win.evaluate(pet => ({
    top: pet.isAlwaysOnTop(), spaces: pet.isVisibleOnAllWorkspaces(), bounds: pet.getBounds()
  }));
  assert.ok(geometry.top && geometry.spaces);
  assert.deepEqual([geometry.bounds.width, geometry.bounds.height], [180, 180]);
  assert.deepEqual(await page.evaluate(() => {
    const sprite = document.querySelector("#petSprite");
    return [sprite.width, sprite.height, window.petDesktop.idleEdgeCleanup];
  }), [128, 128, false]);
  const scales = await app.evaluate(({ screen }) => screen.getAllDisplays().map(d => d.scaleFactor));
  console.log("Mac display scale factors:", scales);
  await checkMixedScaleDrag(page, win);
  console.log("Simulated 2x/1x display join passed in both directions.");

  await interruptDrag(page, "lock-screen");
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("unlock-screen"); });
  await interruptDrag(page, "suspend");
  await win.evaluate(pet => pet.setPosition(-100000, -100000));
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("resume"); });
  assert.ok(await app.evaluate(({ BrowserWindow, screen }) => {
    const b = BrowserWindow.getAllWindows()[0].getBounds();
    const a = screen.getDisplayMatching(b).workArea;
    return b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
  }), "Resume must return the pet to a visible work area");
  await interruptDrag(page, "display-removed");

  const menuReady = app.waitForEvent("window", { timeout: 8_000 });
  await page.mouse.click(90, 90, { button: "right" });
  const menu = await menuReady;
  await menu.locator('[data-action="annual-share"]').waitFor({ state: "visible" });
  const dismissed = menu.waitForEvent("close", { timeout: 8_000 });
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("lock-screen"); });
  await dismissed;
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("unlock-screen"); });

  // Observe the actual native status menu on the next state change. No test IPC in the app.
  await app.evaluate(({ Tray }) => {
    const setMenu = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function (menu) {
      globalThis.testTray = this;
      globalThis.testTrayMenu = menu;
      return setMenu.call(this, menu);
    };
  });
  await page.evaluate(() => window.petDesktop.window.setAlwaysOnTop(false));
  assert.equal(await app.evaluate(() => globalThis.testTray.getTitle()), "Ola宠");
  assert.equal(await win.evaluate(pet => pet.isAlwaysOnTop()), false);
  await trayAction("窗口置顶");
  assert.equal(await win.evaluate(pet => pet.isAlwaysOnTop()), true);
  await trayAction("点击穿透");
  assert.equal(await page.evaluate(async () => (await window.petDesktop.window.getState()).clickThrough), true);
  await trayAction("点击穿透");
  assert.equal(await page.evaluate(async () => (await window.petDesktop.window.getState()).clickThrough), false);
  const previewReady = app.waitForEvent("window", { timeout: 8_000 });
  await trayAction("年度总结");
  const preview = await previewReady;
  await preview.locator("#sharePreview:visible").waitFor();
  assert.match(await preview.locator("#sharePreview").getAttribute("alt"), /暂无 Token 记录/);
  const offline = await preview.evaluate(() => window.petDesktop.share.getAnnualDetails());
  assert.equal(offline.tokenSource, "account");
  assert.equal(offline.totalTokens, null);
  assert.equal(offline.annualTokens, null);
  assert.equal(offline.usageThroughDate, null);
  const closed = preview.waitForEvent("close", { timeout: 8_000 });
  await preview.locator("#closeButton").click();
  await closed;
  await trayAction("隐藏熊猫");
  assert.equal(await win.evaluate(pet => pet.isVisible()), false);
  await app.evaluate(() => { globalThis.testTray.emit("click"); });
  assert.equal(await win.evaluate(pet => pet.isVisible()), false, "Opening the status menu must not unhide the pet");
  await trayAction("显示熊猫");
  assert.equal(await win.evaluate(pet => pet.isVisible()), true);

  await page.evaluate(() => window.petDesktop.profile.updateNames({ ownerName: "测试", petName: "Ola" }));
  await trayAction("隐藏熊猫");
  const blocked = spawn(executablePath, [...args, "--repair-token-usage"], {
    env, cwd: root, stdio: "ignore", timeout: 15_000
  });
  assert.equal((await once(blocked, "exit"))[0], 1, "Repair must refuse an active profile");
  assert.equal(await win.evaluate(pet => pet.isVisible()), false, "Rejected repair must leave the pet hidden");
  const second = spawn(executablePath, args, { env, cwd: root, stdio: "ignore", timeout: 15_000 });
  assert.equal((await once(second, "exit"))[0], 0, "Second launch must exit");
  assert.equal(await win.evaluate(pet => pet.isVisible()), true, "Second launch must restore the original pet");
  await app.close();
  app = undefined;
  const reloaded = await launch();
  const stats = await reloaded.evaluate(() => window.petDesktop.stats.getSnapshot());
  assert.equal(stats.profile.ownerName, "测试");
  assert.equal(stats.totalTokens, null);
  await app.close();
  app = undefined;
  // Maintenance must run with no renderer and use the target profile only.
  const archives = path.join(env.CODEX_HOME, "archived_sessions");
  fs.mkdirSync(archives, { recursive: true });
  const line = JSON.stringify({
    type: "event_msg", timestamp: new Date().toISOString(), payload: {
      type: "token_count", info: {
        total_token_usage: { total_tokens: 5000 }, last_token_usage: { total_tokens: 900 }
      }
    }
  });
  const header = JSON.stringify({ type: "session_meta", payload: { id: "test" } });
  fs.writeFileSync(path.join(archives, "test.jsonl.zst"), zstdCompressSync(header + "\n" + line + "\n"));
  const result = JSON.parse(execFileSync(executablePath, [...args, "--repair-token-usage"], {
    env, cwd: root, encoding: "utf8", timeout: 30_000
  }).trim());
  assert.equal(result.totalTokens, 900);
  assert.equal(fs.realpathSync(path.dirname(result.backupPath)), fs.realpathSync(path.join(profile, "Backups")));
  // Inject the reverse event at the first async scan boundary, without racing a fast repair.
  // The test harness loads the actual main module, including the bundled copy for release checks.
  const probe = path.join(temp, "repair-probe.cjs");
  const main = path.join(packaged ? path.resolve(path.dirname(executablePath), "../Resources/app") : root,
    "apps/desktop/dist/electron-main/main.js");
  fs.writeFileSync(probe, `
    const { app, BrowserWindow } = require("electron");
    require(${JSON.stringify(main)});
    app.whenReady().then(() => {
      app.emit("second-instance", {}, [], process.cwd(), { repairingUsage: false });
      console.log("repair windows: " + BrowserWindow.getAllWindows().length);
    });
  `);
  const output = execFileSync(createRequire(import.meta.url)("electron"),
    [probe, "--user-data-dir=" + profile, "--repair-token-usage"],
    { env, cwd: root, encoding: "utf8", timeout: 30_000 });
  assert.match(output, /^repair windows: 0$/m, "A second launch must not open a window during repair");
  const repaired = await launch();
  const updated = await repaired.evaluate(() => window.petDesktop.stats.getSnapshot());
  assert.equal(updated.todayTokens, 900, "Offline repair must still restore today's local usage");
  assert.equal(updated.tokenSource, "account");
  assert.equal(updated.totalTokens, null, "Repair must not promote a local total to official usage");
  assert.equal(updated.profile.ownerName, "测试");
  assert.deepEqual(errors, []);
  console.log("macOS smoke passed: native menus, interrupted drags, wake, single instance and persistence.");
} finally {
  try { await app?.close(); }
  finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

if (packaged) {
  execFileSync(process.execPath, ["scripts/test-panel-ui.mjs", executablePath], { cwd: root, stdio: "inherit" });
  execFileSync(process.execPath, ["scripts/test-pet-edge-preview.mjs"], {
    cwd: root, stdio: "inherit", env: { ...process.env, OLA_PET_EXECUTABLE: executablePath }
  });
}
