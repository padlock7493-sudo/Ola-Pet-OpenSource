/**
 * 个人资料边界：校验名字并管理用户主动选择的本地头像。
 * Profile boundary: validate names and manage user-selected local avatars.
 */
import { app, dialog, nativeImage, type BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { AppStore } from "./store.js";

const avatarRelativePath = "profile/avatar.png";

function avatarFilePath(): string {
  return path.join(app.getPath("userData"), avatarRelativePath);
}

export function normalizeProfileName(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label}格式无效`);
  }

  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`${label}不能为空`);
  }
  if (
    !/^[\p{Script=Han}A-Za-z '\u2019-]+$/u.test(normalized) ||
    !/[\p{Script=Han}A-Za-z]/u.test(normalized)
  ) {
    throw new Error(`${label}仅支持中英文、空格、连字符和撇号`);
  }

  // 按 Unicode 字符计数，避免将合法汉字与英文按不同单位限制。
  // Count Unicode characters so Chinese and Latin names share one limit.
  if (Array.from(normalized).length > 4) {
    throw new Error(`${label}最多 4 个字符`);
  }

  return normalized;
}

export function getAvatarDataUrl(store: AppStore): string | null {
  if (!store.getProfile().avatar_asset) {
    return null;
  }

  const imagePath = avatarFilePath();
  if (!fs.existsSync(imagePath)) {
    return null;
  }

  const image = nativeImage.createFromPath(imagePath);
  return image.isEmpty() ? null : image.toDataURL();
}

export async function chooseAvatar(
  parentWindow: BrowserWindow | null,
  store: AppStore
): Promise<boolean> {
  const options: Electron.OpenDialogOptions = {
    title: "选择用户头像",
    properties: ["openFile"],
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }]
  };
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options);

  if (result.canceled || !result.filePaths[0]) {
    return false;
  }

  const sourcePath = result.filePaths[0];
  const stat = fs.statSync(sourcePath);
  if (!stat.isFile() || stat.size > 10 * 1024 * 1024) {
    throw new Error("头像文件不能超过 10MB");
  }

  const source = nativeImage.createFromPath(sourcePath);
  if (source.isEmpty()) {
    throw new Error("无法读取这张图片");
  }

  // 中心裁成正方形后才持久化；不保留用户原图路径。
  // Persist a centered square copy, never the source path.
  const sourceSize = source.getSize();
  const side = Math.min(sourceSize.width, sourceSize.height);
  const cropped = source.crop({
    x: Math.floor((sourceSize.width - side) / 2),
    y: Math.floor((sourceSize.height - side) / 2),
    width: side,
    height: side
  });
  const normalized = cropped.resize({ width: 512, height: 512, quality: "best" });
  const outputPath = avatarFilePath();
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, normalized.toPNG());
  store.setAvatarAsset(avatarRelativePath);
  return true;
}

export function resetAvatar(store: AppStore): void {
  fs.rmSync(avatarFilePath(), { force: true });
  store.setAvatarAsset(null);
}
