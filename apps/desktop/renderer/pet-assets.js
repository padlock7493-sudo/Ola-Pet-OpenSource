/**
 * 动作资源边界：验证配置并预载完整 PNG 帧。
 * Action asset boundary: validate configuration and preload complete PNG frames.
 */
window.createPetAssets = function createPetAssets({
  engine,
  manifestUrl,
  codexStatusPresentationsUrl,
  codexStatuses,
  offlineConnectionStatus,
  assetSessionVersion,
  getRenderRect
}) {
  function padFrame(index) {
    return String(index).padStart(3, "0");
  }

  async function loadJson(url) {
    const requestUrl = new URL(url, window.location.href);
    requestUrl.searchParams.set("v", assetSessionVersion);
    const response = await fetch(requestUrl, { cache: "no-store" });

    if (!response.ok) {
      throw new Error(`JSON load failed: ${response.status}`);
    }

    return response.json();
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.addEventListener("load", () => resolve(image), { once: true });
      image.addEventListener("error", () => reject(new Error(`Image load failed: ${url}`)), {
        once: true
      });
      image.src = url;
    });
  }

  function resolveAssetFrameUrl(asset, frameIndex) {
    const baseUrl = new URL(manifestUrl, window.location.href);
    const path = asset.path.replace("%03d", padFrame(frameIndex));
    const frameUrl = new URL(path, baseUrl);
    const sourceVersion = asset.sourceStatus || engine.manifest?.manifestId || "asset";
    frameUrl.searchParams.set("v", `${sourceVersion}-${assetSessionVersion}`);
    return frameUrl.href;
  }

  async function loadActionFrames(action) {
    const frames = [];

    for (let frameIndex = 0; frameIndex < action.asset.frames; frameIndex += 1) {
      const image = await loadImage(resolveAssetFrameUrl(action.asset, frameIndex));
      frames.push(image);
    }

    engine.frames.set(action.actionId, frames);
  }

  async function loadActionEffects(action) {
    if (!Array.isArray(action.effects) || !action.effects.length) {
      engine.effectFrames.delete(action.actionId);
      return;
    }

    const effects = [];

    for (const effect of action.effects) {
      if (!effect.asset?.path || !effect.asset.frames) {
        continue;
      }

      const frames = [];

      for (let frameIndex = 0; frameIndex < effect.asset.frames; frameIndex += 1) {
        frames.push(await loadImage(resolveAssetFrameUrl(effect.asset, frameIndex)));
      }

      effects.push({ ...effect, frames });
    }

    if (effects.length) {
      engine.effectFrames.set(action.actionId, effects);
    } else {
      engine.effectFrames.delete(action.actionId);
    }
  }

  function validateManifest(manifest) {
    if (!manifest?.renderer || !Array.isArray(manifest.actions)) {
      throw new Error("Invalid action manifest");
    }

    for (const action of manifest.actions) {
      if (!action.actionId || !action.asset || !action.boxes) {
        throw new Error(`Invalid action entry: ${action.actionId || "unknown"}`);
      }
    }
  }

  function validateCodexStatusPresentations(config) {
    if (config?.schemaVersion !== 1 || !config.mappings || !config.connectionModes) {
      throw new Error("Invalid Codex status presentation config");
    }

    const configuredStatuses = Object.keys(config.mappings).sort();
    const expectedStatuses = [...codexStatuses].sort();
    if (configuredStatuses.join("|") !== expectedStatuses.join("|")) {
      throw new Error("Codex status presentation config must define exactly six statuses");
    }

    for (const status of codexStatuses) {
      const presentation = config.mappings[status];
      if (
        !presentation ||
        typeof presentation.actionId !== "string" ||
        !engine.actions.get(presentation.actionId)
      ) {
        throw new Error(`Invalid Codex status presentation: ${status}`);
      }

      const ambientActionIds = presentation.ambientActionIds || [];
      if (
        !Array.isArray(ambientActionIds) ||
        ambientActionIds.some((actionId) => typeof actionId !== "string" || !engine.actions.get(actionId))
      ) {
        throw new Error(`Invalid Codex ambient action: ${status}`);
      }

      const repeatDelayMsRange = presentation.repeatDelayMsRange;
      if (
        repeatDelayMsRange !== undefined &&
        (!Array.isArray(repeatDelayMsRange) ||
          repeatDelayMsRange.length !== 2 ||
          repeatDelayMsRange.some((value) => !Number.isFinite(Number(value)) || Number(value) < 0) ||
          Number(repeatDelayMsRange[0]) > Number(repeatDelayMsRange[1]))
      ) {
        throw new Error(`Invalid Codex repeat delay: ${status}`);
      }
    }

    if (
      !Number.isFinite(config.mappings.idle.restAfterMs) ||
      config.mappings.idle.restAfterMs <= 0
    ) {
      throw new Error("Invalid Codex long-idle delay");
    }

    const offline = config.connectionModes[offlineConnectionStatus];
    const lieDown = engine.actions.get("lie_down");
    const validRange = (range) =>
      Array.isArray(range) &&
      range.length === 2 &&
      range.every((value) => Number.isFinite(value) && value > 0) &&
      range[0] <= range[1];
    if (
      !offline ||
      offline.actionId !== "idle" ||
      !Array.isArray(offline.ambientActionIds) ||
      offline.ambientActionIds.join("|") !== "blink|lie_down" ||
      !lieDown?.holdLastFrame ||
      !validRange(offline.awakeMsRange) ||
        !validRange(offline.activityDelayMsRange) ||
        !Array.isArray(offline.restActivityIds) ||
        offline.restActivityIds.length !== 2 ||
        new Set(offline.restActivityIds).size !== 2 ||
        offline.restActivityIds.some((actionId) => !["walk", "roll"].includes(actionId)) ||
      !validRange(offline.napMsRange) ||
      !Array.isArray(offline.sleepFrameIndexes) ||
      !offline.sleepFrameIndexes.length ||
      offline.sleepFrameIndexes.some(
        (index) => !Number.isInteger(index) || index < 0 || index >= lieDown.asset.frames
      ) ||
      !Number.isFinite(offline.sleepFrameDurationMs) ||
      offline.sleepFrameDurationMs <= 0
    ) {
      throw new Error("Invalid Codex not-running cycle");
    }
  }

  async function loadManifestAndFrames() {
    const [manifest, codexStatusPresentationConfig] = await Promise.all([
      loadJson(manifestUrl),
      loadJson(codexStatusPresentationsUrl)
    ]);
    validateManifest(manifest);
    engine.manifest = manifest;
    engine.actions = new Map(manifest.actions.map((action) => [action.actionId, action]));
    validateCodexStatusPresentations(codexStatusPresentationConfig);
    engine.codexStatusPresentations = new Map(
      [
        ...Object.entries(codexStatusPresentationConfig.mappings),
        [offlineConnectionStatus, codexStatusPresentationConfig.connectionModes[offlineConnectionStatus]]
      ]
    );
    engine.renderRect = getRenderRect(manifest);

    await Promise.all(
      manifest.actions.map(async (action) => {
        await loadActionFrames(action);
        await loadActionEffects(action);
      })
    );
  }

  return { loadManifestAndFrames, validateManifest, validateCodexStatusPresentations };
};
