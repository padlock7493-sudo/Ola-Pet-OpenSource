/**
 * 纯窗口几何计算。屏幕选择和窗口副作用由 Main 管理。
 * Pure window geometry; Main owns display selection and window side effects.
 */
export type WindowBounds = { x: number; y: number; width: number; height: number };
export type WindowSize = { width: number; height: number };
export type PetEdge = "left" | "right";

export function petMenuBounds(workArea: WindowBounds, pet: WindowBounds, cursor: { x: number; y: number }, size: WindowSize): WindowBounds {
  const gap = 6;
  const right = workArea.x + workArea.width;
  const bottom = workArea.y + workArea.height;
  const leftOfPet = pet.x - gap - size.width;
  const rightOfPet = pet.x + pet.width + gap;
  const abovePet = pet.y - gap - size.height;
  const belowPet = pet.y + pet.height + gap;
  const clamp = (value: number, start: number, end: number) => Math.max(start, Math.min(value, end));
  const y = clamp(cursor.y - 16, workArea.y, bottom - size.height);
  if (leftOfPet >= workArea.x) return { ...size, x: leftOfPet, y };
  if (rightOfPet + size.width <= right) return { ...size, x: rightOfPet, y };

  const x = clamp(cursor.x - size.width / 2, workArea.x, right - size.width);
  if (abovePet >= workArea.y) return { ...size, x, y: abovePet };
  if (belowPet + size.height <= bottom) return { ...size, x, y: belowPet };
  return { ...size, x, y };
}

export function joinedDisplayEdges(bounds: WindowBounds, displays: WindowBounds[], center: { x: number; y: number }) {
  const contains = (x: number, y: number) => displays.some((display) =>
    x >= display.x && x < display.x + display.width && y >= display.y && y < display.y + display.height
  );
  return {
    left: contains(bounds.x - 1, center.y),
    right: contains(bounds.x + bounds.width, center.y),
    top: contains(center.x, bounds.y - 1),
    bottom: contains(center.x, bounds.y + bounds.height)
  };
}

export function dragWorkArea(workArea: WindowBounds, bounds: WindowBounds, joined: ReturnType<typeof joinedDisplayEdges>, size: WindowSize): WindowBounds {
  // Let the center reach the seam before the next display takes over.
  const x = joined.left ? bounds.x - Math.ceil(size.width / 2) : workArea.x;
  const y = joined.top ? bounds.y - Math.ceil(size.height / 2) : workArea.y;
  const right = joined.right ? bounds.x + bounds.width + Math.ceil(size.width / 2) : workArea.x + workArea.width;
  const bottom = joined.bottom ? bounds.y + bounds.height + Math.ceil(size.height / 2) : workArea.y + workArea.height;
  return { x, y, width: right - x, height: bottom - y };
}

export function initialPetBounds(
  workArea: WindowBounds,
  petSize: WindowSize,
  safeMargin: number
): WindowBounds {
  return {
    width: petSize.width,
    height: petSize.height,
    x: workArea.x + workArea.width - petSize.width - safeMargin,
    y: workArea.y + workArea.height - petSize.height - safeMargin
  };
}

export function clampPetPosition(
  x: number,
  y: number,
  workArea: WindowBounds,
  petSize: WindowSize
): { x: number; y: number } {
  return {
    x: Math.min(
      workArea.x + workArea.width - petSize.width,
      Math.max(workArea.x, Math.round(x))
    ),
    y: Math.min(
      workArea.y + workArea.height - petSize.height,
      Math.max(workArea.y, Math.round(y))
    )
  };
}

export function clampVisibleWindowWidth(value: unknown, petWidth: number): number {
  const fallback = 116;

  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(petWidth, Math.max(40, Math.round(value)));
}

export function dockedPetBounds(
  current: WindowBounds,
  workArea: WindowBounds,
  edge: PetEdge,
  visibleWindowCssPx: number,
  petSize: WindowSize
): WindowBounds {
  // visibleWindowCssPx 是实际留在屏幕内的宽度，不是距边缘的偏移量。
  // This is the width left on screen, not an offset measured from the edge.
  const x = edge === "left"
    ? workArea.x - (petSize.width - visibleWindowCssPx)
    : workArea.x + workArea.width - visibleWindowCssPx;
  const y = Math.min(
    workArea.y + workArea.height - petSize.height,
    Math.max(workArea.y, Math.round(current.y))
  );

  return { ...current, width: petSize.width, height: petSize.height, x, y };
}

export function petEdgeIntent(
  bounds: WindowBounds,
  workArea: WindowBounds,
  edgeIntentThresholdPx: number
): { eligible: boolean; edge: PetEdge | null } {
  const leftDistance = Math.abs(bounds.x - workArea.x);
  const rightDistance = Math.abs(bounds.x + bounds.width - (workArea.x + workArea.width));
  const nearLeft = leftDistance <= edgeIntentThresholdPx;
  const nearRight = rightDistance <= edgeIntentThresholdPx;

  if (!nearLeft && !nearRight) {
    return { eligible: false, edge: null };
  }

  return {
    eligible: true,
    edge: nearRight && (!nearLeft || rightDistance < leftDistance) ? "right" : "left"
  };
}

export function panelBounds(
  workArea: WindowBounds,
  panelSize: WindowSize,
  safeMargin: number,
  petBounds: WindowBounds | undefined
): WindowBounds {
  // 保持原始纵横比例，并兼顾小屏工作区与四分之一屏幕面积限制。
  // Preserve aspect ratio while respecting the work area and quarter-screen area cap.
  const availableWidth = Math.max(1, workArea.width - safeMargin * 2);
  const availableHeight = Math.max(1, workArea.height - safeMargin * 2);
  const areaScale = Math.sqrt(
    (workArea.width * workArea.height * 0.25) /
      (panelSize.width * panelSize.height)
  );
  const panelScale = Math.min(
    1,
    availableWidth / panelSize.width,
    availableHeight / panelSize.height,
    areaScale
  );
  const width = Math.max(1, Math.floor(panelSize.width * panelScale));
  const height = Math.max(1, Math.floor(panelSize.height * panelScale));
  const rightAlignedX = workArea.x + workArea.width - width - safeMargin;
  const leftOfPetX = petBounds ? petBounds.x - width - 12 : rightAlignedX;
  const x = leftOfPetX >= workArea.x + safeMargin ? leftOfPetX : rightAlignedX;

  return {
    width,
    height,
    x: Math.round(x),
    y: Math.round(workArea.y + workArea.height - height - safeMargin)
  };
}

export function shareBounds(workArea: WindowBounds, shareSize: WindowSize): WindowBounds {
  const width = Math.min(shareSize.width, Math.max(560, workArea.width - 48));
  const height = Math.min(shareSize.height, Math.max(400, workArea.height - 48));

  return {
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2)
  };
}
