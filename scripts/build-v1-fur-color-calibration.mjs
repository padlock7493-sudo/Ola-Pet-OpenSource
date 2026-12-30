/**
 * Build a lossless, geometry-preserving fur-color calibration candidate.
 * The PNG codec keeps RGBA pixels explicit so alpha and non-target pixels can be verified exactly.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultSourceRoot = path.join(
  projectRoot,
  "apps/desktop/renderer/assets/characters/giant_panda/v1"
);
const defaultOutputRoot = path.join(projectRoot, "tmp/v1-fur-color-calibration-candidate");
const defaultReportPath = path.join(projectRoot, "tmp/v1-fur-color-calibration-report.json");
const calibrationId = "warm-ivory-fur-v1";
const targetWhite = [250, 243, 237];
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const calibrationByAction = {
  idle: { source: [249, 243, 235], target: targetWhite, mode: "standard" },
  blink: { source: [249, 243, 235], target: targetWhite, mode: "standard" },
  walk: { source: [249, 241, 233], target: targetWhite, mode: "standard" },
  edge_peek: { source: [247, 238, 229], target: targetWhite, mode: "standard" },
  pick_up: { source: [251, 243, 241], target: [249, 243, 235], mode: "pick-up-neutral" },
  roll: { source: [251, 243, 232], target: targetWhite, mode: "standard" },
  lie_down: { source: [251, 243, 238], target: targetWhite, mode: "standard" },
  reminder: { source: [250, 242, 234], target: targetWhite, mode: "standard" }
};

function parseArguments(argv) {
  const options = {
    sourceRoot: defaultSourceRoot,
    outputRoot: defaultOutputRoot,
    reportPath: defaultReportPath,
    apply: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--apply") {
      options.apply = true;
      continue;
    }
    if (["--source", "--output", "--report"].includes(argument)) {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`${argument} requires a path.`);
      }
      index += 1;
      const resolved = path.resolve(projectRoot, value);
      if (argument === "--source") options.sourceRoot = resolved;
      if (argument === "--output") options.outputRoot = resolved;
      if (argument === "--report") options.reportPath = resolved;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  return options;
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function smoothstep(edge0, edge1, value) {
  const position = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return position * position * (3 - 2 * position);
}

function luminance(red, green, blue) {
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function paethPredictor(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  if (aboveDistance <= upperLeftDistance) return above;
  return upperLeft;
}

function decodePng(buffer) {
  if (!buffer.subarray(0, pngSignature.length).equals(pngSignature)) {
    throw new Error("Invalid PNG signature.");
  }

  const chunks = [];
  const idatParts = [];
  let offset = pngSignature.length;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = Buffer.from(buffer.subarray(offset + 8, offset + 8 + length));
    chunks.push({ type, data });
    if (type === "IDAT") idatParts.push(data);
    offset += 12 + length;
    if (type === "IEND") break;
  }

  const ihdr = chunks.find((chunk) => chunk.type === "IHDR")?.data;
  if (!ihdr || ihdr.length !== 13) throw new Error("Missing PNG IHDR.");
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const interlace = ihdr[12];
  if (width !== 256 || height !== 256 || bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(
      `Expected non-interlaced 256x256 8-bit RGBA PNG, got ${width}x${height}, ` +
        `depth ${bitDepth}, color type ${colorType}, interlace ${interlace}.`
    );
  }

  const bytesPerPixel = 4;
  const stride = width * bytesPerPixel;
  const filtered = zlib.inflateSync(Buffer.concat(idatParts));
  if (filtered.length !== (stride + 1) * height) {
    throw new Error("Unexpected PNG scanline length.");
  }

  const pixels = Buffer.alloc(width * height * bytesPerPixel);
  let sourceOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = filtered[sourceOffset];
    sourceOffset += 1;
    const rowOffset = y * stride;
    const previousRowOffset = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const encoded = filtered[sourceOffset];
      sourceOffset += 1;
      const left = x >= bytesPerPixel ? pixels[rowOffset + x - bytesPerPixel] : 0;
      const above = y > 0 ? pixels[previousRowOffset + x] : 0;
      const upperLeft = y > 0 && x >= bytesPerPixel
        ? pixels[previousRowOffset + x - bytesPerPixel]
        : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = Math.floor((left + above) / 2);
      else if (filter === 4) predictor = paethPredictor(left, above, upperLeft);
      else if (filter !== 0) throw new Error(`Unsupported PNG filter ${filter}.`);
      pixels[rowOffset + x] = (encoded + predictor) & 0xff;
    }
  }

  return { width, height, pixels, chunks };
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const value of buffer) {
    crc = crcTable[(crc ^ value) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  typeBuffer.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length);
  return result;
}

function filterRow(row, previousRow, filterType, bytesPerPixel) {
  const filtered = Buffer.alloc(row.length);
  let score = 0;
  for (let index = 0; index < row.length; index += 1) {
    const left = index >= bytesPerPixel ? row[index - bytesPerPixel] : 0;
    const above = previousRow ? previousRow[index] : 0;
    const upperLeft = previousRow && index >= bytesPerPixel
      ? previousRow[index - bytesPerPixel]
      : 0;
    let predictor = 0;
    if (filterType === 1) predictor = left;
    else if (filterType === 2) predictor = above;
    else if (filterType === 3) predictor = Math.floor((left + above) / 2);
    else if (filterType === 4) predictor = paethPredictor(left, above, upperLeft);
    const value = (row[index] - predictor + 256) & 0xff;
    filtered[index] = value;
    score += Math.min(value, 256 - value);
  }
  return { filterType, filtered, score };
}

function encodePng(image) {
  const bytesPerPixel = 4;
  const stride = image.width * bytesPerPixel;
  const scanlines = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y += 1) {
    const row = image.pixels.subarray(y * stride, (y + 1) * stride);
    const previousRow = y > 0
      ? image.pixels.subarray((y - 1) * stride, y * stride)
      : null;
    let best = null;
    for (let filterType = 0; filterType <= 4; filterType += 1) {
      const candidate = filterRow(row, previousRow, filterType, bytesPerPixel);
      if (!best || candidate.score < best.score) best = candidate;
    }
    const outputOffset = y * (stride + 1);
    scanlines[outputOffset] = best.filterType;
    best.filtered.copy(scanlines, outputOffset + 1);
  }

  const compressed = zlib.deflateSync(scanlines, { level: 9 });
  const output = [pngSignature];
  let wroteImageData = false;
  for (const chunk of image.chunks) {
    if (chunk.type === "IDAT") {
      if (!wroteImageData) {
        output.push(makeChunk("IDAT", compressed));
        wroteImageData = true;
      }
      continue;
    }
    if (chunk.type === "IEND" && !wroteImageData) {
      output.push(makeChunk("IDAT", compressed));
      wroteImageData = true;
    }
    output.push(makeChunk(chunk.type, chunk.data));
  }
  return Buffer.concat(output);
}

function calibrateStandard(sourcePixels, settings) {
  const output = Buffer.from(sourcePixels);
  const shift = settings.target.map((value, index) => value - settings.source[index]);
  for (let index = 0; index < output.length; index += 4) {
    const alpha = sourcePixels[index + 3];
    if (alpha === 0) continue;
    const red = sourcePixels[index];
    const green = sourcePixels[index + 1];
    const blue = sourcePixels[index + 2];
    const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
    const light = luminance(red, green, blue);
    const neutralWeight = Math.max(0, Math.min(1, 1 - chroma / 52));
    const lightWeight = smoothstep(125, 208, light);
    const alphaWeight = smoothstep(72, 224, alpha);
    const weight = neutralWeight * lightWeight * alphaWeight;
    if (weight <= 0.01) continue;
    output[index] = clampByte(red + shift[0] * weight);
    output[index + 1] = clampByte(green + shift[1] * weight);
    output[index + 2] = clampByte(blue + shift[2] * weight);
  }
  return output;
}

function neutralizePickUpWhiteFur(sourcePixels) {
  const output = Buffer.from(sourcePixels);
  for (let index = 0; index < output.length; index += 4) {
    const alpha = sourcePixels[index + 3];
    if (alpha === 0) continue;
    const red = sourcePixels[index];
    const green = sourcePixels[index + 1];
    const blue = sourcePixels[index + 2];
    const chroma = Math.max(red, green, blue) - Math.min(red, green, blue);
    const light = luminance(red, green, blue);
    const pinkEvidence = Math.min(
      smoothstep(10, 18, red - green),
      smoothstep(0, 4, blue - green)
    );
    const lightFurEvidence = smoothstep(145, 185, light);
    const furWeight =
      (1 - smoothstep(36, 80, chroma)) *
      smoothstep(82, 120, light) *
      smoothstep(72, 224, alpha) *
      Math.max(pinkEvidence, lightFurEvidence);
    if (furWeight <= 0.01) continue;

    const midtoneLift =
      4.2 * smoothstep(105, 150, light) * (1 - smoothstep(205, 245, light));
    const calibratedGreen = green + midtoneLift;
    const desiredRedGreen =
      5 + 4 * smoothstep(100, 180, light) - 2.5 * smoothstep(210, 250, light);
    const desiredBlueGreen = -3 - 4.5 * smoothstep(100, 180, light);
    const calibratedRed = calibratedGreen + desiredRedGreen;
    const calibratedBlue = calibratedGreen + desiredBlueGreen;

    output[index] = clampByte(red + (calibratedRed - red) * furWeight);
    output[index + 1] = clampByte(green + (calibratedGreen - green) * furWeight);
    output[index + 2] = clampByte(blue + (calibratedBlue - blue) * furWeight);
  }
  return output;
}

function calibratePixels(sourcePixels, settings) {
  if (settings.mode === "pick-up-neutral") {
    return neutralizePickUpWhiteFur(sourcePixels);
  }
  return calibrateStandard(sourcePixels, settings);
}

function emptyHistogram() {
  return Array.from({ length: 3 }, () => new Uint32Array(256));
}

function addToHistogram(histogram, red, green, blue) {
  histogram[0][red] += 1;
  histogram[1][green] += 1;
  histogram[2][blue] += 1;
}

function histogramMedian(channel) {
  const count = channel.reduce((sum, value) => sum + value, 0);
  const midpoint = Math.floor(count / 2);
  let seen = 0;
  for (let value = 0; value < channel.length; value += 1) {
    seen += channel[value];
    if (seen > midpoint) return value;
  }
  return 0;
}

function histogramRgb(histogram) {
  return histogram.map(histogramMedian);
}

function rgbHex(rgb) {
  return `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function createActionStats(actionId) {
  return {
    actionId,
    frameCount: 0,
    changedPixels: 0,
    alphaChanges: 0,
    fullyTransparentRgbChanges: 0,
    protectedDarkNeutralChanges: 0,
    beforeHistogram: emptyHistogram(),
    afterHistogram: emptyHistogram()
  };
}

function comparePixels(source, output, stats) {
  for (let index = 0; index < source.length; index += 4) {
    const sourceAlpha = source[index + 3];
    const outputAlpha = output[index + 3];
    if (sourceAlpha !== outputAlpha) stats.alphaChanges += 1;
    const changed =
      source[index] !== output[index] ||
      source[index + 1] !== output[index + 1] ||
      source[index + 2] !== output[index + 2];
    if (changed) stats.changedPixels += 1;
    if (changed && sourceAlpha === 0) stats.fullyTransparentRgbChanges += 1;

    const sourceLight = luminance(source[index], source[index + 1], source[index + 2]);
    const sourceChroma =
      Math.max(source[index], source[index + 1], source[index + 2]) -
      Math.min(source[index], source[index + 1], source[index + 2]);
    if (changed && sourceLight < 125 && sourceChroma <= 6) {
      stats.protectedDarkNeutralChanges += 1;
    }

    if (sourceAlpha >= 224 && sourceLight >= 150 && sourceChroma <= 55) {
      addToHistogram(
        stats.beforeHistogram,
        source[index],
        source[index + 1],
        source[index + 2]
      );
      addToHistogram(
        stats.afterHistogram,
        output[index],
        output[index + 1],
        output[index + 2]
      );
    }
  }
}

async function collectFrameRecords(sourceRoot, manifest) {
  const records = [];
  const groups = new Map();
  for (const action of manifest.actions) {
    const actionId = action.actionId;
    for (let index = 0; index < action.asset.frames; index += 1) {
      const relativePath = `actions/${actionId}/frame_${String(index).padStart(3, "0")}.png`;
      const absolutePath = path.join(sourceRoot, relativePath);
      const fileBuffer = await fs.readFile(absolutePath);
      const hash = sha256(fileBuffer);
      const record = { actionId, index, relativePath, absolutePath, hash };
      records.push(record);
      const group = groups.get(hash) ?? [];
      group.push(record);
      groups.set(hash, group);
    }
  }
  return { records, groups };
}

function canonicalPolicy(record, groups) {
  const group = groups.get(record.hash) ?? [record];
  if (group.some((item) => item.actionId === "idle")) return "idle";
  return record.actionId;
}

async function updateManifestForApply(sourceRoot) {
  const manifestPath = path.join(sourceRoot, "action_manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.assetVersion = "1.0.5";
  manifest.lockedAt = "2026-08-24";
  manifest.visualCalibration = {
    calibrationId,
    targetWhite: rgbHex(targetWhite),
    approvedReference: "docs/design/ola-pet-fur-color-calibration-v2.png",
    method: "fixed-per-action luminance-aware RGB calibration",
    appliedAt: "2026-08-24",
    preserves: ["geometry", "alpha", "dark-fur", "motion", "effects"]
  };
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const manifestPath = path.join(options.sourceRoot, "action_manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (manifest.visualCalibration?.calibrationId === calibrationId) {
    throw new Error(
      "The selected source is already color-calibrated. Use the pre-calibration backup as --source."
    );
  }
  const actionIds = manifest.actions.map((action) => action.actionId);
  const missingSettings = actionIds.filter((actionId) => !calibrationByAction[actionId]);
  if (missingSettings.length) {
    throw new Error(`Missing calibration settings for: ${missingSettings.join(", ")}`);
  }

  await fs.rm(options.outputRoot, { recursive: true, force: true });
  await fs.mkdir(path.dirname(options.outputRoot), { recursive: true });
  await fs.cp(options.sourceRoot, options.outputRoot, { recursive: true });

  const { records, groups } = await collectFrameRecords(options.sourceRoot, manifest);
  const statsByAction = new Map(
    actionIds.map((actionId) => [actionId, createActionStats(actionId)])
  );
  const outputHashByRecord = new Map();

  for (const record of records) {
    const policyAction = canonicalPolicy(record, groups);
    const settings = calibrationByAction[policyAction];
    const sourceBuffer = await fs.readFile(record.absolutePath);
    const sourceImage = decodePng(sourceBuffer);
    const outputPixels = calibratePixels(sourceImage.pixels, settings);
    const outputBuffer = encodePng({ ...sourceImage, pixels: outputPixels });
    const roundTrip = decodePng(outputBuffer);
    if (!roundTrip.pixels.equals(outputPixels)) {
      throw new Error(`PNG round-trip mismatch: ${record.relativePath}`);
    }

    const stats = statsByAction.get(record.actionId);
    stats.frameCount += 1;
    comparePixels(sourceImage.pixels, roundTrip.pixels, stats);
    const outputPath = path.join(options.outputRoot, record.relativePath);
    await fs.writeFile(outputPath, outputBuffer);
    outputHashByRecord.set(record, sha256(outputBuffer));
  }

  const sharedFrameGroups = [...groups.values()]
    .filter((group) => new Set(group.map((record) => record.actionId)).size > 1)
    .map((group) => ({
      frames: group.map((record) => record.relativePath),
      outputHashes: [...new Set(group.map((record) => outputHashByRecord.get(record)))]
    }));
  const sharedFrameDivergences = sharedFrameGroups.filter(
    (group) => group.outputHashes.length !== 1
  );

  const actionReports = [...statsByAction.values()].map((stats) => {
    const before = histogramRgb(stats.beforeHistogram);
    const after = histogramRgb(stats.afterHistogram);
    return {
      actionId: stats.actionId,
      frameCount: stats.frameCount,
      changedPixels: stats.changedPixels,
      alphaChanges: stats.alphaChanges,
      fullyTransparentRgbChanges: stats.fullyTransparentRgbChanges,
      protectedDarkNeutralChanges: stats.protectedDarkNeutralChanges,
      sampledWhiteMedianBefore: rgbHex(before),
      sampledWhiteMedianAfter: rgbHex(after)
    };
  });

  const invariants = {
    roleFrameCount: records.length,
    alphaChanges: actionReports.reduce((sum, action) => sum + action.alphaChanges, 0),
    fullyTransparentRgbChanges: actionReports.reduce(
      (sum, action) => sum + action.fullyTransparentRgbChanges,
      0
    ),
    protectedDarkNeutralChanges: actionReports.reduce(
      (sum, action) => sum + action.protectedDarkNeutralChanges,
      0
    ),
    sharedFrameDivergences: sharedFrameDivergences.length
  };
  if (
    invariants.roleFrameCount !== 188 ||
    invariants.alphaChanges !== 0 ||
    invariants.fullyTransparentRgbChanges !== 0 ||
    invariants.protectedDarkNeutralChanges !== 0 ||
    invariants.sharedFrameDivergences !== 0
  ) {
    throw new Error(`Calibration invariant failed: ${JSON.stringify(invariants)}`);
  }

  if (options.apply) {
    if (path.resolve(options.sourceRoot) !== path.resolve(defaultSourceRoot)) {
      throw new Error("--apply is allowed only when the source is the runtime V1 asset root.");
    }
    const backupRoot = path.join(
      projectRoot,
      `tmp/v1-fur-color-calibration-backup-${manifest.assetVersion}`
    );
    try {
      await fs.access(backupRoot);
    } catch {
      await fs.cp(options.sourceRoot, backupRoot, { recursive: true });
    }
    for (const record of records) {
      await fs.copyFile(
        path.join(options.outputRoot, record.relativePath),
        path.join(options.sourceRoot, record.relativePath)
      );
    }
    await updateManifestForApply(options.sourceRoot);
  }

  const report = {
    calibrationId,
    status: options.apply ? "applied-awaiting-asset-lock-refresh" : "candidate-only",
    sourceRoot: path.relative(projectRoot, options.sourceRoot),
    outputRoot: path.relative(projectRoot, options.outputRoot),
    targetWhite: rgbHex(targetWhite),
    invariants,
    sharedFrameGroups,
    actions: actionReports
  };
  await fs.mkdir(path.dirname(options.reportPath), { recursive: true });
  await fs.writeFile(options.reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
}

await main();
