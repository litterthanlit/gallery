import { fitRect, type Camera } from "@/lib/camera";
import type { Rect } from "@/lib/canvasLayout";
import {
  homePoint,
  itemsInRect,
  nearestPlacement,
  overviewScale,
  type FieldItem,
  type FieldLayout,
} from "@/lib/fieldLayout";
import type { Viewport } from "@/lib/transitionTypes";

export function viewRect(camera: Camera, viewport: Viewport, overscan = 0): Rect {
  const width = viewport.width / camera.scale;
  const height = viewport.height / camera.scale;
  return {
    x: -camera.x / camera.scale - width * overscan,
    y: -camera.y / camera.scale - height * overscan,
    width: width * (1 + overscan * 2),
    height: height * (1 + overscan * 2),
  };
}

export function centered(x: number, y: number, scale: number, viewport: Viewport): Camera {
  return {
    scale,
    x: viewport.width / 2 - x * scale,
    y: viewport.height / 2 - y * scale,
  };
}

export function focusCamera(item: FieldItem, viewport: Viewport): Camera {
  const { width, height } = viewport;
  const compact = width < 640;
  const camera = fitRect(
    { x: item.x, y: item.y, width: item.displayWidth, height: item.displayHeight },
    width,
    height,
    compact ? 24 : 56,
    compact ? 0.92 : 0.58,
  );
  // Keep the caption and gallery controls clear in short mobile viewports.
  const scale = Math.min(
    camera.scale,
    (width * 0.84) / item.displayWidth,
    (height * 0.58) / item.displayHeight,
  );
  const target = centered(
    item.x + item.displayWidth / 2,
    item.y + item.displayHeight / 2,
    scale,
    viewport,
  );
  target.y -= 18;
  return target;
}

export function initialField(layout: FieldLayout, size: Viewport, requestedWork: string | null) {
  const home = homePoint(size.width);
  const item = requestedWork ? nearestPlacement(layout, requestedWork, home.x, home.y) : null;
  const camera = item
    ? focusCamera(item, size)
    : centered(home.x, home.y, overviewScale(size.width), size);
  return { item, camera, window: fieldWindow(layout, camera, size) };
}

type FieldWindow = { bounds: Rect; items: FieldItem[] };

/** Keep a guard band for the stage's 8% edge bleed. Refill only when
 * approaching an edge or after zooming far enough to shed offscreen tiles. */
export function fieldWindow(
  layout: FieldLayout,
  camera: Camera,
  size: Viewport,
  current?: FieldWindow,
): FieldWindow {
  if (current) {
    const { bounds } = current;
    const visible = viewRect(camera, size, 0.12);
    if (
      bounds.width <= visible.width * 2 &&
      bounds.height <= visible.height * 2 &&
      visible.x >= bounds.x &&
      visible.y >= bounds.y &&
      visible.x + visible.width <= bounds.x + bounds.width &&
      visible.y + visible.height <= bounds.y + bounds.height
    )
      return current;
  }
  const bounds = viewRect(camera, size, 0.35);
  return { bounds, items: itemsInRect(layout, bounds) };
}
