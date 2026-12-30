/** 窗口几何回归，不依赖桌面环境。 / Desktop-independent window-geometry regression. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const geometry = require("../apps/desktop/dist/electron-main/window-geometry.js");
const workArea = { x: 100, y: 50, width: 1200, height: 800 };
const petSize = { width: 180, height: 180 };
const panelSize = { width: 360, height: 194 };
const shareSize = { width: 780, height: 560 };

assert.deepEqual(geometry.initialPetBounds(workArea, petSize, 24), {
  x: 1096, y: 646, width: 180, height: 180
});
assert.deepEqual(geometry.clampPetPosition(-100, -100, workArea, petSize), { x: 100, y: 50 });
assert.deepEqual(geometry.clampPetPosition(5000, 5000, workArea, petSize), { x: 1120, y: 670 });
assert.deepEqual(geometry.clampPetPosition(101.6, 52.4, workArea, petSize), { x: 102, y: 52 });

// Negative-origin monitor joins only part of the primary's left edge.
const primary = { x: 0, y: 0, width: 2048, height: 1280 };
const secondary = { x: -1728, y: -247, width: 1728, height: 1153 };
const joins = geometry.joinedDisplayEdges(primary, [secondary], { x: 80, y: 420 });
assert.deepEqual(joins, { left: true, right: false, top: false, bottom: false });
const seamArea = geometry.dragWorkArea(primary, primary, joins, petSize);
assert.equal(geometry.clampPetPosition(-80, 330, seamArea, petSize).x, -80);
assert.equal(geometry.joinedDisplayEdges(primary, [secondary], { x: 80, y: 1050 }).left, false);
const above = { x: 300, y: -900, width: 1440, height: 900 };
const verticalJoin = geometry.joinedDisplayEdges(primary, [above], { x: 480, y: 20 });
assert.equal(verticalJoin.top, true);
assert.equal(geometry.clampPetPosition(390, -70, geometry.dragWorkArea(primary, primary, verticalJoin, petSize), petSize).y, -70);

// The entire seam of aligned displays must be traversable in both directions.
const adjacent = { ...primary, x: primary.width };
for (const y of [90, 640, 1190]) {
  const point = { x: primary.width, y };
  const fromLeft = geometry.joinedDisplayEdges(primary, [adjacent], point);
  const fromRight = geometry.joinedDisplayEdges(adjacent, [primary], point);
  assert.deepEqual(fromLeft, { left: false, right: true, top: false, bottom: false });
  assert.deepEqual(fromRight, { left: true, right: false, top: false, bottom: false });
  const dx = primary.width - petSize.width / 2;
  for (const [display, edges] of [[primary, fromLeft], [adjacent, fromRight]]) {
    const surface = geometry.dragWorkArea(display, display, edges, petSize);
    assert.equal(geometry.clampPetPosition(dx, y - 90, surface, petSize).x, dx);
  }
}

assert.equal(geometry.clampVisibleWindowWidth(undefined, 180), 116);
assert.equal(geometry.clampVisibleWindowWidth(0, 180), 40);
assert.equal(geometry.clampVisibleWindowWidth(152, 180), 152);
assert.equal(geometry.clampVisibleWindowWidth(500, 180), 180);

const current = { x: 1100, y: 700, width: 180, height: 180 };
const leftDock = geometry.dockedPetBounds(current, workArea, "left", 152, petSize);
const rightDock = geometry.dockedPetBounds(current, workArea, "right", 152, petSize);
assert.deepEqual(leftDock, { x: 72, y: 670, width: 180, height: 180 });
assert.deepEqual(rightDock, { x: 1148, y: 670, width: 180, height: 180 });
assert.deepEqual(geometry.petEdgeIntent({ ...current, x: 100 }, workArea, 18), {
  eligible: true, edge: "left"
});
assert.deepEqual(geometry.petEdgeIntent({ ...current, x: 1120 }, workArea, 18), {
  eligible: true, edge: "right"
});
assert.deepEqual(geometry.petEdgeIntent({ ...current, x: 600 }, workArea, 18), {
  eligible: false, edge: null
});

assert.deepEqual(geometry.panelBounds(workArea, panelSize, 24, current), {
  x: 728, y: 632, width: 360, height: 194
});
assert.deepEqual(geometry.panelBounds(workArea, panelSize, 24, { ...current, x: 100 }), {
  x: 916, y: 632, width: 360, height: 194
});
assert.deepEqual(geometry.shareBounds(workArea, shareSize), {
  x: 310, y: 170, width: 780, height: 560
});
assert.deepEqual(geometry.shareBounds(workArea, { width: 420, height: 600 }), {
  x: 490, y: 150, width: 420, height: 600
});
assert.deepEqual(geometry.shareBounds({ x: 0, y: 0, width: 720, height: 520 }, shareSize), {
  x: 24, y: 24, width: 672, height: 472
});

const smallWorkArea = { x: -800, y: 0, width: 320, height: 240 };
const smallPanel = geometry.panelBounds(smallWorkArea, panelSize, 24, undefined);
assert.ok(smallPanel.width < panelSize.width && smallPanel.height < panelSize.height);
assert.ok(smallPanel.x >= smallWorkArea.x && smallPanel.y >= smallWorkArea.y);
console.log("Window geometry verification passed: pet docking, panel placement, and share bounds.");
