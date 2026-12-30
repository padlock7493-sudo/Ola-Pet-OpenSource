const bambooCanvas = document.getElementById("bambooAnimation");
const deskCanvas = document.getElementById("deskAnimation");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const BAMBOO_SIZE = { width: 256, height: 384 };
const DESK_SIZE = { width: 304, height: 254 };
const DESK_CYCLE_MS = 5600;
const TARGET_FRAME_INTERVAL_MS = 1000 / 30;
const BAMBOO_WRITING_TEXT = "Ola";

let bambooImage = null;
let deskImage = null;
let animationFrameId = 0;
let lastFrameAt = Number.NEGATIVE_INFINITY;
let debugPaused = false;
let isReady = false;

const debugController = {
  ready: false,
  cycleMs: DESK_CYCLE_MS,
  writingText: BAMBOO_WRITING_TEXT,
  renderAt: () => {},
  pause: () => {},
  resume: () => {},
  setBambooSource: async () => {}
};

window.__olaPanelAnimations = debugController;

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.addEventListener("load", () => resolve(image), { once: true });
    image.addEventListener("error", reject, { once: true });
    image.src = source;
  });
}

function clamp(value, minimum = 0, maximum = 1) {
  return Math.min(maximum, Math.max(minimum, value));
}

function smoothstep(value) {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
}

function gaussian(x, y, centerX, centerY, radiusX, radiusY) {
  const normalizedX = (x - centerX) / radiusX;
  const normalizedY = (y - centerY) / radiusY;
  return Math.exp(-(normalizedX * normalizedX + normalizedY * normalizedY) * 1.7);
}

function getContext(canvas) {
  const context = canvas.getContext("2d", { alpha: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return context;
}

// 根部固定，越接近叶尖位移越大。 / Keep the root fixed and increase motion toward the leaves.
function drawBambooFrame(timestampMs) {
  const context = getContext(bambooCanvas);
  const { width, height } = BAMBOO_SIZE;
  const sourceWidth = bambooImage.naturalWidth;
  const sourceHeight = bambooImage.naturalHeight;
  const time = timestampMs / 1000;
  const breeze =
    Math.sin((time * Math.PI * 2) / 6.4) * 8.2 +
    Math.sin((time * Math.PI * 2) / 3.7 + 0.8) * 2;
  const destinationSliceHeight = 4;

  context.clearRect(0, 0, width, height);

  for (let destinationY = 0; destinationY < height; destinationY += destinationSliceHeight) {
    const destinationHeight = Math.min(destinationSliceHeight, height - destinationY);
    const sourceY = (destinationY / height) * sourceHeight;
    const sourceSliceHeight = Math.min(
      sourceHeight - sourceY,
      (destinationHeight / height) * sourceHeight + 2
    );
    const heightFromRoot = 1 - (destinationY + destinationHeight / 2) / height;
    const bendWeight = Math.pow(clamp(heightFromRoot), 1.75);
    const horizontalOffset = breeze * bendWeight;
    const verticalOffset = Math.abs(breeze) * 0.08 * bendWeight;

    context.drawImage(
      bambooImage,
      0,
      sourceY,
      sourceWidth,
      sourceSliceHeight,
      horizontalOffset,
      destinationY + verticalOffset,
      width,
      destinationHeight + 1
    );
  }
}

function writingMotion(timestampMs) {
  const phase = ((timestampMs % DESK_CYCLE_MS) + DESK_CYCLE_MS) % DESK_CYCLE_MS / DESK_CYCLE_MS;
  const strokePhase = (phase * 3) % 1;
  const strokeTravel = 0.5 - Math.cos(strokePhase * Math.PI * 2) / 2;
  const writingStrength = 1;
  const strokeX = (strokeTravel * 2 - 1) * 3.8;
  const strokeY = 1.15 + Math.sin(strokePhase * Math.PI) * 0.75;
  const breathing = Math.sin(phase * Math.PI * 2) * 0.45;
  const inkProgress = phase < 0.78 ? smoothstep(phase / 0.78) : 1;
  const inkFade = phase < 0.82 ? 1 : 1 - smoothstep((phase - 0.82) / 0.18);

  return {
    phase,
    writingStrength,
    strokeX,
    strokeY,
    breathing,
    inkProgress,
    inkFade
  };
}

// 网格位移只作用在头和执笔前爪，书案保持静止。 / Warp only the head and writing paw; keep the desk still.
function drawDeskBase(context, motion) {
  const { width, height } = DESK_SIZE;
  const columns = 19;
  const rows = 16;
  const destinationCellWidth = width / columns;
  const destinationCellHeight = height / rows;
  const sourceCellWidth = deskImage.naturalWidth / columns;
  const sourceCellHeight = deskImage.naturalHeight / rows;

  context.clearRect(0, 0, width, height);

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const normalizedX = (column + 0.5) / columns;
      const normalizedY = (row + 0.5) / rows;
      const headWeight = gaussian(normalizedX, normalizedY, 0.56, 0.28, 0.25, 0.25);
      const pawWeight = gaussian(normalizedX, normalizedY, 0.68, 0.5, 0.15, 0.16);
      const bodyWeight = gaussian(normalizedX, normalizedY, 0.56, 0.45, 0.3, 0.22);
      const horizontalOffset =
        motion.strokeX * pawWeight +
        Math.sin(motion.phase * Math.PI * 2) * 0.16 * headWeight +
        motion.writingStrength * 0.35 * headWeight;
      const verticalOffset =
        motion.breathing * headWeight +
        motion.strokeY * pawWeight +
        motion.writingStrength * 1.35 * headWeight +
        motion.writingStrength * 0.35 * bodyWeight;
      const sourceX = column * sourceCellWidth;
      const sourceY = row * sourceCellHeight;
      const destinationX = column * destinationCellWidth + horizontalOffset;
      const destinationY = row * destinationCellHeight + verticalOffset;
      const sourceWidth = Math.min(
        sourceCellWidth + 2,
        deskImage.naturalWidth - sourceX
      );
      const sourceHeight = Math.min(
        sourceCellHeight + 2,
        deskImage.naturalHeight - sourceY
      );

      context.drawImage(
        deskImage,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        destinationX,
        destinationY,
        destinationCellWidth + 1.1,
        destinationCellHeight + 1.1
      );
    }
  }
}

// 墨字只落在竹简区域，并在每轮书写结束时自然淡出。 / Keep ink on the bamboo slips and fade it between writing rounds.
function drawBambooWriting(context, motion) {
  if (motion.inkProgress <= 0 || motion.inkFade <= 0) {
    return;
  }

  const textCenterX = 171;
  const textCenterY = 158;
  const textBaselineY = 7;

  context.save();
  context.translate(textCenterX, textCenterY);
  context.rotate(Math.PI);
  context.font = '700 22px "Kaiti SC", "STKaiti", "KaiTi", serif';
  const textWidth = context.measureText(BAMBOO_WRITING_TEXT).width;
  const textX = -textWidth / 2;
  const revealedWidth = textWidth * motion.inkProgress;

  context.beginPath();
  context.rect(textX, -16, revealedWidth, 27);
  context.clip();
  context.globalAlpha = 0.82 * motion.inkFade;
  context.fillStyle = "#24160f";
  context.textBaseline = "alphabetic";
  context.shadowColor = "rgba(36, 22, 15, 0.25)";
  context.shadowBlur = 0.7;
  context.fillText(BAMBOO_WRITING_TEXT, textX, textBaselineY);
  context.restore();
}

function drawWritingBrush(context, motion) {
  if (motion.writingStrength <= 0.01) {
    return;
  }

  const { width, height } = DESK_SIZE;
  const brushSource = {
    x: 1060,
    y: 386,
    width: 68,
    height: 182
  };
  const brushWidth = 14;
  const brushHeight = 46;
  const centerX = width * 0.615 + motion.strokeX * 1.25;
  const centerY = height * 0.555 + motion.strokeY * 0.35;

  context.save();
  context.globalAlpha = smoothstep(motion.writingStrength);
  context.translate(centerX, centerY);
  context.rotate(Math.PI + 0.1 + motion.strokeX * 0.018);
  context.drawImage(
    deskImage,
    brushSource.x,
    brushSource.y,
    brushSource.width,
    brushSource.height,
    -brushWidth / 2,
    -brushHeight / 2,
    brushWidth,
    brushHeight
  );
  context.restore();
}

function drawDeskFrame(timestampMs) {
  const context = getContext(deskCanvas);
  const motion = writingMotion(timestampMs);
  drawDeskBase(context, motion);
  drawBambooWriting(context, motion);
  drawWritingBrush(context, motion);
}

function renderAt(timestampMs) {
  if (!isReady) {
    return;
  }
  drawBambooFrame(timestampMs);
  drawDeskFrame(timestampMs);
}

function stopLoop() {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = 0;
  }
}

function tick(timestampMs) {
  if (timestampMs - lastFrameAt >= TARGET_FRAME_INTERVAL_MS) {
    renderAt(timestampMs);
    lastFrameAt = timestampMs;
  }
  animationFrameId = requestAnimationFrame(tick);
}

function syncLoop() {
  stopLoop();
  if (
    !isReady ||
    debugPaused ||
    reducedMotion.matches ||
    document.visibilityState === "hidden"
  ) {
    return;
  }
  lastFrameAt = Number.NEGATIVE_INFINITY;
  animationFrameId = requestAnimationFrame(tick);
}

export async function startPanelDecorationAnimations() {
  if (!bambooCanvas || !deskCanvas) {
    return;
  }

  [bambooImage, deskImage] = await Promise.all([
    loadImage("./assets/panel/bamboo-cluster-organic-v4.png"),
    loadImage("./assets/panel/ola-at-scholar-desk-v2.png")
  ]);

  isReady = true;
  renderAt(0);
  bambooCanvas.classList.add("is-ready");
  deskCanvas.classList.add("is-ready");
  bambooCanvas.dataset.animationReady = "true";
  deskCanvas.dataset.animationReady = "true";

  Object.assign(debugController, {
    ready: true,
    renderAt,
    pause() {
      debugPaused = true;
      stopLoop();
    },
    resume() {
      debugPaused = false;
      syncLoop();
    },
    async setBambooSource(source) {
      bambooImage = await loadImage(source);
      renderAt(0);
    }
  });

  reducedMotion.addEventListener("change", syncLoop);
  document.addEventListener("visibilitychange", syncLoop);
  window.addEventListener("pagehide", stopLoop, { once: true });
  syncLoop();
}
