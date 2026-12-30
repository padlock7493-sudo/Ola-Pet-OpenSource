/**
 * 分享图片边界：限制面板捕获来源，并校验分享 PNG 尺寸。
 * Share-image boundary: restrict panel capture and validate PNG dimensions.
 */
import { nativeImage, type BrowserWindow, type WebContents } from "electron";

const shareImageSize = { width: 1080, height: 582 };

export function decodeShareCard(dataUrl: unknown, titleCard = false) {
  if (
    typeof dataUrl !== "string" ||
    !dataUrl.startsWith("data:image/png;base64,")
  ) {
    throw new Error("Invalid share image");
  }

  const bytes = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > 12 * 1024 * 1024) {
    throw new Error("Share image size is invalid");
  }

  const image = nativeImage.createFromBuffer(bytes);
  const size = image.getSize();
  if (
    image.isEmpty() ||
    !(titleCard
      ? size.width === 1080 && size.height === 1440
      : (size.width === shareImageSize.width && size.height === shareImageSize.height) ||
        (size.width === 1536 && size.height === 1024))
  ) {
    throw new Error("Share image dimensions are invalid");
  }

  return image;
}

export async function capturePanelShareCard(
  sender: WebContents,
  panelWindow: BrowserWindow | null
): Promise<string> {
  // 仅统计面板可触发屏幕捕获，其他 Renderer 不能借用此 IPC。
  // Only the stats panel may capture its contents through this IPC.
  if (
    !panelWindow ||
    panelWindow.isDestroyed() ||
    sender.isDestroyed() ||
    sender.id !== panelWindow.webContents.id
  ) {
    throw new Error("Share capture is only available from the stats panel");
  }

  const panelImage = await sender.capturePage();
  if (panelImage.isEmpty()) {
    throw new Error("Panel capture failed");
  }

  const shareImage = panelImage.resize({
    width: shareImageSize.width,
    height: shareImageSize.height,
    quality: "best"
  });
  const dataUrl = shareImage.toDataURL();
  decodeShareCard(dataUrl);
  return dataUrl;
}
