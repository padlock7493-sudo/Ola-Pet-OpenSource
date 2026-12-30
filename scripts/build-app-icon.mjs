/** Build the macOS app icon from the approved V1 idle frame without redrawing it. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(
  projectRoot,
  "apps/desktop/renderer/assets/characters/giant_panda/v1/actions/idle/frame_000.png"
);
const outputPath = path.join(projectRoot, "apps/desktop/assets/ola-pet.icns");
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ola-pet-icon-"));
const iconsetPath = path.join(temporaryRoot, "ola-pet.iconset");

const sizes = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024]
];

try {
  fs.mkdirSync(iconsetPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  for (const [name, size] of sizes) {
    execFileSync("sips", ["-z", String(size), String(size), sourcePath, "--out", path.join(iconsetPath, name)], {
      stdio: "ignore"
    });
  }
  execFileSync("iconutil", ["-c", "icns", "-o", outputPath, iconsetPath]);
  console.log(`Built app icon from approved V1 idle frame: ${outputPath}`);
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
