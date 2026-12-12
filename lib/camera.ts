import type { Rect } from "@/lib/canvasLayout";

export type Camera = {
  x: number;
  y: number;
  scale: number;
};

const MIN_SCALE = 0.2;
const MAX_SCALE = 3.2;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Zoom keeping the world point under (sx, sy) screen coords fixed. */
export function zoomAt(
  camera: Camera,
  screenX: number,
  screenY: number,
  nextScale: number,
): Camera {
  const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
  const worldX = (screenX - camera.x) / camera.scale;
  const worldY = (screenY - camera.y) / camera.scale;
  return {
    scale,
    x: screenX - worldX * scale,
    y: screenY - worldY * scale,
  };
}

/** Camera that fits `rect` inside the viewport with padding. */
export function fitRect(
  rect: Rect,
  viewportWidth: number,
  viewportHeight: number,
  padding = 64,
  scaleFactor = 1,
): Camera {
  const availW = Math.max(1, viewportWidth - padding * 2);
  const availH = Math.max(1, viewportHeight - padding * 2);
  const scale = clamp(
    Math.min(availW / rect.width, availH / rect.height) * scaleFactor,
    MIN_SCALE,
    MAX_SCALE,
  );
  const x = viewportWidth / 2 - (rect.x + rect.width / 2) * scale;
  const y = viewportHeight / 2 - (rect.y + rect.height / 2) * scale;
  return { x, y, scale };
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Depth relative to the nearest work runs from 1 at the front to -1 at the
 * back. The Ring's closer spacing needs a narrower band of full color.
 */
export function depthOpacity(depth: number, view: "ring" | "orb", hover: number): number {
  const distance = clamp((1 - depth) / 2, 0, 1);
  // Blend a narrow highlight with a gentler gradient around the sides.
  const falloff = view === "ring" ? 24 : 7;
  const weight = (1 - distance) * (0.25 + 0.75 / (1 + falloff * distance));
  let opacity = lerp(0.35, 1, weight);
  // The Orb's far hemisphere shows through the gaps between front pieces.
  if (view === "orb" && depth < 0) {
    opacity = lerp(0.05, opacity, Math.max(0, 1 + depth) ** 3);
  }
  return lerp(opacity, 1, hover);
}

/** Start responding on the first frame and settle with zero velocity. */
export function easeCameraMove(t: number): number {
  return t + t * t * (1 - t);
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
