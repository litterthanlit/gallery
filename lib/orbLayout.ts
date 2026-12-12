import type { Work } from "@/data/works";
import type { NavDirection } from "@/lib/canvasLayout";

/** One placement of a work on the orb. Works repeat so the orb reads full. */
export type OrbTile = Work & {
  key: string;
  /** Point on the surface. */
  x: number;
  y: number;
  z: number;
  /** CSS `rotateY(lon) rotateX(lat)` turns the tile to lie flat on the surface at (x, y, z). */
  lon: number;
  lat: number;
  /** Resting size (pre-perspective) on the surface. */
  tileWidth: number;
  /** Size (pre-perspective) that fills the frame when focused. */
  focusWidth: number;
  aspect: number;
  /** Largest on-screen CSS width at rest (front, hovered) — for image `sizes`. */
  tileSizePx: number;
  /** On-screen CSS width when focused — for image `sizes`. */
  focusSizePx: number;
};

export const ORB_PERSPECTIVE = 1500;

/** Aim for roughly this many tiles, rounded up to whole catalog passes. */
const TILE_TARGET = 48;

export function orbRadius(viewportWidth: number, viewportHeight: number): number {
  // Fit a circle between the controls or just inside the edges of a phone.
  // Invert the perspective magnification at the silhouette, leaving headroom
  // for zoom and the arc between open works.
  const gutter = Math.min(viewportHeight / 4, 64 + Math.min(48, viewportHeight * 0.0375));
  const projected = Math.min(viewportWidth * 0.48, viewportHeight / 2 - gutter);
  return Math.min(ORB_PERSPECTIVE * 0.45, projected / Math.hypot(1, projected / ORB_PERSPECTIVE));
}

export function focusDolly(radius: number): number {
  return radius * 0.12;
}

/** How far an open piece floats off the surface, clear of its neighbours. */
export function focusRise(radius: number): number {
  return radius * 0.25;
}

/** Perspective magnification at depth `z` (toward camera is positive). */
export function perspectiveScale(z: number, perspective = ORB_PERSPECTIVE): number {
  return perspective / Math.max(40, perspective - z);
}

function tileCount(catalogSize: number): number {
  if (catalogSize === 0) return 0;
  return Math.max(catalogSize, Math.ceil(TILE_TARGET / catalogSize) * catalogSize);
}

/**
 * Pick which work each slot shows so copies of the same piece land as
 * far apart as possible. Greedy, deterministic, O(n²) — fine for a few dozen.
 */
function assignWorks(
  points: { x: number; y: number; z: number }[],
  catalog: Work[],
): Work[] {
  const perWork = points.length / catalog.length;
  const used = catalog.map(() => [] as number[]);
  return points.map((point, slot) => {
    let bestIndex = 0;
    let bestScore = -Infinity;
    catalog.forEach((_, workIndex) => {
      const placedSlots = used[workIndex]!;
      if (placedSlots.length >= perWork) return;
      let nearest = 4;
      for (const other of placedSlots) {
        const q = points[other]!;
        nearest = Math.min(
          nearest,
          (point.x - q.x) ** 2 + (point.y - q.y) ** 2 + (point.z - q.z) ** 2,
        );
      }
      // Prefer the farthest-from-its-copies work; break ties toward fewer uses
      // and then catalog order so the layout is stable.
      const score = nearest - placedSlots.length * 0.01 - workIndex * 1e-6;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = workIndex;
      }
    });
    used[bestIndex]!.push(slot);
    return catalog[bestIndex]!;
  });
}

/**
 * Stagger prints in latitude bands on a unit sphere. Allocate each band a
 * share of the catalog proportional to its circumference. Rounding cumulative
 * totals keeps the exact number of slots even as works are added or removed.
 */
function sphereSlots(count: number) {
  const rows = Math.round(Math.sqrt(count));
  const step = Math.PI / (rows + 0.5);
  const latitudes = Array.from({ length: rows }, (_, i) => ((rows - 1) / 2 - i) * step);
  const total = latitudes.reduce((sum, lat) => sum + Math.cos(lat), 0);
  let allocated = 0;
  let weight = 0;
  return latitudes.flatMap((lat, row) => {
    const ring = Math.cos(lat);
    weight += ring;
    const end = Math.round(count * weight / total);
    const size = end - allocated;
    allocated = end;
    // The poleward edge is narrower than the middle of a band. Fit the
    // print there, including a gap for the slight enlargement on hover.
    const edge = Math.cos(Math.abs(lat) + step / 2);
    const width = 2 * Math.atan(edge * Math.tan(Math.PI / size)) * 0.8;
    const height = step * 0.88;
    // Pair the hemispheres so repeat prints can sit exactly opposite.
    const offset = Math.min(row, rows - 1 - row) % 2 === 0 ? 0.5 : 0;
    return Array.from({ length: size }, (_, i) => {
      const lon = (lat < 0 ? Math.PI : 0) - (i + offset) * 2 * Math.PI / size;
      return {
        x: ring * Math.sin(lon),
        y: -Math.sin(lat),
        z: ring * Math.cos(lon),
        lat, lon, width, height,
      };
    });
  });
}

export function placeOnOrb(
  catalog: Work[],
  radius: number,
  viewportWidth: number,
  viewportHeight: number,
): OrbTile[] {
  const count = tileCount(catalog.length);
  if (count === 0) return [];
  const slots = sphereSlots(count);
  const assigned = assignWorks(slots, catalog);
  const restScale = perspectiveScale(radius) * 1.1;
  const frontScale = perspectiveScale(radius + focusRise(radius) + focusDolly(radius));
  const compact = viewportWidth < 640;
  const maxW = viewportWidth * (compact ? 0.84 : 0.6);
  const maxH = viewportHeight * (compact ? 0.56 : 0.62);

  const seen = new Map<string, number>();
  return slots.map((slot, index) => {
    const work = assigned[index]!;
    const copy = seen.get(work.id) ?? 0;
    seen.set(work.id, copy + 1);
    const aspect = work.width / work.height;
    const tileWidth = radius * Math.min(slot.width, slot.height * aspect);
    const focusWidth = Math.min(maxW, maxH * aspect) / frontScale;
    return {
      ...work,
      key: `${work.id}~${copy}`,
      x: radius * slot.x,
      y: radius * slot.y,
      z: radius * slot.z,
      lon: slot.lon,
      lat: slot.lat,
      tileWidth,
      focusWidth,
      aspect,
      // Round up to steps so a resize doesn't re-pick images for tiny changes.
      tileSizePx: Math.ceil((tileWidth * restScale) / 16) * 16,
      focusSizePx: Math.ceil((focusWidth * frontScale) / 32) * 32,
    };
  });
}

/** Match CSS `rotateX(pitch) rotateY(yaw)` (yaw first, then pitch). */
export function rotatePoint(
  x: number,
  y: number,
  z: number,
  pitch: number,
  yaw: number,
): { x: number; y: number; z: number } {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = x * cosY + z * sinY;
  const z1 = -x * sinY + z * cosY;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  return {
    x: x1,
    y: y * cosP - z1 * sinP,
    z: y * sinP + z1 * cosP,
  };
}

export function rotationToFront(
  x: number,
  y: number,
  z: number,
): { pitch: number; yaw: number } {
  return {
    yaw: -Math.atan2(x, z),
    pitch: Math.atan2(y, Math.hypot(x, z)),
  };
}

export function lerpAngle(from: number, to: number, t: number): number {
  let diff = to - from;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return from + diff * t;
}

export function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/** Front-most tile — the natural target for Enter in overview. */
export function frontTile(
  tiles: OrbTile[],
  pitch: number,
  yaw: number,
): OrbTile | null {
  let best: OrbTile | null = null;
  let bestZ = -Infinity;
  for (const tile of tiles) {
    const { z } = rotatePoint(tile.x, tile.y, tile.z, pitch, yaw);
    if (z > bestZ) {
      bestZ = z;
      best = tile;
    }
  }
  return best;
}

/**
 * Nearest visible tile in a compass direction using post-rotation X/Y. Skips
 * other copies of the current work so a hop always lands on a new piece.
 */
export function findOrbNeighbor(
  tiles: OrbTile[],
  fromKey: string,
  direction: NavDirection,
  pitch: number,
  yaw: number,
): OrbTile | null {
  const from = tiles.find((tile) => tile.key === fromKey);
  if (!from) return null;
  const origin = rotatePoint(from.x, from.y, from.z, pitch, yaw);

  let best: OrbTile | null = null;
  let bestScore = Infinity;

  for (const candidate of tiles) {
    if (candidate.id === from.id) continue;
    const point = rotatePoint(candidate.x, candidate.y, candidate.z, pitch, yaw);
    if (point.z < 0) continue;
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;

    let along = 0;
    let across = 0;
    switch (direction) {
      case "right":
        along = dx;
        across = Math.abs(dy);
        break;
      case "left":
        along = -dx;
        across = Math.abs(dy);
        break;
      case "down":
        along = dy;
        across = Math.abs(dx);
        break;
      case "up":
        along = -dy;
        across = Math.abs(dx);
        break;
    }

    if (along <= 4) continue;
    const score = along + across * 1.35;
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  return best;
}
