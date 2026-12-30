/** Verify a local Apple Silicon build without launching it or opening a user profile. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defaultSanitizePackageJson } from "@electron/packager";

const root = path.resolve(import.meta.dirname, "..");
const bundle = path.resolve(process.argv[2] ?? path.join(root, "release/Ola Pet-darwin-arm64/Ola Pet.app"));
const contents = path.join(bundle, "Contents");
const resources = path.join(contents, "Resources");
const app = path.join(resources, "app");
const readJSON = file => JSON.parse(fs.readFileSync(file, "utf8"));
const pkg = readJSON(path.join(root, "package.json"));
const info = JSON.parse(execFileSync("/usr/bin/plutil", [
  "-convert", "json", "-o", "-", path.join(contents, "Info.plist")
], { encoding: "utf8" }));
for (const [key, expected] of Object.entries({
  CFBundleIdentifier: "com.olapet.desktop",
  CFBundleExecutable: pkg.productName,
  CFBundleDisplayName: pkg.productName,
  CFBundleShortVersionString: pkg.version,
  CFBundleVersion: pkg.version
})) assert.equal(info[key], expected, `Incorrect ${key}`);

// The app's own version is independent from its embedded Chromium runtime.
const electronVersion = readJSON(path.join(root, "package-lock.json")).packages["node_modules/electron"].version;
const frameworkInfo = path.join(contents, "Frameworks/Electron Framework.framework/Resources/Info.plist");
assert.equal(execFileSync("/usr/bin/plutil", [
  "-extract", "CFBundleVersion", "raw", frameworkInfo
], { encoding: "utf8" }).trim(), electronVersion, "Packaged Electron differs from package-lock.json");
const executable = path.join(contents, "MacOS", info.CFBundleExecutable);
fs.accessSync(executable, fs.constants.X_OK);
assert.equal(execFileSync("/usr/bin/lipo", ["-archs", executable], { encoding: "utf8" }).trim(), "arm64");
assert.ok(!fs.existsSync(path.join(resources, "app.asar")), "Unexpected app.asar alongside the app directory");
const icon = "apps/desktop/assets/ola-pet.icns";
function compare(relative, target = path.join(app, relative)) {
  assert.ok(fs.readFileSync(path.join(root, relative)).equals(fs.readFileSync(target)), `Stale or changed: ${relative}`);
}
compare(icon, path.join(resources, info.CFBundleIconFile));

// Match the whole runtime tree, including the lock and each of its files.
// The frozen-action check separately validates the source hashes and PNG format.
const panda = "apps/desktop/renderer/assets/characters/giant_panda/v1";
const lock = readJSON(path.join(root, panda, "asset-lock.json"));
const expected = new Set([
  "package.json", "LICENSE", "NOTICE", icon, pkg.main, `${panda}/asset-lock.json`,
  "docs/licenses/ASSETS_AND_LICENSES.md", "docs/licenses/LUCIDE_LICENSE.txt",
  ...Object.keys(lock.files).map(name => `${panda}/${name}`),
  ...fs.globSync([
    "apps/desktop/dist/{electron-main,preload}/*.js",
    "apps/desktop/renderer/*.{html,css,js}",
    "apps/desktop/renderer/config/*.json",
    "apps/desktop/renderer/assets/icons/*.{svg,png}",
    "apps/desktop/renderer/assets/panel/*.png"
  ], { cwd: root })
]);
const directories = new Set();
for (const file of expected) {
  assert.ok(!path.isAbsolute(file) && !file.split("/").includes(".."), "Expected a project-relative path");
  for (let dir = path.dirname(file); dir !== "."; dir = path.dirname(dir)) directories.add(dir);
}
for (const entry of fs.readdirSync(app, { recursive: true, withFileTypes: true })) {
  const name = path.relative(app, path.join(entry.parentPath, entry.name));
  assert.ok(entry.isDirectory() ? directories.has(name) : entry.isFile() && expected.has(name),
    `Unexpected entry in macOS package: ${name}`);
}
for (const name of expected) if (name !== "package.json") compare(name);
const packaged = readJSON(path.join(app, "package.json"));
const metadata = defaultSanitizePackageJson({ ...pkg });
// Packager may retain the Windows-only dependency declaration, never the module.
if (!packaged.dependencies) delete metadata.dependencies;
assert.deepEqual(packaged, metadata, "Packaged app metadata differs from the current project");
console.log(`Verified ${pkg.productName} ${pkg.version} (arm64, Electron ${electronVersion}), icon, licenses and ${expected.size} app files.`);
