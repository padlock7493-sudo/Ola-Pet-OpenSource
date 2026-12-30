/**
 * Platform allowlist packaging: runtime code, approved assets, and licenses only.
 */
import { packager } from "@electron/packager";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const packageJson = JSON.parse(
  fs.readFileSync(path.join(projectRoot, "package.json"), "utf8")
);

const releaseDir = path.join(projectRoot, "release");
const productName = "Ola Pet";
const appBundleId = "com.olapet.desktop";
const platform = process.argv[2] ?? "darwin";
if (!["darwin", "win32"].includes(platform)) {
  throw new Error(`Unsupported packaging platform: ${platform}`);
}
const arch = process.arch;
const iconPath = path.join(projectRoot, `apps/desktop/assets/ola-pet.${platform === "win32" ? "ico" : "icns"}`);

// Electron Packager does not consult .gitignore. List the files we actually
// ship so a capture next to the artwork, even if renamed, stays on this PC.
const renderer = "apps/desktop/renderer";
const panda = renderer + "/assets/characters/giant_panda/v1";
const lock = JSON.parse(fs.readFileSync(path.join(projectRoot, panda, "asset-lock.json"), "utf8"));
const keepExact = new Set([
  "package.json", "LICENSE", "NOTICE", "apps/desktop/assets/" + path.basename(iconPath),
  "docs/licenses/ASSETS_AND_LICENSES.md", "docs/licenses/LUCIDE_LICENSE.txt",
  renderer + "/config/codex_status_presentations.json",
  ...["bamboo-cluster-organic-v4.png", "daily-paper-celadon.png", "default-avatar-lie-down.png",
    "ola-at-scholar-desk-v2.png"].map(name => renderer + "/assets/panel/" + name),
  renderer + "/assets/icons/ola-tray.png",
  panda + "/asset-lock.json", ...Object.keys(lock.files).map(name => panda + "/" + name),
  ...fs.globSync([
    "apps/desktop/dist/{electron-main,preload}/*.js",
    renderer + "/*.{html,css,js}",
    renderer + "/assets/icons/*.svg"
  ], { cwd: projectRoot }).map(relative => relative.split(path.sep).join("/"))
]);
const keepDirectories = new Set();
for (const file of keepExact) {
  if (path.isAbsolute(file) || file.split("/").includes("..")) throw new Error("Invalid resource path");
  for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) {
    keepDirectories.add(dir);
  }
}
const nativeModules = platform === "win32"
  ? ["node_modules/koffi", "node_modules/@koromix/koffi-win32-" + arch] : [];
if (nativeModules.length) {
  keepDirectories.add("node_modules");
  keepDirectories.add("node_modules/@koromix");
}

function shouldIgnore(filePath) {
  const relative = filePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!relative || keepExact.has(relative) || keepDirectories.has(relative)) return false;
  if (nativeModules.some(dir => relative === dir || relative.startsWith(dir + "/"))) {
    const name = path.posix.basename(relative);
    return /^(?:\.codex|\.DS_Store|\.env(?:\..*)?|auth\.json|profile|Backups|Thumbs\.db|ehthumbs\.db|Desktop\.ini)$/i.test(name)
      || /\.(?:png|gif|jpe?g|webp|sqlite(?:-.*)?|log|dmp|jsonl(?:\.zst)?|pfx|p12|p8|pem|key)$/i.test(name);
  }
  return true;
}

fs.mkdirSync(releaseDir, { recursive: true });

const paths = await packager({
  dir: projectRoot,
  out: releaseDir,
  name: productName,
  executableName: productName,
  appBundleId,
  icon: iconPath,
  appCategoryType: "public.app-category.productivity",
  appVersion: packageJson.version,
  buildVersion: packageJson.version,
  platform,
  arch,
  ...(process.env.ELECTRON_ZIP_DIR ? { electronZipDir: path.resolve(process.env.ELECTRON_ZIP_DIR) } : {}),
  overwrite: true,
  asar: false,
  prune: true,
  quiet: false,
  ignore: shouldIgnore
});

for (const outputPath of paths) {
  if (platform === "win32") {
    fs.writeFileSync(path.join(outputPath, "使用说明.txt"), [
      "Ola Pet " + packageJson.version + " · Windows " + arch + " 便携测试版（未签名）",
      "",
      "完整解压文件夹，双击 Ola Pet.exe。无需另外安装 Node.js。",
      "双击熊猫开关统计面板。按住再拖动。右键熊猫或托盘图标可查看年度总结。",
      "若找不到熊猫或开启了点击穿透，可从托盘菜单恢复显示、关闭穿透或退出。",
      "",
      "账号累计和称号取自当前登录的 Codex 个人资料。年度 Token 按官方每日明细汇总，明细可能延迟。",
      "打开面板、重新检测和生成分享时会通过本机 Codex 联网查询。切换账号后点「重新检测」。",
      "未登录、接口缺少数据或查询失败时，账号用量可能暂不可用。今日 Token、任务完成数和经验来自本机。",
      "分享前请检查图片中的头像、称呼和用量。Ola 不保存登录凭证，不上传对话或分享图。",
      "",
      "资料保存在 %APPDATA%\\Ola Pet。升级前请从托盘退出并备份资料目录，再完整解压新版。",
      "默认读取 %USERPROFILE%\\.codex。可用 CODEX_HOME 指定数据目录，OLA_CODEX_CLI 指定可信的 codex.exe 绝对路径。",
      "Ola Pet 的许可见 resources\\app 下的 LICENSE、NOTICE 和 docs\\licenses。请保留随包提供的第三方许可。",
      ""
    ].join("\r\n"), "utf8");
  }
  console.log(`Packaged ${platform}-${arch}: ${outputPath}`);
}
