/**
 * 真实 Electron 拖拽探边冒烟测试。 / Real Electron smoke test for drag-to-edge preview.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagedExecutable = process.env.OLA_PET_EXECUTABLE || "";
const petSize = 180;
const visibleWidth = 152;
const tolerance = process.platform === "win32" ? 3 : 0;

async function placePet(page, win, x, y) {
  await win.evaluate((pet, bounds) => pet.setBounds(bounds), { x, y, width: petSize, height: petSize });
  await page.waitForFunction(({ x, y, tolerance }) =>
    Math.abs(window.screenX - x) <= tolerance && Math.abs(window.screenY - y) <= tolerance,
    { x, y, tolerance });
}

// Check the real drag IPC at each join. Neither a side taskbar nor a change of
// display scale should turn the join into a magnetic edge.
async function checkSeams(page, win, displays) {
  let checked = 0;
  for (const a of displays) {
    for (const b of displays) {
      const horizontal = a.bounds.x + a.bounds.width === b.bounds.x;
      const vertical = a.bounds.y + a.bounds.height === b.bounds.y;
      if (!horizontal && !vertical) continue;
      const [axis, span, cross, crossSpan] = horizontal
        ? ["x", "width", "y", "height"] : ["y", "height", "x", "width"];
      const start = Math.max(a.workArea[cross], b.workArea[cross]);
      const end = Math.min(a.workArea[cross] + a.workArea[crossSpan], b.workArea[cross] + b.workArea[crossSpan]);
      if (end - start < petSize) continue;

      const seam = b.bounds[axis];
      const origin = a.workArea[axis] + a.workArea[span] - petSize;
      const middle = Math.floor((start + end - petSize) / 2);
      await placePet(page, win, horizontal ? origin : middle, horizontal ? middle : origin);
      const move = delta => page.evaluate(delta => window.petDesktop.window.movePetBy(delta),
        { x: 0, y: 0, [axis]: delta, dragging: true });
      const approach = await move(0);
      assert.equal(approach.edgeIntent.eligible, false, "The join must not trigger a peek");
      await move(seam - origin - petSize + 45);
      const halfway = await win.evaluate(pet => pet.getBounds());
      assert.ok(halfway[axis] < seam && halfway[axis] + halfway[span] > seam,
        "While dragging, the window must be able to straddle the join");
      const landed = await move(petSize);
      assert.equal(landed.edgeIntent.eligible, false, "Crossing must not trigger a peek");
      const target = await win.evaluate(pet => pet.getBounds());
      assert.ok(target[axis] >= seam - tolerance && target[axis] < seam + b.bounds[span],
        "Dragging across a join must land on the next display");
      checked++;
    }
  }
  return checked;
}

async function visualState(page) {
  return page.evaluate(() => ({
    source: document.querySelector("#petSprite").getAttribute("src") || "",
    dragging: document.querySelector("#petRoot").classList.contains("dragging"),
    x: window.screenX
  }));
}

function frameIndex(source) {
  const match = source.match(/frame_(\d+)\.png/i);
  assert.ok(match, "Expected a numbered frame");
  return Number(match[1]);
}

async function checkOuterEdge(page, win, workArea, side) {
  const direction = side === "left" ? -1 : 1;
  const edge = side === "left" ? workArea.x : workArea.x + workArea.width;
  const dockX = side === "left" ? edge - (petSize - visibleWidth) : edge - visibleWidth;
  const startX = side === "left" ? edge + 32 : edge - petSize - 32;
  await placePet(page, win, startX, workArea.y + Math.floor((workArea.height - petSize) / 2));

  await page.mouse.move(90, 90);
  await page.mouse.down();
  await page.waitForTimeout(180);
  await page.mouse.move(90 + direction * 80, 90, { steps: 16 });
  await page.waitForFunction(({ dockX, tolerance }) =>
    document.querySelector("#petSprite").src.includes("/actions/edge_peek/") &&
    Math.abs(window.screenX - dockX) <= tolerance, { dockX, tolerance });

  // The first press must stay locked even with queued movements and an inward pull.
  const heldX = (await visualState(page)).x;
  let held;
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(100);
    held = await visualState(page);
    assert.equal(held.dragging, true);
    assert.ok(held.source.includes("/actions/edge_peek/"), "A held preview must not flash back to pick-up");
    assert.equal(held.x, heldX, "A held preview must keep a stable dock coordinate");
  }
  if (process.env.OLA_PET_EDGE_TRACE === "1") console.log(side, held);
  await page.mouse.move(90, 90);
  await page.evaluate(() => engine.dragMovePromise);
  const locked = await visualState(page);
  assert.equal(locked.dragging, true);
  assert.equal(locked.x, heldX, "Pulling inward during the first gesture must not move the docked preview");
  assert.ok(frameIndex(held.source) >= 1, "The edge entrance must advance before release");

  await page.mouse.up();
  await page.waitForTimeout(100);
  const released = await visualState(page);
  assert.equal(released.dragging, false);
  assert.ok(released.source.includes("/actions/edge_peek/"));
  assert.equal(released.x, heldX, "Releasing must preserve the dock coordinate");
  assert.ok(frameIndex(released.source) >= frameIndex(held.source), "Releasing must not replay the entrance");

  if (process.platform === "darwin") {
    const restored = await app.evaluate(({ BrowserWindow, Menu }) => {
      const pet = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith("/pet.html"));
      const toggle = label => Menu.getApplicationMenu().items[0].submenu.items.find(item => item.label === label).click();
      toggle("隐藏熊猫");
      const hidden = !pet.isVisible();
      toggle("显示熊猫");
      return { hidden, visible: pet.isVisible(), x: pet.getBounds().x };
    });
    assert.deepEqual(restored, { hidden: true, visible: true, x: heldX },
      "Hiding and showing a docked pet must preserve the edge and its restore point");
  }

  // Only the second press can pull the pet back into the work area.
  await page.mouse.down();
  await page.mouse.move(90 - direction * 60, 90);
  await page.waitForFunction(() => document.querySelector("#petSprite").src.includes("/actions/pick_up/"));
  assert.equal((await visualState(page)).dragging, true);
  await page.mouse.up();
  await page.waitForTimeout(700);
  const final = await visualState(page);
  assert.equal(final.dragging, false);
  assert.ok(!final.source.includes("/actions/edge_peek/"), "The second drag-out gesture must leave edge mode");
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ola-pet-edge-preview-"));
const profile = path.join(temp, "profile");
const codexHome = path.join(temp, "codex");
let app;
try {
  fs.mkdirSync(codexHome);
  app = await _electron.launch({
    executablePath: packagedExecutable || require("electron"),
    args: [...(packagedExecutable ? [] : [projectRoot]), "--user-data-dir=" + profile],
    cwd: projectRoot,
    env: { ...process.env, CODEX_HOME: codexHome }
  });
  const page = await app.firstWindow();
  const userData = await app.evaluate(({ app }) => app.getPath("userData"));
  assert.equal(fs.realpathSync(userData), fs.realpathSync(profile), "Must use the isolated profile");
  page.setDefaultTimeout(8_000);
  const rendererErrors = [];
  page.on("pageerror", error => rendererErrors.push(String(error)));
  page.on("console", message => {
    if (message.type() === "error") rendererErrors.push(message.text());
  });
  await page.locator("#petSprite").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#petSprite")?.getAttribute("src"));

  const win = await app.browserWindow(page);
  const displays = await app.evaluate(({ screen }) =>
    screen.getAllDisplays().map(({ bounds, workArea }) => ({ bounds, workArea })));
  const seams = await checkSeams(page, win, displays);
  const left = displays.reduce((a, b) => a.bounds.x <= b.bounds.x ? a : b);
  const right = displays.reduce((a, b) =>
    a.bounds.x + a.bounds.width >= b.bounds.x + b.bounds.width ? a : b);
  await checkOuterEdge(page, win, right.workArea, "right");
  await checkOuterEdge(page, win, left.workArea, "left");
  assert.deepEqual(rendererErrors, [], "Renderer errors: " + rendererErrors.join("\n"));
  console.log("Pet edge-preview passed: both outer edges and " + seams + " display join(s).");
} finally {
  try {
    await app?.close();
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
