/**
 * Electron 面板视觉与交互冒烟测试。
 * Electron panel visual and interaction smoke test.
 */
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packaged = process.argv[2] && path.resolve(process.argv[2]);
const { AppStore, localDateKey } = require("../apps/desktop/dist/electron-main/store.js");
const { shareBounds } = require("../apps/desktop/dist/electron-main/window-geometry.js");
const outputDir = path.join(projectRoot, "diagnostics/panel");
const panelScreenshot = path.join(outputDir, "panel.png");
const nameLimitScreenshot = path.join(outputDir, "name-limits.png");
const motionFrameDirectory = process.env.OLA_PANEL_MOTION_FRAMES;
const bambooPreviewSource = process.env.OLA_PANEL_BAMBOO_PREVIEW;
const panelScript = fs.readFileSync(
  path.join(projectRoot, "apps/desktop/renderer/panel.js"),
  "utf8"
);
const growthIconSources = {
  star: fs.readFileSync(
    path.join(projectRoot, "apps/desktop/renderer/assets/icons/star-filled.svg"),
    "utf8"
  ),
  moon: fs.readFileSync(
    path.join(projectRoot, "apps/desktop/renderer/assets/icons/moon-filled.svg"),
    "utf8"
  ),
  sun: fs.readFileSync(
    path.join(projectRoot, "apps/desktop/renderer/assets/icons/sun-filled.svg"),
    "utf8"
  )
};

assert.doesNotMatch(
  panelScript,
  /CodexTokenChart|tokenChartCanvas|WebGLRenderer|three\.module/i,
  "The compact panel must not restore the removed token chart."
);
assert.doesNotMatch(
  panelScript,
  /fitCanvasText|textOverflow\s*=\s*["']ellipsis/i,
  "Accepted profile names must render in full without ellipsis."
);
assert.match(growthIconSources.star, /#ffd75a/i);
assert.match(growthIconSources.moon, /#8fd3f4/i);
assert.match(growthIconSources.sun, /#ffbe4a/i);

function seedProfile(profile) {
  // Different years and thresholds make a lifetime/annual mix-up observable.
  const store = new AppStore(path.join(profile, "ola-pet.sqlite"));
  try {
    store.updateNames("Ola", "测试用户");
    for (const [date, tokens] of [
      [new Date(year - 1, 11, 31), 800_000_000],
      [new Date(year, 0, 1), 2_700_000_000]
    ]) {
      const id = date.toISOString();
      store.recordTokenSnapshot(id, 0, date);
      store.recordTokenSnapshot(id, tokens, date);
      store.recordCompletedTask(id, id, date);
    }
  } finally {
    store.close();
  }
}

async function waitForPage(file) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const page = app.windows().find(w => !w.isClosed() && w.url().endsWith("/" + file));
    if (page) {
      page.setDefaultTimeout(12_000);
      await page.waitForLoadState("load");
      return page;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Window did not open: " + file);
}

// Windows can round native bounds and the CSS viewport differently at fractional DPI.
function checkDimension(actual, expected, name) {
  const tolerance = process.platform === "win32" ? 3 : 0;
  assert.ok(Math.abs(actual - expected) <= tolerance, name + ": expected " + expected + ", got " + actual);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ola-panel-"));
const profile = path.join(temp, "profile");
const codexHome = path.join(temp, "codex");
const useAccount = process.platform === "darwin" || process.platform === "win32";
const env = { ...process.env, CODEX_HOME: codexHome };
const today = new Date();
const year = today.getFullYear();
const jan1 = `${year}-01-01`;
const yesterday = new Date(year, today.getMonth(), today.getDate() - 1, 12);
const tomorrow = new Date(year, today.getMonth(), today.getDate() + 1, 12);
// Simulate a delayed official feed, including at the beginning of the year.
const usageThrough = yesterday.getFullYear() === year ? localDateKey(yesterday) : jan1;
const accountUsage = {
  summary: { lifetimeTokens: 2_100_000_000 },
  dailyUsageBuckets: [
    { startDate: `${year - 1}-12-31`, tokens: 1_400_000_000 },
    { startDate: jan1, tokens: usageThrough === jan1 ? 530_000_000 : 500_000_000 },
    ...(usageThrough === jan1 ? [] : [{ startDate: usageThrough, tokens: 30_000_000 }]),
    { startDate: localDateKey(tomorrow), tokens: 100_000_000 },
    { startDate: `${year + 1}-02-01`, tokens: 70_000_000 }
  ]
};
function setAccount(result) {
  fs.writeFileSync(path.join(temp, "fixture.json"), JSON.stringify(result));
}
const rendererErrors = [];
let app;

try {
  fs.mkdirSync(profile);
  fs.mkdirSync(codexHome);
  fs.mkdirSync(outputDir, { recursive: true });
  seedProfile(profile);
  if (useAccount) {
    env.OLA_CODEX_CLI = path.join(temp, "test codex.cjs");
    fs.copyFileSync(path.join(import.meta.dirname, "fixtures/codex-account.cjs"), env.OLA_CODEX_CLI);
    if (process.platform !== "win32") fs.chmodSync(env.OLA_CODEX_CLI, 0o700);
    setAccount(accountUsage);
  }
  app = await _electron.launch({
    executablePath: packaged || require("electron"),
    args: [...(packaged ? [] : [projectRoot]), "--open-panel", "--user-data-dir=" + profile],
    env,
    cwd: projectRoot
  });
  app.context().on("weberror", error => rendererErrors.push(String(error.error())));
  app.context().on("console", message => {
    if (message.type() === "error") rendererErrors.push(message.text());
  });
  await app.firstWindow();
  const userData = await app.evaluate(({ app }) => app.getPath("userData"));
  assert.equal(fs.realpathSync(userData), fs.realpathSync(profile), "Must use the temporary profile");
  const page = await waitForPage("panel.html");
  await page.locator("#reconnectButton").waitFor({ state: "visible" });
  await page.waitForFunction(() => window.__olaPanelAnimations?.ready === true);
  if (useAccount) {
    await page.waitForFunction(() => document.querySelector("#totalTokens").textContent === "21亿");
    const title = await page.locator("#totalTokens").getAttribute("title");
    assert.match(title, /当前账号/);
    assert.match(title, /2,100,000,000/);
  }
  await page.waitForTimeout(1_100);
  if (bambooPreviewSource) {
    await page.evaluate(
      (source) => window.__olaPanelAnimations.setBambooSource(source),
      bambooPreviewSource
    );
  }

  const layout = await page.evaluate(() => {
    const rect = (selector) => {
      const bounds = document.querySelector(selector)?.getBoundingClientRect();
      return bounds
        ? {
            left: bounds.left,
            top: bounds.top,
            right: bounds.right,
            bottom: bounds.bottom,
            width: bounds.width,
            height: bounds.height
          }
        : null;
    };

    const bambooElement = document.querySelector(".bamboo-decoration");
    const bambooStyle = bambooElement ? getComputedStyle(bambooElement) : null;
    const bambooOrigin = bambooStyle?.transformOrigin.split(" ").map(Number.parseFloat) ?? [];

    return {
      width: window.innerWidth,
      height: window.innerHeight,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      hasTokenChart: Boolean(document.querySelector("#tokenChartCanvas")),
      shell: rect(".panel-shell"),
      profile: rect(".profile-summary"),
      defaultAvatar: rect("#avatarDefault"),
      defaultAvatarHidden: document.querySelector("#avatarDefault")?.hidden ?? true,
      defaultAvatarSource:
        document.querySelector("#avatarDefault")?.getAttribute("src") ?? null,
      avatarFallbackHidden:
        document.querySelector("#avatarFallback")?.hidden ?? false,
      profileInputTagNames: [
        document.querySelector("#ownerName")?.tagName ?? null,
        document.querySelector("#petName")?.tagName ?? null
      ],
      profileNameInputs: [
        rect("#ownerName"),
        rect("#petName")
      ],
      hasEditButton: Boolean(document.querySelector("#editButton")),
      hasPanelCloseButton: Boolean(document.querySelector("#closeButton")),
      growth: rect(".growth-summary"),
      growthTitle: rect("#growthTitle"),
      xpText: rect(".xp-text"),
      xpTitle: document.querySelector(".xp-text")?.getAttribute("title") ?? "",
      progressTrack: rect(".progress-track"),
      growthRank: rect("#growthRank"),
      growthRankLabel:
        document.querySelector("#growthRank")?.getAttribute("aria-label") ?? "",
      rankSuns: document.querySelectorAll("#growthRank .rank-sun").length,
      rankMoons: document.querySelectorAll("#growthRank .rank-moon").length,
      rankFilledStars: document.querySelectorAll("#growthRank .rank-star").length,
      rankEmptyStars: document.querySelectorAll("#growthRank .rank-star-empty").length,
      rankIconSources: [...document.querySelectorAll("#growthRank .rank-icon")].map(
        (icon) => icon.getAttribute("src") ?? ""
      ),
      headerActions: rect(".header-actions"),
      headerActionButtons: [...document.querySelectorAll(".header-actions .icon-button")].map(
        (button) => {
          const bounds = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          const icon = button.querySelector("img")?.getBoundingClientRect();
          return {
            left: bounds.left,
            top: bounds.top,
            right: bounds.right,
            bottom: bounds.bottom,
            width: bounds.width,
            height: bounds.height,
            borderTopWidth: style.borderTopWidth,
            boxShadow: style.boxShadow,
            iconWidth: icon?.width ?? 0,
            iconHeight: icon?.height ?? 0
          };
        }
      ),
      bamboo: rect(".bamboo-decoration"),
      bambooTagName: bambooElement?.tagName ?? null,
      bambooAnimationReady: bambooElement?.dataset.animationReady ?? null,
      bambooRootAnchor: bambooElement
        ? {
            x: bambooElement.offsetLeft + (bambooOrigin[0] || 0),
            y: bambooElement.offsetTop + (bambooOrigin[1] || 0)
          }
        : null,
      bambooTransform: bambooStyle?.transform ?? "none",
      bambooRotationDegrees: bambooStyle
        ? Math.atan2(
            new DOMMatrixReadOnly(bambooStyle.transform).b,
            new DOMMatrixReadOnly(bambooStyle.transform).a
          ) *
          (180 / Math.PI)
        : 0,
      connection: rect("#reconnectButton"),
      connectionDot: rect("#connectionDot"),
      connectionItems: [...document.querySelectorAll(".connection-item")].map((item) => {
        const bounds = item.getBoundingClientRect();
        return {
          left: bounds.left,
          top: bounds.top,
          right: bounds.right,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height
        };
      }),
      connectionRefresh: rect("#reconnectButton > img"),
      metrics: rect(".metric-list"),
      deskCompanion: rect(".desk-companion"),
      deskTagName: document.querySelector(".desk-companion")?.tagName ?? null,
      deskAnimationReady:
        document.querySelector(".desk-companion")?.dataset.animationReady ?? null,
      decorationsShareShellParent:
        document.querySelector(".bamboo-decoration")?.parentElement ===
          document.querySelector(".panel-shell")?.parentElement &&
        document.querySelector(".desk-scene")?.parentElement ===
          document.querySelector(".panel-shell")?.parentElement
    };
  });
  checkDimension(layout.outerWidth, 360, "panel outer width");
  checkDimension(layout.outerHeight, 194, "panel outer height");
  checkDimension(layout.width, 360, "panel viewport width");
  checkDimension(layout.height, 194, "panel viewport height");
  assert.equal(layout.scrollWidth, layout.width);
  assert.equal(layout.scrollHeight, layout.height);
  assert.equal(layout.hasTokenChart, false, "The large seven-day chart must stay removed.");
  assert.ok(
      layout.shell &&
      layout.profile &&
      layout.defaultAvatar &&
      layout.growth &&
      layout.growthTitle &&
      layout.xpText &&
      layout.progressTrack &&
      layout.growthRank &&
      layout.headerActions &&
      layout.bamboo &&
      layout.bambooRootAnchor &&
      layout.connection &&
      layout.connectionDot &&
      layout.connectionRefresh &&
      layout.metrics &&
      layout.deskCompanion
  );
  assert.equal(
    layout.decorationsShareShellParent,
    true,
    "Both decorations must remain siblings of the white panel shell."
  );
  assert.equal(layout.bambooTagName, "CANVAS");
  assert.equal(layout.deskTagName, "CANVAS");
  assert.equal(layout.bambooAnimationReady, "true");
  assert.equal(layout.deskAnimationReady, "true");
  assert.ok(Math.abs(layout.shell.width - 303) < 1);
  assert.ok(Math.abs(layout.shell.height - 177) < 1);
  assert.equal(layout.defaultAvatarHidden, false);
  assert.equal(layout.avatarFallbackHidden, true);
  assert.equal(
    layout.defaultAvatarSource,
    "./assets/panel/default-avatar-lie-down.png",
    "The default profile avatar must use the approved lying-down panda frame."
  );
  assert.deepEqual(layout.profileInputTagNames, ["INPUT", "INPUT"]);
  assert.ok(
    layout.profileNameInputs.every(
      (input) => input && input.right <= layout.growthTitle.left - 7
    ),
    "Focused profile fields must keep visible space before the growth heading."
  );
  assert.equal(layout.hasEditButton, false);
  assert.equal(layout.hasPanelCloseButton, false);
  assert.ok(layout.profile.width >= 113, "Four-character profile names need full width.");
  assert.ok(
    layout.growthTitle.right <= layout.xpText.left - 2,
    "The compact profile and growth labels must not overlap."
  );
  assert.ok(
    layout.headerActions.width <= 24 && layout.headerActions.height <= 24,
    "The header must keep only the enlarged share action."
  );
  assert.ok(
    layout.headerActions.top - layout.shell.top >= 2 &&
      layout.headerActions.top - layout.shell.top <= 5 &&
      layout.shell.right - layout.headerActions.right >= 2 &&
      layout.shell.right - layout.headerActions.right <= 5,
    "The compact header actions must sit close to the panel's top-right corner."
  );
  assert.equal(layout.headerActionButtons.length, 1);
  assert.ok(
    layout.headerActionButtons.every(
      (button) =>
        button.width <= 24 &&
        button.height <= 24 &&
        button.borderTopWidth === "0px" &&
        button.boxShadow === "none" &&
        button.iconWidth <= 10.5 &&
        button.iconHeight <= 10.5
    ),
    "The share action must use the enlarged borderless icon button without an individual shadow."
  );
  assert.ok(
    Math.abs(layout.progressTrack.width / layout.growth.width - 2 / 3) <= 0.015,
    "The level progress track must be one third shorter than the growth column."
  );
  const growthSnapshot = await page.evaluate(() => window.petDesktop.stats.getSnapshot());
  assert.equal(growthSnapshot.tokenSource, useAccount ? "account" : "local");
  assert.equal(growthSnapshot.totalTokens, useAccount ? 2_100_000_000 : 3_500_000_000);
  assert.equal(
    layout.rankSuns,
    growthSnapshot.rank.suns <= 3 ? growthSnapshot.rank.suns : 1
  );
  assert.equal(layout.rankMoons, growthSnapshot.rank.moons);
  assert.equal(layout.rankFilledStars, growthSnapshot.rank.stars);
  assert.equal(layout.rankEmptyStars, growthSnapshot.rank.emptyStars);
  assert.ok(
    layout.growthRankLabel.startsWith("成长徽章：") &&
      layout.xpTitle.includes(`累计 ${growthSnapshot.totalXp} 分`),
    "The growth row must expose the derived rank and accumulated XP."
  );
  assert.ok(
    layout.rankIconSources.every((source) => source.endsWith("-filled.svg")) &&
      layout.growthRank.right <= layout.growth.right,
    "Filled rank badges must use filled icon assets and stay inside the growth column."
  );
  const denseRankFits = await page.evaluate(() => {
    const rank = document.querySelector("#growthRank");
    const growth = document.querySelector(".growth-summary");
    if (!rank || !growth) {
      return false;
    }
    const originalChildren = [...rank.childNodes].map((node) => node.cloneNode(true));
    rank.replaceChildren();
    for (let index = 0; index < 11; index += 1) {
      const icon = document.createElement("img");
      icon.className = "rank-icon rank-star";
      icon.src = "./assets/icons/star-filled.svg";
      rank.append(icon);
    }
    const fits = rank.getBoundingClientRect().right <= growth.getBoundingClientRect().right;
    rank.replaceChildren(...originalChildren);
    return fits;
  });
  assert.equal(
    denseRankFits,
    true,
    "One sun, five moons, and five stars must fit the compact growth column."
  );
  assert.ok(
    layout.growth.right <= layout.headerActions.left - 4,
    "The compact toolbar must not overlap the growth summary."
  );
  assert.ok(
    layout.bamboo.left < layout.shell.left &&
      layout.bambooRootAnchor.x > layout.shell.left &&
      layout.bambooRootAnchor.y <= layout.shell.bottom &&
      layout.bambooRootAnchor.y >= layout.shell.bottom - 10,
    "Bamboo leaves must cross the left border while its root stays inside the panel."
  );
  const bambooOutsideRatio =
    (layout.shell.left - layout.bamboo.left) / layout.bamboo.width;
  assert.ok(
    bambooOutsideRatio >= 0.29 && bambooOutsideRatio <= 0.37,
    "Approximately one third of the bamboo must sit outside the white panel border."
  );
  assert.notEqual(layout.bambooTransform, "none", "Bamboo must lean from its root anchor.");
  assert.ok(
    Math.abs(layout.bambooRotationDegrees + 10) < 0.5,
    "The approved bamboo must lean left by 10 degrees."
  );
  assert.ok(
    layout.deskCompanion.width >= 75 && layout.deskCompanion.height >= 56,
    "The seated panda desk scene must remain legible at panel size."
  );
  assert.ok(
    layout.deskCompanion.right > layout.shell.right &&
      layout.deskCompanion.bottom > layout.shell.bottom,
    "The panda desk scene must cross the panel's right and bottom borders."
  );
  assert.ok(
    layout.bamboo.left >= 0 &&
      layout.bamboo.bottom <= layout.height &&
      layout.deskCompanion.right <= layout.width &&
      layout.deskCompanion.bottom <= layout.height,
    "Foreground decorations must remain fully inside the transparent window."
  );
  assert.ok(
    layout.deskCompanion.top >= layout.connection.bottom - 4,
    "The Codex connection card must not visibly cover the panda desk scene."
  );
  const shellCenter = (layout.shell.left + layout.shell.right) / 2;
  assert.ok(
    Math.abs((layout.connection.left + layout.connection.right) / 2 - shellCenter) <= 1 &&
      Math.abs((layout.metrics.left + layout.metrics.right) / 2 - shellCenter) <= 1,
    "The connection row and three metrics must be centered inside the white panel."
  );
  assert.equal(layout.connectionItems.length, 2);
  assert.ok(
    layout.connectionDot.right <= layout.connectionItems[0].left &&
      layout.connectionItems[0].right <= layout.connectionItems[1].left &&
      layout.connectionItems[1].right <= layout.connectionRefresh.left,
    "Connection light, Codex state, task state, and refresh icon must stay in one horizontal row."
  );
  const connectionGaps = [
    layout.connectionItems[0].left - layout.connectionDot.right,
    layout.connectionItems[1].left - layout.connectionItems[0].right,
    layout.connectionRefresh.left - layout.connectionItems[1].right
  ];
  assert.ok(
    Math.max(...connectionGaps) - Math.min(...connectionGaps) <= 1 &&
      connectionGaps.every((gap) => gap >= 7 && gap <= 9),
    "Connection-row elements must use even compact spacing."
  );
  const connectionCenterX = (layout.connection.left + layout.connection.right) / 2;
  assert.ok(
    Math.abs(
      (layout.connectionDot.left + layout.connectionRefresh.right) / 2 - connectionCenterX
    ) <= 1,
    "The compact connection group must remain horizontally centered."
  );
  const connectionCenterY = (layout.connection.top + layout.connection.bottom) / 2;
  assert.ok(
    [layout.connectionDot, ...layout.connectionItems, layout.connectionRefresh].every(
      (item) => Math.abs((item.top + item.bottom) / 2 - connectionCenterY) <= 2
    ),
    "All connection-row elements must be vertically centered."
  );
  assert.ok(
    layout.metrics.right <= layout.deskCompanion.left,
    "The compact metrics must not be covered by the panda desk scene."
  );

  const animationFrames = await page.evaluate(() => {
    const controller = window.__olaPanelAnimations;
    const bamboo = document.querySelector("#bambooAnimation");
    const desk = document.querySelector("#deskAnimation");
    controller.pause();
    controller.renderAt(0);
    const initial = {
      bamboo: bamboo.toDataURL(),
      desk: desk.toDataURL()
    };
    controller.renderAt(2_700);
    const active = {
      bamboo: bamboo.toDataURL(),
      desk: desk.toDataURL()
    };
    return { initial, active };
  });
  assert.notEqual(
    animationFrames.initial.bamboo,
    animationFrames.active.bamboo,
    "Bamboo pixels must change across the breeze cycle."
  );
  assert.notEqual(
    animationFrames.initial.desk,
    animationFrames.active.desk,
    "Panda desk pixels must change across the writing cycle."
  );
  assert.equal(
    await page.evaluate(() => window.__olaPanelAnimations.writingText),
    "Ola",
    "The animated brush writing must be rendered on the bamboo slips."
  );

  await page.screenshot({ path: panelScreenshot, omitBackground: true });

  const longestStatusLayout = await page.evaluate(() => {
    const connectionText = document.querySelector("#connectionText");
    const activityText = document.querySelector("#activityText");
    const copy = document.querySelector(".connection-copy");
    const control = document.querySelector("#reconnectButton");
    connectionText.textContent = "未检测到 Codex";
    activityText.textContent = "等待处理";
    return {
      clientWidth: copy.clientWidth,
      scrollWidth: copy.scrollWidth,
      controlClientWidth: control.clientWidth,
      controlScrollWidth: control.scrollWidth
    };
  });
  assert.ok(
    longestStatusLayout.scrollWidth <= longestStatusLayout.clientWidth &&
      longestStatusLayout.controlScrollWidth <= longestStatusLayout.controlClientWidth,
    `The longest connection and task labels must remain on one line without clipping (${longestStatusLayout.scrollWidth}/${longestStatusLayout.clientWidth}px copy, ${longestStatusLayout.controlScrollWidth}/${longestStatusLayout.controlClientWidth}px control).`
  );

  const nameLimitLayout = await page.evaluate(() => {
    const profile = document.querySelector(".profile-summary").getBoundingClientRect();
    const owner = document.querySelector("#ownerName");
    const pet = document.querySelector("#petName");
    const originalOwner = { value: owner.value, className: owner.className };
    const originalPet = { value: pet.value, className: pet.className };

    const inspect = (element) => {
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        left: bounds.left,
        right: bounds.right,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        whiteSpace: style.whiteSpace,
        fontSize: style.fontSize,
        paddingLeft: style.paddingLeft,
        hasTitle: element.hasAttribute("title")
      };
    };

    owner.value = "诸葛孔明";
    owner.classList.remove("is-condensed");
    owner.removeAttribute("title");
    pet.value = "WWWW";
    pet.classList.remove("is-condensed");
    pet.removeAttribute("title");
    owner.focus();

    return {
      profileRight: profile.right,
      ownerLabelRight: owner.previousElementSibling.getBoundingClientRect().right,
      petLabelRight: pet.previousElementSibling.getBoundingClientRect().right,
      owner: inspect(owner),
      pet: inspect(pet),
      originalOwner,
      originalPet
    };
  });
  await page.screenshot({ path: nameLimitScreenshot, omitBackground: true });
  assert.ok(
    [nameLimitLayout.owner, nameLimitLayout.pet].every(
      (name) =>
        name.right <= nameLimitLayout.profileRight + 0.5 &&
        name.scrollWidth <= name.clientWidth &&
        name.whiteSpace === "nowrap" &&
        !name.hasTitle
    ),
    "Four Chinese or English characters must render in full: " + JSON.stringify(nameLimitLayout)
  );
  assert.equal(nameLimitLayout.owner.fontSize, "10px");
  assert.equal(nameLimitLayout.pet.fontSize, "10px");
  assert.equal(nameLimitLayout.owner.paddingLeft, "4px");
  assert.equal(nameLimitLayout.pet.paddingLeft, "4px");
  assert.ok(
    nameLimitLayout.owner.left >= nameLimitLayout.ownerLabelRight + 4 &&
      nameLimitLayout.pet.left >= nameLimitLayout.petLabelRight + 4,
    "Accepted names must not cover the Chinese field labels."
  );
  await page.evaluate(({ originalOwner, originalPet }) => {
    const owner = document.querySelector("#ownerName");
    const pet = document.querySelector("#petName");
    owner.value = originalOwner.value;
    owner.className = originalOwner.className;
    pet.value = originalPet.value;
    pet.className = originalPet.className;
  }, nameLimitLayout);

  if (motionFrameDirectory) {
    fs.mkdirSync(motionFrameDirectory, { recursive: true });
    const motionCycleMs = await page.evaluate(
      () => window.__olaPanelAnimations.cycleMs
    );
    for (let frameIndex = 0; frameIndex < 48; frameIndex += 1) {
      await page.evaluate((timestampMs) => {
        window.__olaPanelAnimations.renderAt(timestampMs);
      }, (motionCycleMs * frameIndex) / 48);
      await page.screenshot({
        path: path.join(
          motionFrameDirectory,
          `frame_${String(frameIndex).padStart(3, "0")}.png`
        ),
        omitBackground: true
      });
    }
  }
  await page.evaluate(() => window.__olaPanelAnimations.resume());

  assert.equal(await page.locator("#ownerName").getAttribute("maxlength"), "4");
  assert.equal(await page.locator("#petName").getAttribute("maxlength"), "4");
  const originalProfile = await page.evaluate(() => window.petDesktop.stats.getSnapshot());

  try {
    const temporaryOwner = originalProfile.profile.ownerName === "测试" ? "主人" : "测试";
    await page.locator("#ownerName").fill(temporaryOwner);
    await page.locator("#ownerName").press("Enter");
    await page.waitForFunction(
      async (expected) =>
        (await window.petDesktop.stats.getSnapshot()).profile.ownerName === expected &&
        document.querySelector("#ownerName")?.dataset.dirty !== "true",
      temporaryOwner
    );

    const temporaryPet = originalProfile.profile.petName === "团团" ? "Ola" : "团团";
    await page.locator("#petName").fill(temporaryPet);
    await page.locator("#petName").press("Enter");
    await page.waitForFunction(
      async (expected) =>
        (await window.petDesktop.stats.getSnapshot()).profile.petName === expected &&
        document.querySelector("#petName")?.dataset.dirty !== "true",
      temporaryPet
    );
  } finally {
    await page.evaluate(
      (profile) =>
        window.petDesktop.profile.updateNames({
          ownerName: profile.ownerName,
          petName: profile.petName
        }),
      originalProfile.profile
    );
    await page.waitForFunction(
      (profile) =>
        document.querySelector("#ownerName")?.value === profile.ownerName &&
        document.querySelector("#petName")?.value === profile.petName,
      originalProfile.profile
    );
  }

  await page.locator("#avatarButton").click();
  assert.equal(await page.locator("#profileDialog").evaluate((dialog) => dialog.open), true);
  const profileBounds = await page.locator("#profileDialog").boundingBox();
  const profileCloseBounds = await page.locator("#profileCloseButton").boundingBox();
  assert.ok(
    profileBounds &&
      profileBounds.x >= 0 &&
      profileBounds.y >= 0 &&
      profileBounds.x + profileBounds.width <= layout.width &&
      profileBounds.y + profileBounds.height <= layout.height,
    "The compact profile dialog must stay inside the panel window."
  );
  assert.ok(
    profileCloseBounds && profileCloseBounds.width >= 26 && profileCloseBounds.height >= 26,
    "Dialog close buttons must keep their original usable size."
  );
  assert.equal(await page.locator("#profileDialog #ownerName").count(), 0);
  assert.equal(await page.locator("#profileDialog #petName").count(), 0);
  await page.locator("#profileCloseButton").click();

  async function verifyShare(kind) {
    const annual = kind === "annual";
    const share = await waitForPage("share.html");
    await share.locator("#previewStage[aria-busy=false] #sharePreview:visible").waitFor();
    const view = await share.evaluate(() => {
      const image = document.querySelector("#sharePreview");
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const stage = rect("#previewStage");
      const preview = rect("#sharePreview");
      const controls = [...document.querySelectorAll(".share-header button:not([hidden])")];
      return {
        title: document.querySelector("h1").textContent,
        description: image.alt,
        size: [image.naturalWidth, image.naturalHeight],
        width: innerWidth, height: innerHeight,
        workArea: { x: 0, y: 0, width: screen.availWidth, height: screen.availHeight },
        scroll: document.documentElement.scrollWidth > innerWidth ||
          document.documentElement.scrollHeight > innerHeight,
        fits: preview.width >= innerWidth * 0.9 && preview.height >= innerHeight * 0.8 &&
          preview.left >= stage.left && preview.right <= stage.right &&
          preview.top >= stage.top && preview.bottom <= stage.bottom &&
          stage.left >= 0 && stage.right <= innerWidth && stage.bottom <= innerHeight &&
          getComputedStyle(image).objectFit === "contain",
        controls: controls.map(button => {
          const bounds = button.getBoundingClientRect();
          return !button.disabled && bounds.width > 0 && bounds.height > 0 &&
            bounds.left >= 0 && bounds.right <= innerWidth &&
            bounds.top >= 0 && bounds.bottom <= stage.top ? button.id : "clipped";
        })
      };
    });
    const target = annual ? { width: 420, height: 600 } : { width: 780, height: 560 };
    const expected = shareBounds(view.workArea, target);
    checkDimension(view.width, expected.width, kind + " viewport width");
    checkDimension(view.height, expected.height, kind + " viewport height");
    assert.equal(view.title, annual ? "年度总结" : "今日分享图");
    assert.deepEqual(view.size, annual ? [1080, 1440] : [1536, 1024]);
    assert.equal(view.scroll, false);
    assert.ok(view.fits, "Preview must fit its stage: " + JSON.stringify(view));
    assert.deepEqual(view.controls, [
      ...(annual ? ["rulesButton"] : []), "copyButton", "saveButton", "closeButton"
    ]);
    await share.screenshot({ path: path.join(outputDir, kind + "-window.png") });

    if (annual) {
      const displays = await app.evaluate(({ BrowserWindow, screen }) =>
        ["pet.html", "share.html"].map(file => {
          const win = BrowserWindow.getAllWindows().find(w =>
            w.webContents.getURL().endsWith("/" + file)
          );
          return screen.getDisplayMatching(win.getBounds()).id;
        })
      );
      assert.equal(displays[1], displays[0], "Annual share must follow the pet");
      const details = await share.evaluate(() => window.petDesktop.share.getAnnualDetails());
      assert.equal(details.tokenSource, useAccount ? "account" : "local");
      const tier = useAccount ? "资深用户" : "深度玩家";
      assert.ok(view.description.includes(`测试用户，Codex ${tier}认证`));
      if (useAccount) {
        assert.equal(details.usageThroughDate, usageThrough);
        assert.equal(details.throughDate, localDateKey(today));
        assert.equal(details.annualTokens, 530_000_000);
        assert.equal(details.totalTokens, 2_100_000_000);
        assert.match(view.description, /年度 530,000,000 Token，累计 Token 2,100,000,000，年度任务完成 1 次/);
        assert.ok(view.description.includes(`账号用量截至 ${usageThrough}，任务来自本机`));
      } else {
        assert.match(view.description, /年度 2,700,000,000 Token，累计 Token 3,500,000,000，年度任务完成 1 次/);
      }
      await share.locator("#rulesButton").click();
      await share.locator("#rulesDialog[open]").waitFor();
      assert.equal(await share.locator("#rulesTiers tr").count(), 6);
      assert.ok((await share.locator("#rulesTiers tr[aria-current=true]").textContent()).includes(tier));
      await share.keyboard.press("Escape");
      await share.locator("#rulesDialog").waitFor({ state: "hidden" });
    }

    // Only replace the OS endpoints in this isolated process. Exercise real IPC and PNG encoding.
    const file = path.join(temp, kind + ".png");
    await app.evaluate(({ clipboard, dialog }, file) => {
      globalThis.copiedPng = null;
      clipboard.writeImage = image => { globalThis.copiedPng = image.toPNG(); };
      dialog.showSaveDialog = async (_parent, options) => {
        globalThis.suggestedName = process.getBuiltinModule("node:path").basename(options.defaultPath);
        return { canceled: false, filePath: file };
      };
    }, file);
    await share.locator("#copyButton").click();
    await share.getByText("已复制", { exact: true }).waitFor();
    if (!annual) await setDay(3); // Save after midnight, retaining the preview date.
    await share.locator("#saveButton").click();
    await share.getByText("已保存", { exact: true }).waitFor();
    if (!annual) {
      assert.equal(await app.evaluate(() => globalThis.suggestedName), "Ola-Pet-" + year + "-01-02.png");
    }
    const matches = await app.evaluate((_, file) => {
      const fs = process.getBuiltinModule("node:fs");
      return globalThis.copiedPng.equals(fs.readFileSync(file));
    }, file);
    fs.copyFileSync(file, path.join(outputDir, kind + ".png"));
    assert.ok(matches, "Copy and save must export the same PNG");
    console.log(kind + " share passed: " + view.size.join("x") + ", copy/save, layout");
    await Promise.all([share.waitForEvent("close"), share.locator("#closeButton").click()]);
  }

  // Change the clock only in this temporary Electron main process. The
  // renderer remains on the real clock so consulting it would be observable.
  const setDay = (day) => app.evaluate((_, [year, day]) => {
    const realDate = globalThis.originalDate ??= Date;
    globalThis.Date = class extends realDate {
      constructor(...args) {
        super(...(args.length ? args : [year, 0, day, 0, 5]));
      }
    };
  }, [year, day]);

  const owner = page.locator("#ownerName");
  await owner.fill("");
  await page.locator("#shareButton").click();
  await page.waitForFunction(() =>
    document.activeElement === document.querySelector("#ownerName[aria-invalid=true]") &&
    !document.querySelector("#shareButton").disabled
  );
  assert.equal(app.windows().some(w => w.url().endsWith("/share.html")), false);
  assert.equal(await page.evaluate(async () =>
    (await window.petDesktop.stats.getSnapshot()).profile.ownerName), "测试用户");
  assert.ok(await owner.evaluate(input => input.validationMessage.length > 0));

  const message = () => page.evaluate(() => sessionStorage.getItem("ola:last-daily-message"));
  try {
    await setDay(1);
    await page.evaluate(() => window.petDesktop.codex.reconnect());
    await page.waitForFunction(() => document.querySelector("#completedTasks").textContent === "1");
    await setDay(2);
    // No new Codex activity, user interaction or reconnect during the rollover.
    await page.waitForFunction(() =>
      document.querySelector("#completedTasks").textContent === "0" &&
      document.querySelector("#todayTokens").textContent === "0"
    );
    await page.evaluate(() => {
      window.dailyPaint = [];
      const draw = CanvasRenderingContext2D.prototype.fillText;
      window.originalFillText = draw;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        if (this.canvas.width === 1536) window.dailyPaint.push(text);
        return draw.call(this, text, ...args);
      };
    });
    await owner.fill("青竹");
    // A switch between opening the panel and sharing must update the card.
    if (useAccount) setAccount({ summary: { lifetimeTokens: 345_000_000 }, dailyUsageBuckets: [] });
    // Clicking Share also blurs the editor and starts the profile write.
    await page.locator("#shareButton").click();
    await verifyShare("daily");
    const painted = await page.evaluate(() => window.dailyPaint);
    assert.ok(painted.includes(year + "年1月2日"));
    assert.ok(painted.includes("青竹 · 与 Ola 同行"));
    assert.ok(painted.includes("0 次"));
    if (useAccount) {
      assert.ok(painted.includes("3.45亿"), "Daily sharing must query the current account");
      assert.equal(await page.locator("#totalTokens").textContent(), "3.45亿");
    }
    assert.equal(await page.evaluate(async () =>
      (await window.petDesktop.stats.getSnapshot()).profile.ownerName), "青竹");
  } finally {
    await app.evaluate(() => {
      globalThis.Date = globalThis.originalDate ?? Date;
      delete globalThis.originalDate;
    });
    await page.evaluate(() => {
      if (window.originalFillText) CanvasRenderingContext2D.prototype.fillText = window.originalFillText;
      delete window.originalFillText;
      delete window.dailyPaint;
    });
  }
  await owner.fill("测试用户");
  const firstMessage = await message();
  assert.ok(firstMessage);
  await page.locator("#shareButton").click();
  const second = await waitForPage("share.html");
  await second.locator("#sharePreview:visible").waitFor();
  assert.notEqual(await message(), firstMessage, "Consecutive daily cards need distinct messages");
  // Electron can destroy the renderer on keydown before Playwright sends keyup.
  await Promise.all([
    second.waitForEvent("close"),
    second.keyboard.press("Escape").catch(error => {
      if (!second.isClosed()) throw error;
    })
  ]);

  async function refreshPanel() {
    await page.locator("#reconnectButton").click();
    await page.waitForFunction(() => !document.querySelector("#reconnectButton")?.disabled);
    return page.evaluate(() => window.petDesktop.stats.getSnapshot());
  }
  if (useAccount) {
    const beforeFailure = await page.evaluate(() => window.petDesktop.stats.getSnapshot());
    assert.equal(beforeFailure.totalTokens, 345_000_000);
    setAccount(null);
    const offline = await refreshPanel();
    assert.equal(offline.tokenSource, "account");
    assert.equal(offline.totalTokens, null, "Do not fall back to another account or local history");
    assert.equal(offline.todayTokens, beforeFailure.todayTokens);
    assert.equal(offline.totalXp, beforeFailure.totalXp);
    assert.equal(await page.locator("#totalTokens").textContent(), "暂不可用");
    setAccount({ summary: { lifetimeTokens: 0 }, dailyUsageBuckets: [] });
    const empty = await refreshPanel();
    assert.equal(empty.totalTokens, 0, "An official zero is different from missing usage");
    assert.equal(await page.locator("#totalTokens").textContent(), "0");
    // A pending daily share must never replace a newer annual preview.
    const pet = await waitForPage("pet.html");
    const stale = await page.evaluate(() => window.petDesktop.stats.getShareSnapshot());
    setAccount("hang");
    await page.locator("#shareButton").click();
    await page.waitForFunction(() => document.querySelector("#totalTokens").textContent === "查询中…");
    // Allow for a cold Windows executable launch on machines with active antivirus checks.
    for (let i = 0; i < 250 && !fs.existsSync(path.join(temp, "started")); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(fs.existsSync(path.join(temp, "started")));
    setAccount({ summary: { lifetimeTokens: 5_678_000_000 }, dailyUsageBuckets: [] });
    await pet.evaluate(() => window.petDesktop.window.showPetMenu());
    const menu = await waitForPage("pet-menu.html");
    await menu.locator('[data-action="annual-share"]').click();
    const annual = await waitForPage("share.html");
    await annual.locator("#sharePreview:visible").waitFor();
    await page.waitForFunction(() => !document.querySelector("#shareButton").disabled);
    assert.equal(await page.locator("#totalTokens").textContent(), "56.78亿");
    assert.ok(await page.locator("#totalTokens").evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await page.evaluate(revision =>
      window.petDesktop.share.openPreview("", "", revision), stale.shareRevision), false);
    assert.equal(await annual.locator("h1").textContent(), "年度总结");
    await Promise.all([annual.waitForEvent("close"), annual.locator("#closeButton").click()]);
    // Opening the annual card must refresh even when the panel is hidden.
    setAccount(accountUsage);
  } else {
    await refreshPanel();
  }

  // Closing the panel hides its window. A later annual share follows the
  // pet, even when that hidden window still has the old display's bounds.
  await page.evaluate(() => window.petDesktop.panel.close());
  await app.evaluate(({ BrowserWindow, screen }) => {
    const find = file => BrowserWindow.getAllWindows().find(w =>
      w.webContents.getURL().endsWith("/" + file)
    );
    const panel = find("panel.html");
    const pet = find("pet.html");
    if (panel.isVisible()) throw new Error("Expected hidden panel");
    const previous = screen.getDisplayMatching(panel.getBounds());
    const other = screen.getAllDisplays().find(d =>
      d.id !== previous.id && d.workArea.width >= 480 && d.workArea.height >= 480
    );
    if (other) {
      const { x, y, width, height } = other.workArea;
      pet.setPosition(Math.round(x + width / 2 - 90), Math.round(y + height / 2 - 90));
    }
  });
  const pet = await waitForPage("pet.html");
  async function openAnnualShare() {
    await pet.evaluate(() => window.petDesktop.window.showPetMenu());
    const menu = await waitForPage("pet-menu.html");
    await menu.locator('[data-action="annual-share"]').click();
  }
  await openAnnualShare();
  await verifyShare("annual");
  if (useAccount) {
    // A lifetime figure does not prove there is a current-year breakdown.
    setAccount({ summary: { lifetimeTokens: 345_000_000 }, dailyUsageBuckets: [] });
    await openAnnualShare();
    const preview = await waitForPage("share.html");
    await preview.locator("#sharePreview:visible").waitFor();
    const details = await preview.evaluate(() => window.petDesktop.share.getAnnualDetails());
    assert.equal(details.totalTokens, 345_000_000);
    assert.equal(details.annualTokens, null, "Never substitute lifetime or local usage for missing daily buckets");
    assert.equal(details.usageThroughDate, null);
    assert.equal(details.completedTasks, 1);
    assert.match(await preview.locator("#sharePreview").getAttribute("alt"), /常驻伙伴认证/);
    await Promise.all([preview.waitForEvent("close"), preview.locator("#closeButton").click()]);
  }

  // Reconnect while the task stays idle. The pet must see the connection
  // transition, even when the task state hasn't changed.
  const sessions = path.join(codexHome, "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const session = path.join(sessions, "synthetic.jsonl");
  fs.writeFileSync(session, "");
  await pet.evaluate(() => window.petDesktop.codex.reconnect());
  await pet.waitForFunction(() => engine.activeConnectionStatus === "connected" &&
    engine.activeCodexStatus === "idle" && engine.idleRestAt > 0);
  fs.renameSync(session, session + ".old");
  await pet.evaluate(() => window.petDesktop.codex.reconnect());
  await pet.waitForFunction(() => engine.activeConnectionStatus !== "connected");
  fs.writeFileSync(session, "");
  await pet.evaluate(() => window.petDesktop.codex.reconnect());
  await pet.waitForFunction(() => engine.activeConnectionStatus === "connected" &&
    engine.activeCodexStatus === "idle");
  const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + "\n";
  fs.appendFileSync(session,
    line("event_msg", { type: "task_started", turn_id: "test" }) +
    line("response_item", { type: "function_call", name: "exec_command", call_id: "test", arguments: "{}" })
  );
  await pet.evaluate(() => window.petDesktop.codex.reconnect());
  await pet.waitForFunction(() => engine.currentAction.actionId === "typing");
  const sequence = await pet.evaluate(() => engine.pressSequence);
  await pet.mouse.click(90, 90);
  await pet.waitForFunction(before => engine.pressSequence > before &&
    !engine.dragging && engine.currentAction.actionId === "typing", sequence);
  console.log("Pet state passed: idle reconnect and task resumption after click.");

  // Exercise the real monitor and store in the packaged Electron process,
  // including one ID-less completion and a replay of the same turn ID.
  const baseline = await pet.evaluate(() => window.petDesktop.stats.getSnapshot());
  fs.appendFileSync(session,
    line("event_msg", { type: "token_count", info: { total_token_usage: { total_tokens: 100 } } }) +
    line("event_msg", { type: "token_count", info: { total_token_usage: { total_tokens: 150 } } }) +
    line("event_msg", { type: "task_complete" }) +
    line("event_msg", { type: "task_complete", turn_id: "test" })
  );
  const after = await pet.evaluate(() => window.petDesktop.codex.reconnect());
  assert.equal(after.todayTokens, baseline.todayTokens + 50);
  if (useAccount) {
    assert.equal(after.tokenSource, "account");
    assert.equal(after.totalTokens, null, "The hidden pet must not expose a local or cached account total");
  } else {
    assert.equal(after.totalTokens, baseline.totalTokens + 50);
  }
  assert.equal(after.completedTasksToday, baseline.completedTasksToday + 1);
  // Official totals are display-only. The isolated local ledger still records
  // its own 3.5B baseline plus exactly one incremental usage event.
  const db = new DatabaseSync(path.join(profile, "ola-pet.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT total_tokens FROM progress WHERE id = 1").get().total_tokens, 3_500_000_050);
  } finally {
    db.close();
  }
  assert.equal(after.codexStatus, "completed");
  console.log("Electron usage passed: token delta and completion replay.");

  assert.deepEqual(rendererErrors, [], `Renderer errors: ${rendererErrors.join(" | ")}`);
  console.log("Compact panel verification passed (" + (packaged ? "packaged" : "development") + ").");
} finally {
  try {
    await app?.close();
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
