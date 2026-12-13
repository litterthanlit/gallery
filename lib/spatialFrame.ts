import { depthOpacity, lerp } from "@/lib/camera";
import {
  ORB_PERSPECTIVE,
  focusRise,
  perspectiveScale,
  smoothstep,
  type OrbTile,
} from "@/lib/orbLayout";
import { createRingProjector, RELIEF, swell, type RingTile, type RingView } from "@/lib/ringLayout";
import type { Layout, SpatialMotion, Tile } from "@/lib/spatialMotion";
import { compose, toCss, writeMatrix, type TransformStep } from "@/lib/transform3d";
import type { PieceRect } from "@/lib/transitionTypes";

const RING_HOVER_LIFT = 0.055;
const ORB_HOVER_LIFT = 0.04;
const HOP_ARC = 0.3;
// Keep both pieces flat while they overlap during a hop.
const DIM_FLATTEN = 0.2;
const FLAT_BEND = 0.01;

/** Screen coordinates are shared by the transition stage and the live view.
 * Properties below are only needed to paint the live DOM and WebGL canvas. */
export type ProjectedTile = PieceRect & {
  tile: Tile;
  layoutWidth: number;
  transform: string;
  layer?: number;
  interactive: boolean;
  tabIndex: number;
  facing: number;
  onSurface: boolean;
  amount: number;
  hover: number;
  arc: number;
};

function slot(tile: Tile, order: number): ProjectedTile {
  return {
    tile,
    order,
    key: tile.key,
    workId: tile.id,
    cx: 0,
    cy: 0,
    width: 0,
    height: 0,
    opacity: 0,
    depth: 0,
    layoutWidth: 0,
    transform: "",
    interactive: false,
    tabIndex: -1,
    facing: 0,
    onSurface: false,
    amount: 0,
    hover: 0,
    arc: 0,
    shadow: 1,
    radius: 1,
  };
}

function approach(value: number, target: number, step: number) {
  const next = lerp(value, target, 1 - Math.exp(-step));
  return Math.abs(target - next) < 0.01 ? target : next;
}

// Turn the prints along the rim, flattening them as they come forward.
function tileTilt(x: number, radius: number, focus: number) {
  // Account for the off-axis camera too. Even zoomed in on a wide display,
  // the outermost prints must never show their reverse side.
  const limit = 1.22 - Math.atan(Math.abs(x) / ORB_PERSPECTIVE);
  const tilt = Math.sign(x) * Math.min(limit, (0.78 * Math.abs(x)) / radius);
  return tilt * (1 - focus);
}

/** Centered axis-angle rotation shared with the CSS rotate3d below. */
function ringMatrix(
  piece: ProjectedTile,
  view: RingView,
  tilt: number,
  width: number,
  height: number,
) {
  const { tx, ty } = view;
  const m = (piece.matrix ??= new Float32Array(16));
  const sin = Math.sin(tilt);
  const cos = Math.cos(tilt);
  m[0] = cos + ty * ty * (1 - cos);
  m[1] = m[4] = -tx * ty * (1 - cos);
  m[2] = -tx * sin;
  m[5] = cos + tx * tx * (1 - cos);
  m[6] = -ty * sin;
  m[8] = tx * sin;
  m[9] = ty * sin;
  m[10] = cos;
  m[12] = piece.cx - width / 2;
  m[13] = piece.cy - height / 2;
  m[15] = 1;
  piece.localWidth = piece.width;
  piece.localHeight = piece.height;
}

function ringProjection(tiles: RingTile[], view: RingView) {
  const r = view.radius;
  const p = { x: 0, y: 0, side: 0, along: 0, depth: 0, scale: 1 };
  const restScale = view.perspective / (view.perspective - r);
  const layers: ProjectedTile[] = [];
  const slot = (Math.PI * 2) / tiles.length;

  return (pieces: ProjectedTile[], motion: SpatialMotion, dim: number) => {
    const { width, height } = motion.layout.size;
    const project = createRingProjector(view, motion.pose, RELIEF * r * swell(motion.clock));
    const yaw = motion.pose.yaw;
    const front = r * Math.cos(yaw - Math.round(yaw / slot) * slot);
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const piece = pieces[i];
      const { amount, hover } = piece;
      project(tile, p);
      const base = tile.tileWidth * p.scale;
      const offset = motion.swipe?.key === tile.key ? motion.swipe : null;
      const focusX = width / 2 + (offset ? offset.x * offset.scale : 0);
      const focusY = height / 2 - (width < 640 ? 8 : 18) + (offset ? offset.y * offset.scale : 0);
      piece.width = lerp(base * (1 + RING_HOVER_LIFT * hover), tile.focusWidth, amount);
      piece.height = piece.width / tile.aspect;
      piece.cx = lerp(p.x, focusX, amount);
      piece.cy = lerp(p.y - base / tile.aspect / 2, focusY, amount);
      piece.depth = p.depth;
      piece.layer = piece.focused ? Infinity : amount > 0 ? (2 + amount) * r : p.depth;
      layers[i] = piece;
      piece.opacity = lerp(
        depthOpacity(p.side / front, "ring", hover) * (1 - 0.85 * (dim - amount)),
        1,
        amount,
      );
      const visible =
        piece.cx + piece.width / 2 > 0 &&
        piece.cx - piece.width / 2 < width &&
        piece.cy + piece.height / 2 > 0 &&
        piece.cy - piece.height / 2 < height;
      piece.interactive = motion.focused ? !!piece.focused : visible && piece.opacity > 0.3;
      const centered = piece.cx > 0 && piece.cx < width && piece.cy > 0 && piece.cy < height;
      piece.tabIndex = piece.interactive && (centered || piece.focused) ? 0 : -1;
      const tilt = tileTilt(p.along, r, amount);
      ringMatrix(piece, view, tilt, width, height);
      const layoutWidth = (piece.layoutWidth =
        amount > 0 ? tile.focusWidth : tile.tileWidth * restScale * (1 + RING_HOVER_LIFT));
      const x = (piece.cx - layoutWidth / 2).toFixed(2);
      const y = (piece.cy - layoutWidth / tile.aspect / 2).toFixed(2);
      piece.transform = `translate3d(${x}px, ${y}px, 0) rotate3d(${-view.ty}, ${view.tx}, 0, ${tilt.toFixed(4)}rad) scale(${(piece.width / layoutWidth).toFixed(4)})`;
    }
    layers.sort((a, b) => a.layer! - b.layer!);
    for (let i = 0; i < layers.length; i++) layers[i].layer = i;
  };
}

// A spinning globe only changes its camera. Rebuild a tile's local matrix
// and CSS together when it lifts, peels or flattens, never just for a spin.
function orbSurface(tile: OrbTile, piece: ProjectedTile) {
  const local = new Float32Array(16);
  const matrix = new Float32Array(16);
  piece.matrix = matrix;
  let previousRise = NaN;
  let previousAmount = NaN;
  let previousScale = NaN;

  return (camera: Float32Array, motion: SpatialMotion, shade: number, front: number) => {
    const { radius, size } = motion.layout;
    const { amount, hover, arc } = piece;
    const facing = piece.facing;
    const fade = Math.max(0, (shade - DIM_FLATTEN) / (1 - DIM_FLATTEN));
    piece.opacity = lerp(depthOpacity(facing / front, "orb", hover) * (1 - 0.88 * fade), 1, amount);
    piece.interactive = motion.focused ? !!piece.focused : facing > 0;
    piece.tabIndex = piece.interactive ? 0 : -1;

    const width = lerp(tile.tileWidth * (1 + ORB_HOVER_LIFT * hover), tile.focusWidth, amount);
    piece.layoutWidth = piece.localWidth = amount > 0 ? tile.focusWidth : tile.tileWidth;
    piece.localHeight = piece.layoutWidth / tile.aspect;
    const scale = width / piece.layoutWidth;
    const peel = 1 - (1 - amount) ** 3;
    const bend = (1 - peel) * (amount > 0 ? 1 - smoothstep(shade / DIM_FLATTEN) : 1);
    // The incoming piece arcs in front of the outgoing one during a hop.
    const rise = focusRise(radius) * peel + radius * HOP_ARC * arc * Math.sin(Math.PI * amount);
    if (previousRise !== rise || previousAmount !== amount || previousScale !== scale) {
      const steps: TransformStep[] = [
        { op: "translate", x: tile.x, y: tile.y, z: tile.z },
        { op: "rotateY", angle: tile.lon },
        { op: "rotateX", angle: tile.lat },
        { op: "translate", x: 0, y: 0, z: rise },
        { op: "scale", s: scale },
      ];
      writeMatrix(local, steps);
      piece.transform = toCss(steps);
      previousRise = rise;
      previousAmount = amount;
      previousScale = scale;
    }
    compose(matrix, camera, local);
    piece.depth = matrix[14];
    const perspective = perspectiveScale(piece.depth);
    piece.cx = size.width / 2 + matrix[12] * perspective;
    piece.cy = size.height / 2 + matrix[13] * perspective;
    piece.width = width * perspective;
    piece.height = piece.width / tile.aspect;
    piece.curveX = piece.curveY = (bend * scale) / (radius + rise);
    piece.onSurface = !(amount > 0 && bend < FLAT_BEND);
    piece.radius = piece.shadow = piece.onSurface ? 0 : 1;
  };
}

/** Reuse the same projection buffers for the lifetime of a layout.
 * The stage reads them synchronously and never advances the simulation. */
export function createSpatialFrame(layout: Layout) {
  const pieces = layout.tiles.map(slot);
  const ring = layout.view === "ring" && ringProjection(layout.tiles, layout.camera);
  const surfaces =
    layout.view === "orb" ? layout.tiles.map((tile, i) => orbSurface(tile, pieces[i])) : [];
  const camera = new Float32Array(16);

  return {
    pieces,
    cameraCss: "",
    update(motion: SpatialMotion, dt: number) {
      const { amounts, focused, hovered, pose } = motion;
      // Keep the backdrop dim while focus transfers between two works.
      let dim = 0;
      for (const amount of amounts.values()) dim += amount;
      dim = Math.min(1, dim);
      let settling = false;
      for (const piece of pieces) {
        piece.focused = piece.key === focused;
        piece.amount = amounts.get(piece.key) ?? 0;
        const hover = piece.key === (focused ?? hovered) ? 1 : 0;
        const arc = !ring && piece.focused && amounts.size > 1 ? 1 : 0;
        piece.hover = approach(piece.hover, hover, dt * 30);
        piece.arc = approach(piece.arc, arc, dt * 10);
        if (piece.hover !== hover || piece.arc !== arc) settling = true;
      }
      if (ring) {
        ring(pieces, motion, dim);
      } else {
        const steps: TransformStep[] = [
          { op: "translate", x: 0, y: 0, z: pose.dolly },
          { op: "rotateX", angle: pose.pitch },
          { op: "rotateY", angle: pose.yaw },
        ];
        this.cameraCss = toCss(steps);
        writeMatrix(camera, steps);
        // Perspective puts the horizon in front of the sphere's center.
        const { radius } = layout;
        const ratio = radius / (ORB_PERSPECTIVE - pose.dolly);
        let front = 0;
        for (const piece of pieces) {
          const tile = piece.tile as OrbTile;
          const z = (tile.x * camera[2] + tile.y * camera[6] + tile.z * camera[10]) / radius;
          piece.facing = (z - ratio) / Math.sqrt(1 + ratio * ratio - 2 * ratio * z);
          front = Math.max(front, piece.facing);
        }
        for (let i = 0; i < pieces.length; i++) {
          surfaces[i](camera, motion, Math.max(0, dim - pieces[i].amount), front);
        }
      }
      return settling;
    },
  };
}

export type SpatialFrame = ReturnType<typeof createSpatialFrame>;
