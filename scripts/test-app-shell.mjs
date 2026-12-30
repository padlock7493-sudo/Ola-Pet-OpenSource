/** Keep developer previews hidden in ordinary menus and verify the packaged icon. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mainSource = fs.readFileSync(path.join(projectRoot, "apps/desktop/electron-main/main.ts"), "utf8");
const packageSource = fs.readFileSync(path.join(projectRoot, "scripts/package-app.mjs"), "utf8");
const iconPath = path.join(projectRoot, "apps/desktop/assets/ola-pet.icns");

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

const menuSource = [
  "buildDeveloperTestMenuItems",
  "buildPetMenu",
  "buildTrayMenu",
  "buildApplicationMenu"
].map((name) => extractFunctionSource(mainSource, name)).join("\n");

function buildMenus(showDeveloperTests) {
  const context = {
    showDeveloperTests,
    Menu: { buildFromTemplate: (items) => items },
    buildPetTestActionMenu: () => [{ label: "平静" }],
    buildCodexTestStatusMenu: () => [{ label: "工作" }],
    alwaysOnTop: true,
    clickThrough: false,
    petVisible: true,
    productName: "Ola Pet",
    setAlwaysOnTop: () => {},
    setClickThrough: () => {},
    setPetVisible: () => {},
    openAnnualShare: () => {},
    app: { quit: () => {} }
  };
  const executableMenuSource = ts.transpileModule(menuSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  vm.runInNewContext(executableMenuSource, context);
  return [
    context.buildPetMenu(),
    context.buildTrayMenu(),
    context.buildApplicationMenu()[0].submenu
  ];
}

assert.match(mainSource, /showDeveloperTests = process\.argv\.includes\("--developer-tests"\)/);
assert.match(mainSource, /function getStartupTestAction\(/);
const ordinaryMenus = buildMenus(false);
for (const menu of ordinaryMenus) {
  assert.equal(menu.some((item) => item.label === "测试动作" || item.label === "测试 Codex 状态"), false);
}
for (const menu of ordinaryMenus.slice(0, 2)) {
  assert.equal(menu.filter((item) => item.label === "年度总结").length, 1);
}
for (const menu of buildMenus(true)) {
  assert.equal(menu.some((item) => item.label === "测试动作"), true);
  assert.equal(menu.some((item) => item.label === "测试 Codex 状态"), true);
}

assert.match(packageSource, /icon: iconPath/);
assert.match(mainSource, /app\.dock\?\.setIcon\(rendererPath\("assets\/characters\/giant_panda\/v1\/actions\/idle\/frame_000\.png"\)\)/);
assert.equal(fs.readFileSync(iconPath).subarray(0, 4).toString("ascii"), "icns");
console.log("App menus and macOS icon passed");
