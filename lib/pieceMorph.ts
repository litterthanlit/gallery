import type { Work } from "@/data/works";
import type { GalleryView } from "@/components/GalleryHeader";
import { lerp } from "@/lib/camera";
import { createRng } from "@/lib/canvasLayout";
import { ORB_PERSPECTIVE, smoothstep } from "@/lib/orbLayout";
import type { StagePiece } from "@/lib/stageRenderer";
import type { PieceRect, Viewport } from "@/lib/transitionTypes";

export const ENTRY_DURATION_MS = 2450;
export const MORPH_DURATION_MS = 920;

type Vec3 = { x: number; y: number; z: number };
type Quat = { x: number; y: number; z: number; w: number };

const IDENTITY_QUAT: Quat = { x: 0, y: 0, z: 0, w: 1 };

export type Pose3D = {
  pos: Vec3;
  quat: Quat;
  width: number;
  height: number;
  curveX: number;
  curveY: number;
  opacity: number;
  shadow: number;
  radius: number;
  blur: number;
  sortBias: number;
};

type RibbonStream = {
  p0: Vec3;
  p1: Vec3;
  p2: Vec3;
  p3: Vec3;
};

type EntryTrack = {
  kind: "primary" | "echo";
  workId: string;
  targetKey: string | null;
  aspect: number;
  stream: number;
  /** Where along the ribbon this piece starts (negative = launches later). */
  ribbonOffset: number;
  /** How fast it travels along the ribbon into the cluster. */
  ribbonSpeed: number;
  /** Organic perpendicular scatter along the ribbon (tapers to 0 at cluster). */
  scatter: Vec3;
  /** Sculptural position inside the central cluster. */
  clusterPos: Vec3;
  clusterWidth: number;
  clusterHeight: number;
  /** Subtle outward spiral/arc offset as it orders into its final place. */
  releaseArc: Vec3;
  /** Normalized stagger delay (0..0.22) when ordering out of the cluster. */
  orderDelay: number;
  /** True when the entry lands with this piece already focused. */
  focused: boolean;
  /** Fallback target pose if the live target lookup doesn't include it. */
  initialTarget: Pose3D | null;
  image?: HTMLImageElement;
};

type MorphTrack = {
  kind: "matched" | "split" | "enter" | "exit";
  workId: string;
  targetKey: string | null;
  from: Pose3D;
  /** Fallback pose when live target isn't found (and end pose for exits). */
  toFallback: Pose3D;
  /** Curved 3D mid-flight arc offset (view-space px). */
  arc: Vec3;
  delay: number;
  duration: number;
  focused: boolean;
  fromCurved: boolean;
  toCurved: boolean;
  image?: HTMLImageElement;
};

export type ChoreographyPlan =
  | {
      mode: "entry";
      toView: GalleryView;
      durationMs: number;
      streams: RibbonStream[];
      tracks: EntryTrack[];
    }
  | {
      mode: "morph";
      fromView: GalleryView;
      toView: GalleryView;
      durationMs: number;
      tracks: MorphTrack[];
    };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function easeOutQuart(t: number): number {
  const x = 1 - clamp01(t);
  return 1 - x * x * x * x;
}

function easeInOutQuart(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;
}

function easeOutQuint(t: number): number {
  const x = 1 - clamp01(t);
  return 1 - x * x * x * x * x;
}

function quatFromMat3(m: Float32Array, scale: number): Quat {
  const inv = scale > 1e-6 ? 1 / scale : 1;
  const r00 = m[0]! * inv;
  const r10 = m[1]! * inv;
  const r20 = m[2]! * inv;
  const r01 = m[4]! * inv;
  const r11 = m[5]! * inv;
  const r21 = m[6]! * inv;
  const r02 = m[8]! * inv;
  const r12 = m[9]! * inv;
  const r22 = m[10]! * inv;

  const trace = r00 + r11 + r22;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (r21 - r12) / s;
    y = (r02 - r20) / s;
    z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(Math.max(1e-8, 1 + r00 - r11 - r22)) * 2;
    w = (r21 - r12) / s;
    x = 0.25 * s;
    y = (r01 + r10) / s;
    z = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(Math.max(1e-8, 1 + r11 - r00 - r22)) * 2;
    w = (r02 - r20) / s;
    x = (r01 + r10) / s;
    y = 0.25 * s;
    z = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(Math.max(1e-8, 1 + r22 - r00 - r11)) * 2;
    w = (r10 - r01) / s;
    x = (r02 + r20) / s;
    y = (r12 + r21) / s;
    z = 0.25 * s;
  }

  const len = Math.hypot(x, y, z, w) || 1;
  return { x: x / len, y: y / len, z: z / len, w: w / len };
}

function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    const x = lerp(a.x, bx, t);
    const y = lerp(a.y, by, t);
    const z = lerp(a.z, bz, t);
    const w = lerp(a.w, bw, t);
    const len = Math.hypot(x, y, z, w) || 1;
    return { x: x / len, y: y / len, z: z / len, w: w / len };
  }
  const theta0 = Math.acos(Math.min(1, dot));
  const theta = theta0 * t;
  const sin0 = Math.sin(theta0);
  const s0 = Math.sin(theta0 - theta) / sin0;
  const s1 = Math.sin(theta) / sin0;
  return {
    x: a.x * s0 + bx * s1,
    y: a.y * s0 + by * s1,
    z: a.z * s0 + bz * s1,
    w: a.w * s0 + bw * s1,
  };
}

function matFromPosQuat(pos: Vec3, q: Quat): Float32Array {
  const m = new Float32Array(16);
  const xx = q.x * q.x;
  const yy = q.y * q.y;
  const zz = q.z * q.z;
  const xy = q.x * q.y;
  const xz = q.x * q.z;
  const yz = q.y * q.z;
  const wx = q.w * q.x;
  const wy = q.w * q.y;
  const wz = q.w * q.z;

  m[0] = 1 - 2 * (yy + zz);
  m[1] = 2 * (xy + wz);
  m[2] = 2 * (xz - wy);
  m[3] = 0;

  m[4] = 2 * (xy - wz);
  m[5] = 1 - 2 * (xx + zz);
  m[6] = 2 * (yz + wx);
  m[7] = 0;

  m[8] = 2 * (xz + wy);
  m[9] = 2 * (yz - wx);
  m[10] = 1 - 2 * (xx + yy);
  m[11] = 0;

  m[12] = pos.x;
  m[13] = pos.y;
  m[14] = pos.z;
  m[15] = 1;
  return m;
}

/** Convert any view's PieceRect into a normalized view-space Pose3D. */
export function pieceRectToPose(rect: PieceRect, viewport: Viewport): Pose3D {
  if (rect.matrix && rect.localWidth && rect.localHeight) {
    const m = rect.matrix;
    const scale = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
    const quat = quatFromMat3(m, scale);
    const width = rect.localWidth * scale;
    const height = rect.localHeight * scale;
    return {
      pos: { x: m[12]!, y: m[13]!, z: m[14]! },
      quat,
      width,
      height,
      curveX: (rect.curveX ?? 0) / scale,
      curveY: (rect.curveY ?? 0) / scale,
      opacity: rect.opacity,
      shadow: rect.shadow ?? 0,
      radius: rect.radius ?? 1,
      blur: rect.blur ?? 0,
      sortBias: rect.focused ? 10000 : 0,
    };
  }

  return {
    pos: {
      x: rect.vx ?? rect.cx - viewport.width / 2,
      y: rect.vy ?? rect.cy - viewport.height / 2,
      z: rect.vz ?? 0,
    },
    quat: IDENTITY_QUAT,
    width: rect.width,
    height: rect.height,
    curveX: rect.curveX ?? 0,
    curveY: rect.curveY ?? 0,
    opacity: rect.opacity,
    shadow: rect.shadow ?? 1,
    radius: rect.radius ?? 1,
    blur: rect.blur ?? 0,
    // Keep Ring's depth stacking faithfully even when vz == 0.
    sortBias: rect.focused ? 10000 : rect.depth,
  };
}

function evalCubicBezier(stream: RibbonStream, t: number): Vec3 {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const b0 = uu * u;
  const b1 = 3 * uu * t;
  const b2 = 3 * u * tt;
  const b3 = tt * t;
  return {
    x: b0 * stream.p0.x + b1 * stream.p1.x + b2 * stream.p2.x + b3 * stream.p3.x,
    y: b0 * stream.p0.y + b1 * stream.p1.y + b2 * stream.p2.y + b3 * stream.p3.y,
    z: b0 * stream.p0.z + b1 * stream.p1.z + b2 * stream.p2.z + b3 * stream.p3.z,
  };
}

function evalQuadBezier(a: Vec3, control: Vec3, b: Vec3, t: number): Vec3 {
  const u = 1 - t;
  return {
    x: u * u * a.x + 2 * u * t * control.x + t * t * b.x,
    y: u * u * a.y + 2 * u * t * control.y + t * t * b.y,
    z: u * u * a.z + 2 * u * t * control.z + t * t * b.z,
  };
}

function easeOutCubic(t: number): number {
  const x = 1 - clamp01(t);
  return 1 - x * x * x;
}

function easeInOutCubicLocal(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Place a ribbon control point at desired screen offset (sx, sy) at view depth z. */
function fromScreen(sx: number, sy: number, z: number): Vec3 {
  const invScale = (ORB_PERSPECTIVE - z) / ORB_PERSPECTIVE;
  return { x: sx * invScale, y: sy * invScale, z };
}

/**
 * Three iconic sweeping 3D ribbons converging into the central sculptural stack:
 *  0 — Upper-left sweeping S-curve arcing across the top and diving into the center
 *  1 — Right-side swirling ribbon curving downward and inward into the right flank
 *  2 — Mid-left horizon stream drifting cleanly into the left flank
 */
function createRibbonStreams(viewport: Viewport): RibbonStream[] {
  const vw = viewport.width;
  const vh = viewport.height;
  const compact = vw < 640;

  return [
    // Upper-left sweeping arc across the top and down into the cluster
    {
      p0: fromScreen(compact ? -0.48 * vw : -0.42 * vw, -0.52 * vh, -2100),
      p1: fromScreen(compact ? 0.02 * vw : -0.02 * vw, -0.43 * vh, -1420),
      p2: fromScreen(compact ? 0.14 * vw : 0.13 * vw, -0.2 * vh, -620),
      p3: fromScreen(0.02 * vw, -0.02 * vh, -40),
    },
    // Right-side swirling ribbon curving inward into the right flank
    {
      p0: fromScreen(compact ? 0.52 * vw : 0.49 * vw, -0.34 * vh, -2050),
      p1: fromScreen(compact ? 0.44 * vw : 0.43 * vw, -0.08 * vh, -1320),
      p2: fromScreen(compact ? 0.28 * vw : 0.26 * vw, 0.02 * vh, -540),
      p3: fromScreen(0.08 * vw, 0.01 * vh, -60),
    },
    // Mid-left horizon stream feeding into the left flank
    {
      p0: fromScreen(compact ? -0.54 * vw : -0.51 * vw, -0.14 * vh, -1920),
      p1: fromScreen(compact ? -0.36 * vw : -0.33 * vw, -0.14 * vh, -1200),
      p2: fromScreen(compact ? -0.22 * vw : -0.2 * vw, -0.06 * vh, -480),
      p3: fromScreen(-0.08 * vw, -0.01 * vh, -60),
    },
  ];
}

/**
 * Build the gallery entry choreography:
 * Pieces stream in along 3D curving ribbons from the distance, converge into a
 * sculptural layered upright cluster in the center, and then smoothly order
 * themselves into their exact resting places in the active view.
 */
export function buildEntryChoreography(
  targets: PieceRect[],
  viewport: Viewport,
  catalog: Work[],
  toView: GalleryView,
): ChoreographyPlan {
  const rand = createRng(0x1177a47);
  const streams = createRibbonStreams(viewport);
  const compact = viewport.width < 640;
  const clusterW = Math.min(compact ? viewport.width * 0.34 : viewport.width * 0.22, 240);
  const clusterH = Math.min(viewport.height * 0.125, 108);
  const baseCard = Math.min(compact ? viewport.width * 0.34 : viewport.width * 0.16, 210);

  const tracks: EntryTrack[] = [];

  // Order targets cleanly so arrival waves radiate naturally.
  const ordered = targets.map((rect, idx) => {
    const pose = pieceRectToPose(rect, viewport);
    const dist = Math.hypot(pose.pos.x, pose.pos.y);
    return { rect, pose, idx, dist };
  });

  const maxDist = Math.max(1, ...ordered.map((o) => o.dist));

  for (let i = 0; i < ordered.length; i += 1) {
    const { rect, pose, dist } = ordered[i]!;
    const aspect = rect.width / Math.max(1, rect.height);
    const stream = i % streams.length;

    // Sculptural layered central cluster: varied upright sizes, bold front heroes.
    const ringAngle = (i / Math.max(1, ordered.length)) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const radial = Math.pow(rand(), 0.72);
    const heroLayer = i < 5;
    const cx = heroLayer
      ? (rand() - 0.5) * clusterW * 1.1
      : Math.cos(ringAngle) * clusterW * (0.28 + radial * 0.88);
    const cy = heroLayer
      ? (rand() - 0.5) * clusterH * 0.7
      : Math.sin(ringAngle) * clusterH * (0.24 + radial * 0.84) - viewport.height * 0.01;
    const cz = heroLayer ? 70 + rand() * 130 : -200 + rand() * 290;

    const sizeBoost = heroLayer ? 1.05 + rand() * 0.28 : 0.72 + rand() * 0.42;
    const box = baseCard * sizeBoost;
    const cw = aspect >= 1 ? box : box * aspect;
    const ch = cw / aspect;

    // Gentle outward curved arc from cluster to final slot.
    const dx = pose.pos.x - cx;
    const dy = pose.pos.y - cy;
    const perpScale = (toView === "ring" ? 0.16 : 0.11) * (i % 2 === 0 ? 1 : -1);
    const releaseArc: Vec3 = {
      x: -dy * perpScale,
      y: dx * perpScale - 18,
      z: (toView === "orb" ? 120 : 75) + (rand() - 0.3) * 60,
    };

    // Wave stagger based on view grammar.
    let orderNorm = i / Math.max(1, ordered.length - 1);
    if (toView === "ring") {
      orderNorm = ((rect.order ?? i) % ordered.length) / Math.max(1, ordered.length);
    } else if (toView === "field") {
      orderNorm = dist / maxDist;
    } else if (toView === "orb") {
      orderNorm = clamp01((pose.pos.y / Math.max(1, viewport.height * 0.42) + 1) * 0.5);
    }

    const scatterScale = compact ? 55 : 90;
    tracks.push({
      kind: "primary",
      workId: rect.workId,
      targetKey: rect.key,
      aspect,
      stream,
      // Hero pieces arrive into the central stack early; others stream in right behind.
      ribbonOffset: heroLayer ? 0.36 + rand() * 0.28 : -0.1 + rand() * 0.52,
      ribbonSpeed: 1.0 + rand() * 0.28,
      scatter: {
        x: (rand() - 0.5) * scatterScale * 1.2,
        y: (rand() - 0.5) * scatterScale * 0.85,
        z: (rand() - 0.5) * 220,
      },
      clusterPos: { x: cx, y: cy, z: cz },
      clusterWidth: cw,
      clusterHeight: ch,
      releaseArc,
      orderDelay: rect.focused ? 0 : orderNorm * 0.18,
      focused: Boolean(rect.focused),
      initialTarget: pose,
      image: rect.image,
    });
  }

  // Trailing ribbon echo cards: real catalog artworks tracing the three lush curving
  // streams from the edges of the viewport into the central cluster before tucking away.
  const echoSource =
    targets.length > 0
      ? targets.map((t) => ({
          id: t.workId,
          aspect: t.width / Math.max(1, t.height),
          image: t.image,
        }))
      : catalog.map((w) => ({ id: w.id, aspect: w.width / w.height, image: undefined }));

  const echoCount = compact ? 76 : 112;
  for (let i = 0; i < echoCount; i += 1) {
    const sample = echoSource[i % echoSource.length]!;
    // Stream 0 (top-left arc) and Stream 1 (right curve) carry rich trails; Stream 2 feeds the left.
    const stream = i % 5 === 0 ? 2 : i % 2;
    const box = baseCard * (0.44 + rand() * 0.3);
    const cw = sample.aspect >= 1 ? box : box * sample.aspect;
    const ch = cw / sample.aspect;
    const scatterScale = compact ? 85 : 135;

    tracks.push({
      kind: "echo",
      workId: sample.id,
      targetKey: null,
      aspect: sample.aspect,
      stream,
      // Distributed evenly along the entire ribbon tail so all 3 arcs read clearly.
      ribbonOffset: -0.92 + (i / echoCount) * 1.72 + (rand() - 0.5) * 0.06,
      ribbonSpeed: 0.78 + rand() * 0.28,
      scatter: {
        x: (rand() - 0.5) * scatterScale * 1.3,
        y: (rand() - 0.5) * scatterScale * 1.15,
        z: (rand() - 0.5) * 300,
      },
      clusterPos: {
        x: (rand() - 0.5) * clusterW * 0.9,
        y: (rand() - 0.5) * clusterH * 0.85,
        z: -240 + rand() * 120,
      },
      clusterWidth: cw,
      clusterHeight: ch,
      releaseArc: { x: 0, y: 0, z: 0 },
      orderDelay: 0,
      focused: false,
      initialTarget: null,
      image: sample.image,
    });
  }

  return {
    mode: "entry",
    toView,
    durationMs: ENTRY_DURATION_MS,
    streams,
    tracks,
  };
}

/**
 * Build a fluid state-to-state morph choreography between any two views
 * (Ring ↔ Orb ↔ Field), matching pieces by workId with optimal proximity,
 * smooth twin-splitting, graceful extra tuck-outs, and curved 3D arcs.
 */
export function buildMorphChoreography(
  sources: PieceRect[],
  targets: PieceRect[],
  viewport: Viewport,
  fromView: GalleryView,
  toView: GalleryView,
): ChoreographyPlan {
  const rand = createRng(0x4b1d9 + fromView.length * 31 + toView.length * 17);
  const sourcesByWork = new Map<string, PieceRect[]>();
  for (const s of sources) {
    const list = sourcesByWork.get(s.workId);
    if (list) list.push(s);
    else sourcesByWork.set(s.workId, [s]);
  }

  const targetsByWork = new Map<string, PieceRect[]>();
  for (const t of targets) {
    const list = targetsByWork.get(t.workId);
    if (list) list.push(t);
    else targetsByWork.set(t.workId, [t]);
  }

  const allWorkIds = new Set<string>([...sourcesByWork.keys(), ...targetsByWork.keys()]);
  const tracks: MorphTrack[] = [];
  const usedSources = new Set<PieceRect>();

  const maxDist = Math.max(1, Math.hypot(viewport.width * 0.5, viewport.height * 0.5));
  const fromCurved = fromView === "orb";
  const toCurved = toView === "orb";

  const makeArc = (from: Pose3D, to: Pose3D, index: number, focused: boolean): Vec3 => {
    if (focused) return { x: 0, y: 0, z: 24 };
    const dx = to.pos.x - from.pos.x;
    const dy = to.pos.y - from.pos.y;
    const dist = Math.hypot(dx, dy);
    const mag = Math.min(105, dist * 0.16);
    if (dist < 4) return { x: 0, y: -12, z: 40 };
    const nx = -dy / dist;
    const ny = dx / dist;
    // Swirl tangentially into the Ring; otherwise alternate gently so paths separate cleanly.
    const sign = toView === "ring" ? 1 : index % 2 === 0 ? 1 : -1;
    const zLift = toView === "orb" ? 115 : toView === "ring" ? 85 : 55;
    return {
      x: nx * mag * sign,
      y: ny * mag * sign,
      z: zLift + (rand() - 0.35) * 55,
    };
  };

  let trackIdx = 0;

  for (const workId of allWorkIds) {
    const srcList = sourcesByWork.get(workId) ?? [];
    const dstList = targetsByWork.get(workId) ?? [];

    // Prioritize focused target first, then most opaque / frontmost targets.
    const sortedDst = [...dstList].sort((a, b) => {
      if (a.focused && !b.focused) return -1;
      if (!a.focused && b.focused) return 1;
      return b.opacity - a.opacity || b.depth - a.depth;
    });

    const availableSrc = [...srcList];
    const matchedTargets: { target: PieceRect; source: PieceRect }[] = [];

    for (const dst of sortedDst) {
      if (availableSrc.length === 0) break;
      let bestIdx = 0;
      let bestCost = Infinity;
      for (let i = 0; i < availableSrc.length; i += 1) {
        const src = availableSrc[i]!;
        if (dst.focused && src.focused) {
          bestIdx = i;
          break;
        }
        const d = Math.hypot(dst.cx - src.cx, dst.cy - src.cy);
        // Prefer visible front-facing sources over dim far-side copies.
        const opacityPenalty = (1 - src.opacity) * 260;
        const cost = d + opacityPenalty;
        if (cost < bestCost) {
          bestCost = cost;
          bestIdx = i;
        }
      }
      const chosen = availableSrc.splice(bestIdx, 1)[0]!;
      usedSources.add(chosen);
      matchedTargets.push({ target: dst, source: chosen });
    }

    // 1. Primary 1-to-1 matched pairs.
    for (const { target, source } of matchedTargets) {
      const fromPose = pieceRectToPose(source, viewport);
      const toPose = pieceRectToPose(target, viewport);
      const spatialNorm = clamp01(Math.hypot(toPose.pos.x, toPose.pos.y) / maxDist);
      const delay = target.focused ? 0 : spatialNorm * 0.14 + (trackIdx % 5) * 0.008;
      tracks.push({
        kind: "matched",
        workId,
        targetKey: target.key,
        from: fromPose,
        toFallback: toPose,
        arc: makeArc(fromPose, toPose, trackIdx, Boolean(target.focused)),
        delay,
        duration: 1 - delay,
        focused: Boolean(target.focused),
        fromCurved: fromCurved && !source.focused,
        toCurved: toCurved && !target.focused,
        image: target.image ?? source.image,
      });
      trackIdx += 1;
    }

    // 2. Extra targets (e.g., 2nd copy on Orb, or outer Field column copies):
    //    split smoothly out from behind an existing copy of the same work, or
    //    emerge softly from outer depth if the work wasn't on screen.
    const matchedSet = new Set(matchedTargets.map((m) => m.target));
    for (const dst of sortedDst) {
      if (matchedSet.has(dst)) continue;
      const toPose = pieceRectToPose(dst, viewport);
      if (srcList.length > 0) {
        let nearest = srcList[0]!;
        let bestD = Infinity;
        for (const s of srcList) {
          const d = Math.hypot(dst.cx - s.cx, dst.cy - s.cy);
          if (d < bestD) {
            bestD = d;
            nearest = s;
          }
        }
        const fromBase = pieceRectToPose(nearest, viewport);
        const fromPose: Pose3D = {
          ...fromBase,
          pos: { x: fromBase.pos.x, y: fromBase.pos.y, z: fromBase.pos.z - 45 },
          opacity: 0,
        };
        const delay = 0.06 + (trackIdx % 6) * 0.018;
        tracks.push({
          kind: "split",
          workId,
          targetKey: dst.key,
          from: fromPose,
          toFallback: toPose,
          arc: makeArc(fromPose, toPose, trackIdx, false),
          delay,
          duration: 1 - delay,
          focused: Boolean(dst.focused),
          fromCurved: fromCurved && !nearest.focused,
          toCurved: toCurved && !dst.focused,
          image: dst.image ?? nearest.image,
        });
      } else {
        const edgeX = toPose.pos.x * 1.38;
        const edgeY = toPose.pos.y * 1.38;
        const fromPose: Pose3D = {
          ...toPose,
          pos: { x: edgeX, y: edgeY, z: -520 },
          quat: IDENTITY_QUAT,
          curveX: 0,
          curveY: 0,
          opacity: 0,
          blur: 0.45,
        };
        const delay = 0.08 + (trackIdx % 5) * 0.02;
        tracks.push({
          kind: "enter",
          workId,
          targetKey: dst.key,
          from: fromPose,
          toFallback: toPose,
          arc: { x: 0, y: -24, z: 30 },
          delay,
          duration: 1 - delay,
          focused: Boolean(dst.focused),
          fromCurved: false,
          toCurved: toCurved && !dst.focused,
          image: dst.image,
        });
      }
      trackIdx += 1;
    }

    // 3. Extra sources (e.g., 2nd copy from Orb moving into Ring):
    //    tuck smoothly toward their matched twin or recede softly into depth.
    for (const src of srcList) {
      if (usedSources.has(src)) continue;
      if (src.opacity < 0.03) continue;
      const fromPose = pieceRectToPose(src, viewport);
      const anchor = matchedTargets[0] ? pieceRectToPose(matchedTargets[0].target, viewport) : null;
      const toPose: Pose3D = anchor
        ? {
            ...anchor,
            pos: {
              x: lerp(fromPose.pos.x, anchor.pos.x, 0.72),
              y: lerp(fromPose.pos.y, anchor.pos.y, 0.72),
              z: anchor.pos.z - 160,
            },
            width: anchor.width * 0.72,
            height: anchor.height * 0.72,
            opacity: 0,
            blur: 0.35,
          }
        : {
            ...fromPose,
            pos: { x: fromPose.pos.x * 1.12, y: fromPose.pos.y * 1.12, z: fromPose.pos.z - 420 },
            width: fromPose.width * 0.75,
            height: fromPose.height * 0.75,
            opacity: 0,
            blur: 0.4,
          };
      tracks.push({
        kind: "exit",
        workId,
        targetKey: null,
        from: fromPose,
        toFallback: toPose,
        arc: { x: 0, y: 12, z: -60 },
        delay: 0,
        duration: 0.62,
        focused: false,
        fromCurved: fromCurved && !src.focused,
        toCurved: false,
        image: src.image,
      });
      trackIdx += 1;
    }
  }

  return {
    mode: "morph",
    fromView,
    toView,
    durationMs: MORPH_DURATION_MS,
    tracks,
  };
}

/** Sample every piece at normalized progress `t ∈ [0, 1]`. */
export function sampleChoreography(
  plan: ChoreographyPlan,
  progress: number,
  liveTargets: PieceRect[],
  viewport: Viewport,
): StagePiece[] {
  const t = clamp01(progress);
  const liveByKey = new Map<string, PieceRect>();
  for (const item of liveTargets) liveByKey.set(item.key, item);

  if (plan.mode === "entry") {
    return sampleEntry(plan, t, liveByKey, viewport);
  }
  return sampleMorph(plan, t, liveByKey, viewport);
}

function sampleEntry(
  plan: Extract<ChoreographyPlan, { mode: "entry" }>,
  t: number,
  liveByKey: Map<string, PieceRect>,
  viewport: Viewport,
): StagePiece[] {
  const pieces: StagePiece[] = [];
  // Phase 1: ribbons stream across the screen into the central sculptural cluster (0 .. 0.45).
  // Phase 2: pieces breathe open and order smoothly into final positions (0.40 .. 1.00).
  const gatherSpan = 0.45;
  const orderStart = 0.4;

  for (const track of plan.tracks) {
    const stream = plan.streams[track.stream]!;
    const rawS = track.ribbonOffset + (t / gatherSpan) * track.ribbonSpeed;

    if (track.kind === "echo") {
      // Echoes travel smoothly along the full ribbon curves, then tuck cleanly behind the stack.
      if (rawS <= 0.01 || t > 0.66) continue;
      const s = clamp01(rawS);
      // Gentle flow curve keeps pieces richly spaced all the way from screen corners into the stack.
      const flowS = lerp(s, 1 - (1 - s) * (1 - s), 0.32);
      const base = evalCubicBezier(stream, flowS);
      const funnel = Math.pow(1 - flowS, 0.8);
      const clusterBlend = smoothstep((s - 0.8) / 0.2);

      const px = lerp(base.x + track.scatter.x * funnel, track.clusterPos.x, clusterBlend);
      const py = lerp(base.y + track.scatter.y * funnel, track.clusterPos.y, clusterBlend);
      const pz = lerp(base.z + track.scatter.z * funnel, track.clusterPos.z, clusterBlend);

      const scaleRamp = lerp(0.32, 0.9, Math.pow(flowS, 1.35));
      const width = track.clusterWidth * scaleRamp;
      const height = track.clusterHeight * scaleRamp;

      const fadeIn = smoothstep(rawS / 0.12);
      const fadeOut = 1 - smoothstep((t - 0.42) / 0.22);
      const depthFade = smoothstep((pz + 2600) / 700);
      const opacity = fadeIn * fadeOut * (0.58 + 0.42 * depthFade);
      if (opacity <= 0.004) continue;

      const blur = clamp01((-pz - 380) / 1750) * 0.65;
      pieces.push({
        workId: track.workId,
        image: track.image,
        matrix: matFromPosQuat({ x: px, y: py, z: pz }, IDENTITY_QUAT),
        width,
        height,
        curveX: 0,
        curveY: 0,
        opacity,
        shadow: (1 - blur) * 0.55,
        radius: 1,
        blur,
        sortDepth: pz - 120,
      });
      continue;
    }

    // Primary catalog piece: travels ribbon → central cluster → ordered final place!
    const liveRect = track.targetKey ? liveByKey.get(track.targetKey) : undefined;
    const targetPose = liveRect ? pieceRectToPose(liveRect, viewport) : track.initialTarget;
    if (!targetPose) continue;

    // Ribbon → cluster position.
    const s = clamp01(rawS);
    const easedS = easeOutQuart(s);
    const base = evalCubicBezier(stream, easedS);
    const funnel = Math.pow(1 - easedS, 0.85);
    const clusterBlend = smoothstep((s - 0.64) / 0.36);

    // Subtle living drift while hovering in the central cluster.
    const breathe = smoothstep((t - 0.28) / 0.22) * (1 - smoothstep((t - 0.46) / 0.18));
    const cPos: Vec3 = {
      x: lerp(base.x + track.scatter.x * funnel, track.clusterPos.x * (1 + breathe * 0.06), clusterBlend),
      y: lerp(base.y + track.scatter.y * funnel, track.clusterPos.y * (1 + breathe * 0.06), clusterBlend),
      z: lerp(base.z + track.scatter.z * funnel, track.clusterPos.z, clusterBlend),
    };
    const scaleRamp = lerp(0.42, 1.0, Math.pow(easedS, 1.2));
    const cWidth = track.clusterWidth * scaleRamp;
    const cHeight = track.clusterHeight * scaleRamp;
    const cBlur = clamp01((-cPos.z - 360) / 1700) * 0.65;
    const cFadeIn = smoothstep((rawS + 0.12) / 0.22);

    // Phase 2 progress for this piece (cluster → final target slot).
    const myStart = orderStart + track.orderDelay;
    const myU = clamp01((t - myStart) / Math.max(0.08, 1 - myStart));
    const e = easeInOutQuart(myU);

    // Smooth curved flight from cluster to target.
    const control: Vec3 = {
      x: (cPos.x + targetPose.pos.x) * 0.5 + track.releaseArc.x,
      y: (cPos.y + targetPose.pos.y) * 0.5 + track.releaseArc.y,
      z: (cPos.z + targetPose.pos.z) * 0.5 + track.releaseArc.z,
    };
    const pos = myU <= 0 ? cPos : evalQuadBezier(cPos, control, targetPose.pos, e);
    const quat = myU <= 0 ? IDENTITY_QUAT : quatSlerp(IDENTITY_QUAT, targetPose.quat, easeOutQuint(myU));
    const width = lerp(cWidth, targetPose.width, e);
    const height = lerp(cHeight, targetPose.height, e);

    // Bend into Orb curvature smoothly during the second half of arrival.
    const curveBlend = smoothstep((myU - 0.35) / 0.65);
    const curveX = targetPose.curveX * curveBlend;
    const curveY = targetPose.curveY * curveBlend;

    const blur = lerp(cBlur, targetPose.blur, smoothstep(myU / 0.45));
    const shadow = lerp(1 - cBlur, targetPose.shadow, e);
    const radius = lerp(1, targetPose.radius, e);
    const opacity = lerp(cFadeIn, targetPose.opacity, smoothstep(myU / 0.7));

    // Painter sort: during cluster phase sort strictly by Z; as it settles into Ring/Orb/Field,
    // blend smoothly into target view's sortBias so final depth layering matches 100%.
    const sortDepth = lerp(pos.z, pos.z + targetPose.sortBias, smoothstep((myU - 0.25) / 0.55));

    pieces.push({
      workId: track.workId,
      image: liveRect?.image ?? track.image,
      matrix: matFromPosQuat(pos, quat),
      width,
      height,
      curveX,
      curveY,
      opacity,
      shadow,
      radius,
      blur,
      sortDepth,
    });
  }

  return pieces;
}

function sampleMorph(
  plan: Extract<ChoreographyPlan, { mode: "morph" }>,
  t: number,
  liveByKey: Map<string, PieceRect>,
  viewport: Viewport,
): StagePiece[] {
  const pieces: StagePiece[] = [];

  for (const track of plan.tracks) {
    const localT = clamp01((t - track.delay) / Math.max(0.05, track.duration));
    if (track.kind === "exit" && localT >= 1) continue;

    const liveRect = track.targetKey ? liveByKey.get(track.targetKey) : undefined;
    const toPose = liveRect ? pieceRectToPose(liveRect, viewport) : track.toFallback;
    const fromPose = track.from;

    const e = easeInOutQuart(localT);
    const control: Vec3 = {
      x: (fromPose.pos.x + toPose.pos.x) * 0.5 + track.arc.x,
      y: (fromPose.pos.y + toPose.pos.y) * 0.5 + track.arc.y,
      z: (fromPose.pos.z + toPose.pos.z) * 0.5 + track.arc.z,
    };

    const pos = evalQuadBezier(fromPose.pos, control, toPose.pos, e);
    // Un-tilt swiftly when peeling off the Orb so cards face the viewer in flight;
    // tilt smoothly onto the sphere as they land.
    const rotT =
      track.fromCurved && !track.toCurved
        ? easeOutCubic(localT)
        : !track.fromCurved && track.toCurved
          ? easeInOutCubicLocal(localT)
          : e;
    const quat = quatSlerp(fromPose.quat, toPose.quat, rotT);
    const width = lerp(fromPose.width, toPose.width, e);
    const height = lerp(fromPose.height, toPose.height, e);

    // Unbend swiftly when leaving Orb; bend smoothly in when landing on Orb.
    let curveX = 0;
    let curveY = 0;
    if (track.fromCurved && !track.toCurved) {
      const k = 1 - smoothstep(localT / 0.42);
      curveX = fromPose.curveX * k;
      curveY = fromPose.curveY * k;
    } else if (!track.fromCurved && track.toCurved) {
      const k = smoothstep((localT - 0.35) / 0.65);
      curveX = toPose.curveX * k;
      curveY = toPose.curveY * k;
    } else if (track.fromCurved && track.toCurved) {
      curveX = lerp(fromPose.curveX, toPose.curveX, e);
      curveY = lerp(fromPose.curveY, toPose.curveY, e);
    }

    let opacity: number;
    if (track.kind === "split" || track.kind === "enter") {
      opacity = toPose.opacity * smoothstep(localT / 0.45);
    } else if (track.kind === "exit") {
      opacity = fromPose.opacity * (1 - smoothstep(localT / 0.85));
    } else {
      opacity = lerp(fromPose.opacity, toPose.opacity, e);
    }
    if (opacity <= 0.003) continue;

    const shadow = lerp(fromPose.shadow, toPose.shadow, e);
    const radius = lerp(fromPose.radius, toPose.radius, e);
    const blur = lerp(fromPose.blur, toPose.blur, e);
    const sortDepth =
      pos.z + lerp(fromPose.sortBias, toPose.sortBias, e) + (track.focused ? 10000 : 0);

    pieces.push({
      workId: track.workId,
      image: liveRect?.image ?? track.image,
      matrix: matFromPosQuat(pos, quat),
      width,
      height,
      curveX,
      curveY,
      opacity,
      shadow,
      radius,
      blur,
      sortDepth,
    });
  }

  return pieces;
}

/**
 * Capture the exact mid-flight screen-space & 3D state of every live piece so
 * clicking another view mid-animation seamlessly redirects every piece in flight.
 */
export function captureMidFlight(
  plan: ChoreographyPlan,
  progress: number,
  liveTargets: PieceRect[],
  viewport: Viewport,
): PieceRect[] {
  const sampled = sampleChoreography(plan, progress, liveTargets, viewport);
  const out: PieceRect[] = [];
  for (let i = 0; i < sampled.length; i += 1) {
    const piece = sampled[i]!;
    if (piece.opacity < 0.05) continue;
    const vx = piece.matrix[12]!;
    const vy = piece.matrix[13]!;
    const vz = piece.matrix[14]!;
    const pScale = ORB_PERSPECTIVE / Math.max(40, ORB_PERSPECTIVE - vz);
    out.push({
      workId: piece.workId,
      key: `${piece.workId}#flight-${i}`,
      cx: viewport.width / 2 + vx * pScale,
      cy: viewport.height / 2 + vy * pScale,
      width: piece.width * pScale,
      height: piece.height * pScale,
      opacity: piece.opacity,
      depth: piece.sortDepth,
      matrix: piece.matrix,
      localWidth: piece.width,
      localHeight: piece.height,
      curveX: piece.curveX,
      curveY: piece.curveY,
      radius: piece.radius,
      shadow: piece.shadow,
      blur: piece.blur,
      focused: piece.sortDepth >= 5000,
      image: piece.image,
    });
  }
  return out;
}
