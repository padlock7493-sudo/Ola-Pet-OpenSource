/** 验证资源模块的加载顺序和配置边界。 / Verify asset loading and configuration boundaries. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const renderer = path.join(root, "apps", "desktop", "renderer");
const html = fs.readFileSync(path.join(renderer, "pet.html"), "utf8");
const assetsSource = fs.readFileSync(path.join(renderer, "pet-assets.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(
  path.join(renderer, "assets", "characters", "giant_panda", "v1", "action_manifest.json"),
  "utf8"
));
const config = JSON.parse(fs.readFileSync(
  path.join(renderer, "config", "codex_status_presentations.json"),
  "utf8"
));
assert.ok(html.indexOf("pet-assets.js") < html.indexOf("pet.js"));
assert.ok(html.indexOf("pet-timeline.js") < html.indexOf("pet.js"));

const imageUrls = [];
class FakeImage {
  addEventListener(kind, callback) {
    if (kind === "load") this.onLoad = callback;
  }
  set src(url) {
    imageUrls.push(url);
    queueMicrotask(() => this.onLoad());
  }
}

const context = {
  window: { location: { href: "file:///ola-pet/pet.html" } },
  URL,
  Image: FakeImage,
  fetch: async (url, options) => {
    assert.equal(options.cache, "no-store");
    return {
      ok: true,
      json: async () => url.pathname.endsWith("action_manifest.json") ? manifest : config
    };
  }
};
vm.runInNewContext(assetsSource, context);
const engine = {
  manifest: null,
  actions: new Map(),
  frames: new Map(),
  effectFrames: new Map(),
  codexStatusPresentations: new Map()
};
const assets = context.window.createPetAssets({
  engine,
  manifestUrl: "./assets/characters/giant_panda/v1/action_manifest.json",
  codexStatusPresentationsUrl: "./config/codex_status_presentations.json",
  codexStatuses: ["idle", "thinking", "working", "waiting", "completed", "failed"],
  offlineConnectionStatus: "not_running",
  assetSessionVersion: "test",
  getRenderRect: () => ({ x: 0, y: 0, width: 128, height: 128, scale: 0.5 })
});

assert.throws(() => assets.validateManifest({}), /Invalid action manifest/);
assert.throws(
  () => assets.validateManifest({ renderer: {}, actions: [{ actionId: "broken" }] }),
  /Invalid action entry/
);
await assets.loadManifestAndFrames();
assert.equal(engine.actions.size, manifest.actions.length);
assert.equal(engine.frames.size, manifest.actions.length);
assert.equal(engine.codexStatusPresentations.size, 7);
for (const action of manifest.actions) {
  assert.equal(engine.frames.get(action.actionId).length, action.asset.frames);
}
assert.equal(imageUrls.length, manifest.actions.reduce((total, action) =>
  total + action.asset.frames + (action.effects || []).reduce(
    (effectTotal, effect) => effectTotal + (effect.asset?.frames || 0), 0
  ), 0));
assert.ok(imageUrls.every((url) => url.includes("v=") && url.startsWith("file:///ola-pet/")));
assert.throws(
  () => assets.validateCodexStatusPresentations({ ...config, mappings: {} }),
  /exactly six statuses/
);
console.log("Pet assets verification passed: V1 frame loading and status config are intact.");
