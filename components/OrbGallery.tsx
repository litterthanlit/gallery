"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GalleryCaption } from "@/components/GalleryCaption";
import { works } from "@/data/works";
import { OrbWork } from "@/components/OrbWork";
import { clamp, depthOpacity, easeCameraMove, lerp } from "@/lib/camera";
import { directionFromDelta, type NavDirection } from "@/lib/canvasLayout";
import { createOrbRenderer, type OrbPiece, type OrbRenderer } from "@/lib/orbRenderer";
import { multiply, toCss, toMatrix, type TransformStep } from "@/lib/transform3d";
import {
  clampPitch,
  FACING_POINTER_MIN,
  facingDirection,
  findOrbNeighbor,
  focusDolly,
  focusRise,
  frontTile,
  lerpAngle,
  ORB_PERSPECTIVE,
  orbShape,
  perspectiveScale,
  PITCH_LIMIT,
  placeOnOrb,
  rotatePoint,
  rotationToFront,
  smoothstep,
  SPIN_PITCH_LIMIT,
  tiltScale,
  type OrbTile,
} from "@/lib/orbLayout";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

type OrbPose = { pitch: number; yaw: number; dolly: number };

type Tween = {
  from: OrbPose;
  to: OrbPose;
  fromAmounts: Map<string, number>;
  toKey: string | null;
  start: number;
  duration: number;
};

type Drag = {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastT: number;
  moved: boolean;
  base: OrbPose;
};

const IDLE_PITCH = 0.09;
const IDLE_YAW = 0.45;
const INTRO_SECONDS = 1.3;
const INTRO_SPIN = 0.9;
const FOCUS_DURATION = 490;
const HOP_DURATION = 390;
const UNFOCUS_DURATION = 340;
const FOCUS_DRAG_SENSITIVITY = 0.0022;
const INERTIA_FRICTION = 0.91;
const INERTIA_MIN = 0.02;
const AUTO_SPIN_SPEED = 0.07;
const AUTO_SPIN_DELAY = 2600;
const AUTO_SPIN_RAMP = 1800;
const SWIPE_MIN_DISTANCE = 56;
const DRAG_THRESHOLD = 4;
const HOVER_LIFT = 0.04;
/** Extra height, as a share of the radius, the incoming piece arcs through on a hop. */
const HOP_ARC = 0.3;
/**
 * Share of the focus dim over which an open piece flattens when another
 * piece is opening over it, so on a hop both stay flat on their sharp images.
 */
const DIM_FLATTEN = 0.2;
/** Below this the bend is invisible, so an open piece shows its own (sharp) image. */
const FLAT_BEND = 0.01;
const FOCUS_DIM = 0.88;
const WHEEL_EXIT = 90;
const PINCH_EXIT = 70;

function localTransform(tile: OrbTile, lat: number, rise: number, scale: number) {
  const steps: TransformStep[] = [
    { op: "translate", x: tile.x, y: tile.y, z: tile.z },
    { op: "rotateY", angle: tile.lon },
    { op: "rotateX", angle: lat },
    { op: "translate", x: 0, y: 0, z: rise },
    { op: "scale", s: scale },
  ];
  return { css: toCss(steps), matrix: toMatrix(steps) };
}

// Spinning changes the camera, not the tile's local transform. Only rebuild
// the transforms of pieces that have actually lifted off the surface.
function prepareTile(tile: OrbTile) {
  return {
    ...tile,
    normal: facingDirection(tile.lon, tile.lat),
    rest: localTransform(tile, tile.lat, 0, 1),
  };
}

function dollyRange(radius: number): { min: number; max: number } {
  return { min: -radius * 1.1, max: radius * 0.45 };
}

function clampDolly(value: number, radius: number): number {
  const { min, max } = dollyRange(radius);
  return Math.min(max, Math.max(min, value));
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

type OrbGalleryProps = {
  /** Work id from the URL to open (null = overview). */
  requestedWork: string | null;
  /** Called with the open work's id (or null) whenever focus changes here. */
  onFocusChange: (workId: string | null) => void;
  /** Shared viewport measurement from GalleryApp so switches have zero blank frame. */
  viewport?: Viewport | null;
  /** Imperative handle for snapshots, live targets, and transition handoff. */
  handleRef?: React.RefObject<GalleryViewHandle | null>;
  /** Start visually hidden while TransitionStage animates pieces into place. */
  startHidden?: boolean;
  /** Skip the legacy scale-in intro when TransitionStage drives entry/morphs. */
  skipBuiltInIntro?: boolean;
  /** Stop the automatic spin while paused or browsing the index. */
  paused?: boolean;
};

export function OrbGallery({
  requestedWork,
  onFocusChange,
  viewport: externalViewport,
  handleRef,
  startHidden = false,
  skipBuiltInIntro = false,
  paused = false,
}: OrbGalleryProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<OrbRenderer | null>(null);
  const rigRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);

  const [measuredViewport, setMeasuredViewport] = useState<Viewport | null>(null);
  const viewport = externalViewport ?? measuredViewport;
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [hintVisible, setHintVisible] = useState(true);
  const [isSpinning, setIsSpinning] = useState(false);
  const [transitionActive, setTransitionActiveState] = useState(startHidden);

  const shape = useMemo(
    () => (viewport ? orbShape(viewport.width, viewport.height) : null),
    [viewport],
  );
  // Sizes that don't depend on direction (zoom range, rises) scale with the width.
  const radius = shape?.rx ?? 0;
  const tiles = useMemo(
    () =>
      viewport && shape
        ? placeOnOrb(works, shape, viewport.width, viewport.height).map(prepareTile)
        : [],
    [shape, viewport],
  );

  // Animation state lives in refs; the frame loop reads and paints it.
  const tilesRef = useRef<typeof tiles>([]);
  const shapeRef = useRef({ rx: 0, ry: 0 });
  const viewportSizeRef = useRef<Viewport>({ width: 0, height: 0 });
  const poseRef = useRef<OrbPose>({ pitch: IDLE_PITCH, yaw: IDLE_YAW, dolly: 0 });
  const dollyTargetRef = useRef(0);
  const velocityRef = useRef({ pitch: 0, yaw: 0 });
  const focusAmountsRef = useRef(new Map<string, number>());
  const hoverAmountsRef = useRef(new Map<string, number>());
  const arcAmountsRef = useRef(new Map<string, number>());
  const tweenRef = useRef<Tween | null>(null);
  const introRef = useRef(skipBuiltInIntro ? 1 : 0);
  const transitionActiveRef = useRef(startHidden);
  const initialFocusHandledRef = useRef(false);
  const requestPaintRef = useRef<() => void>(() => {});
  const lastInteractionRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const pausedRef = useRef(paused);
  const focusedKeyRef = useRef<string | null>(null);
  const hoveredKeyRef = useRef<string | null>(null);
  const elementsRef = useRef(new Map<string, HTMLButtonElement>());
  const imagesRef = useRef(new Map<string, HTMLImageElement>());
  const appliedWidthRef = useRef(new Map<string, number>());
  const appliedTransformRef = useRef(new Map<string, string>());
  const appliedOpacityRef = useRef(new Map<string, string>());
  const appliedInteractiveRef = useRef(new Map<string, boolean>());
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; dolly: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClickRef = useRef(false);
  const wheelNavAtRef = useRef(0);
  const wheelExitRef = useRef({ total: 0, at: 0 });
  const onFocusChangeRef = useRef(onFocusChange);
  const focusTileRef = useRef<(key: string) => void>(() => {});
  const unfocusRef = useRef<() => void>(() => {});

  useEffect(() => {
    onFocusChangeRef.current = onFocusChange;
  }, [onFocusChange]);

  useLayoutEffect(() => {
    tilesRef.current = tiles;
    // Dolly is measured in CSS pixels. Preserve the same zoom and focus size
    // when the orb resizes, including changes in the middle of a gesture.
    if (radius > 0 && shapeRef.current.rx > 0 && radius !== shapeRef.current.rx) {
      const ratio = radius / shapeRef.current.rx;
      poseRef.current.dolly *= ratio;
      dollyTargetRef.current *= ratio;
      const tween = tweenRef.current;
      if (tween) {
        tween.from.dolly *= ratio;
        tween.to.dolly *= ratio;
      }
      if (dragRef.current) dragRef.current.base.dolly *= ratio;
      if (pinchRef.current) pinchRef.current.dolly *= ratio;
    }
    // A taller or flatter orb changes each work's latitude, even at the
    // same width. Retarget an opening work as well as a settled one.
    if (shape && shape !== shapeRef.current && focusedKeyRef.current) {
      const tile = tiles.find((item) => item.key === focusedKeyRef.current);
      if (tile) {
        const pitch = -tile.openLat;
        if (tweenRef.current) tweenRef.current.to.pitch = pitch;
        else poseRef.current.pitch = pitch;
        if (dragRef.current) dragRef.current.base.pitch = pitch;
      }
    }
    if (shape) shapeRef.current = shape;
    if (viewport) viewportSizeRef.current = viewport;
    if (!initialFocusHandledRef.current && tiles.length > 0 && radius > 0) {
      initialFocusHandledRef.current = true;
      if (requestedWork && skipBuiltInIntro) {
        const { pitch, yaw } = poseRef.current;
        const copy = frontTile(
          tiles.filter((tile) => tile.id === requestedWork),
          pitch,
          yaw,
        );
        if (copy) {
          const target = rotationToFront(copy.x, copy.y, copy.z);
          const dolly = focusDolly(radius);
          poseRef.current = {
            pitch: clampPitch(target.pitch, PITCH_LIMIT),
            yaw: target.yaw,
            dolly,
          };
          dollyTargetRef.current = dolly;
          focusAmountsRef.current.clear();
          focusAmountsRef.current.set(copy.key, 1);
          focusedKeyRef.current = copy.key;
          setFocusedKey(copy.key);
          setHintVisible(false);
        }
      }
    }
    requestPaintRef.current();
  }, [radius, requestedWork, shape, skipBuiltInIntro, tiles, viewport]);

  // Follow the URL: open the requested work (its copy nearest the front), or
  // return to the overview when it's cleared (e.g. the Back button).
  useEffect(() => {
    if (tiles.length === 0) return;
    const current = focusedKeyRef.current
      ? tiles.find((tile) => tile.key === focusedKeyRef.current)?.id ?? null
      : null;
    if (current === requestedWork) return;
    if (!requestedWork) {
      unfocusRef.current();
      return;
    }
    const { pitch, yaw } = poseRef.current;
    const copy = frontTile(
      tiles.filter((tile) => tile.id === requestedWork),
      pitch,
      yaw,
    );
    if (copy) focusTileRef.current(copy.key);
  }, [requestedWork, tiles]);

  const markInteraction = useCallback(() => {
    lastInteractionRef.current = performance.now();
  }, []);

  const setPose = useCallback((next: OrbPose) => {
    // Spinning stays near side-on, but never snaps back from a steeper tilt
    // left by an open piece; it can only move back toward the range.
    const limit = focusedKeyRef.current
      ? PITCH_LIMIT
      : Math.max(SPIN_PITCH_LIMIT, Math.abs(poseRef.current.pitch));
    const clamped = {
      pitch: clampPitch(next.pitch, limit),
      yaw: next.yaw,
      dolly: clampDolly(next.dolly, shapeRef.current.rx),
    };
    poseRef.current = clamped;
    requestPaintRef.current();
  }, []);

  /** Stop a running tween, landing focus amounts where they were headed. */
  const stopTween = useCallback(() => {
    const tween = tweenRef.current;
    if (!tween) return;
    tweenRef.current = null;
    const amounts = focusAmountsRef.current;
    amounts.clear();
    if (tween.toKey) amounts.set(tween.toKey, 1);
    dollyTargetRef.current = poseRef.current.dolly;
    requestPaintRef.current();
  }, []);

  const animateTo = useCallback(
    (to: OrbPose, toKey: string | null, duration: number) => {
      velocityRef.current = { pitch: 0, yaw: 0 };
      tweenRef.current = {
        from: { ...poseRef.current },
        to: {
          pitch: clampPitch(to.pitch, toKey ? PITCH_LIMIT : SPIN_PITCH_LIMIT),
          yaw: to.yaw,
          dolly: clampDolly(to.dolly, shapeRef.current.rx),
        },
        fromAmounts: new Map(focusAmountsRef.current),
        toKey,
        start: performance.now(),
        duration: reducedMotionRef.current ? 1 : duration,
      };
      requestPaintRef.current();
    },
    [],
  );

  const focusTile = useCallback(
    (key: string) => {
      const tile = tilesRef.current.find((item) => item.key === key);
      if (!tile) return;
      const hopping = focusedKeyRef.current !== null;
      const target = rotationToFront(tile.x, tile.y, tile.z);
      focusedKeyRef.current = key;
      wheelExitRef.current.total = 0;
      if (document.activeElement?.classList.contains("orb-work")) {
        elementsRef.current.get(key)?.focus({ preventScroll: true });
      }
      setFocusedKey(key);
      setHintVisible(false);
      onFocusChangeRef.current(tile.id);
      markInteraction();
      animateTo(
        { ...target, dolly: focusDolly(shapeRef.current.rx) },
        key,
        hopping ? HOP_DURATION : FOCUS_DURATION,
      );
    },
    [animateTo, markInteraction],
  );

  const unfocus = useCallback(() => {
    if (focusedKeyRef.current === null) return;
    focusedKeyRef.current = null;
    setFocusedKey(null);
    onFocusChangeRef.current(null);
    markInteraction();
    const current = poseRef.current;
    animateTo({ ...current, dolly: 0 }, null, UNFOCUS_DURATION);
  }, [animateTo, markInteraction]);

  useEffect(() => {
    focusTileRef.current = focusTile;
    unfocusRef.current = unfocus;
  }, [focusTile, unfocus]);

  const hop = useCallback(
    (direction: NavDirection) => {
      const current = focusedKeyRef.current;
      if (!current) return;
      const { pitch, yaw } = tweenRef.current?.to ?? poseRef.current;
      const list = tilesRef.current;
      const neighbor =
        findOrbNeighbor(list, current, direction, pitch, yaw) ??
        (() => {
          // Nothing visible that way — step through the catalog instead.
          const from = list.find((tile) => tile.key === current);
          if (!from) return null;
          const index = works.findIndex((work) => work.id === from.id);
          const step = direction === "left" || direction === "up" ? -1 : 1;
          const nextId = works[(index + step + works.length) % works.length]?.id;
          return list.find((tile) => tile.id === nextId) ?? null;
        })();
      if (neighbor) focusTile(neighbor.key);
    },
    [focusTile],
  );

  const spinBy = useCallback(
    (dPitch: number, dYaw: number) => {
      const current = tweenRef.current?.to ?? poseRef.current;
      markInteraction();
      setHintVisible(false);
      animateTo(
        { pitch: current.pitch + dPitch, yaw: current.yaw + dYaw, dolly: current.dolly },
        null,
        260,
      );
    },
    [animateTo, markInteraction],
  );

  // The WebGL surface, hit targets and view-switch animation share one camera.
  const readFrame = useCallback(() => {
    const { pitch, dolly } = poseRef.current;
    const intro = easeOutCubic(introRef.current);
    const yaw = poseRef.current.yaw - (1 - intro) * INTRO_SPIN;
    const amounts = focusAmountsRef.current;
    const focused = focusedKeyRef.current;
    // One work closes as another opens. Their combined weight keeps the
    // background steady even when another hop interrupts the first.
    let dim = 0;
    for (const value of amounts.values()) dim += value;
    dim = Math.min(1, dim);

    // Only the overview needs tilt compensation. An open work has its own fit.
    const fit = lerp(tiltScale(shapeRef.current, pitch), 1, dim);
    const spread = (0.55 + 0.45 * intro) * fit;
    const rigSteps: TransformStep[] = [{ op: "translate", x: 0, y: 0, z: dolly }];
    const stageSteps: TransformStep[] = [
      { op: "rotateX", angle: pitch },
      { op: "rotateY", angle: yaw },
      { op: "scale", s: spread },
    ];
    const camera = toMatrix([...rigSteps, ...stageSteps]);
    // Project the unlifted surface onto the camera's depth axis. Ignoring the
    // dolly keeps the same work in focus as the visitor zooms in or out.
    const depth = (point: { x: number; y: number; z: number }) =>
      point.x * camera[2]! + point.y * camera[6]! + point.z * camera[10]!;
    let front = 0;
    for (const tile of tilesRef.current) front = Math.max(front, depth(tile));

    const opacityFor = (tile: OrbTile, hover: number, shade: number, amount: number) => {
      const surface = depthOpacity(depth(tile) / front, "orb", hover);
      const fade = Math.max(0, (shade - DIM_FLATTEN) / (1 - DIM_FLATTEN));
      return lerp(surface * (1 - FOCUS_DIM * fade), 1, amount) * Math.min(1, intro * 1.25);
    };
    return {
      pitch, yaw, dolly, intro, spread, amounts, focused, dim,
      rigSteps, stageSteps, camera, depth, opacityFor,
    };
  }, []);

  /**
   * Write every tile's transform straight to the DOM and draw the bent pieces.
   * Returns true while hover or hop easing is pending.
   */
  const paint = useCallback((dt: number): boolean => {
    const rig = rigRef.current;
    const stage = stageRef.current;
    const list = tilesRef.current;
    const r = shapeRef.current.rx;
    if (!rig || !stage || list.length === 0 || r === 0) return false;

    const {
      pitch, yaw, dolly, intro, spread, amounts, focused, dim,
      rigSteps, stageSteps, camera, depth, opacityFor,
    } = readFrame();
    // Keep the highlight while a hovered piece travels into focus.
    const highlighted = focused ?? hoveredKeyRef.current;
    rig.style.transform = toCss(rigSteps);
    stage.style.transform = toCss(stageSteps);
    const renderer = rendererRef.current?.ready ? rendererRef.current : null;
    const pieces: OrbPiece[] = [];

    let settling = false;
    const approach = (eased: Map<string, number>, key: string, target: number, rate: number) => {
      let value = eased.get(key) ?? 0;
      if (value === target) return value;
      value += (target - value) * (reducedMotionRef.current ? 1 : 1 - Math.exp(-dt * rate));
      if (Math.abs(target - value) < 0.01) value = target;
      else settling = true;
      eased.set(key, value);
      return value;
    };
    let titleTile: OrbTile | null = null;
    let titleWidth = 0;
    let titlePoint = { x: 0, y: 0, z: 0 };

    for (const tile of list) {
      const el = elementsRef.current.get(tile.key);
      if (!el) continue;

      const facing = (depth(tile.normal) / spread + 1) / 2;
      const amount = amounts.get(tile.key) ?? 0;

      const hover = approach(hoverAmountsRef.current, tile.key, tile.key === highlighted ? 1 : 0, 30);
      // Eased so the arc settles rather than drops when focus moves mid-hop.
      const arc = approach(
        arcAmountsRef.current,
        tile.key,
        tile.key === focused && amounts.size > 1 ? 1 : 0,
        10,
      );

      const resting = tile.tileWidth * (1 + HOVER_LIFT * hover);
      const width = lerp(resting, tile.focusWidth, amount);
      const shade = Math.max(0, dim - amount);
      const opacity = opacityFor(tile, hover, shade, amount);
      // Opening, a piece peels off the orb: it flattens and rises clear of
      // its neighbours, which would otherwise poke through it. The pieces
      // also bend into the orb as it first appears.
      const peel = 1 - (1 - amount) ** 3;
      const bend =
        (1 - peel) *
        (amount > 0 ? 1 - smoothstep(shade / DIM_FLATTEN) : 1) *
        smoothstep((intro - 0.45) / 0.55);

      // Lay out at focus size while (un)focusing so the image stays sharp; the
      // transform only ever scales down.
      const layoutWidth = amount > 0 ? tile.focusWidth : tile.tileWidth;
      if (appliedWidthRef.current.get(tile.key) !== layoutWidth) {
        appliedWidthRef.current.set(tile.key, layoutWidth);
        const layoutHeight = layoutWidth / tile.aspect;
        el.style.width = `${layoutWidth}px`;
        el.style.height = `${layoutHeight}px`;
        el.style.marginLeft = `${-layoutWidth / 2}px`;
        el.style.marginTop = `${-layoutHeight / 2}px`;
      }

      // Enlarge hovered tiles in place so the rim stays under the pointer.
      // On a hop the incoming piece arcs higher, passing in front of the outgoing
      // one rather than through it. Opening, a piece turns to face straight
      // out from the centre, so it lands face-on once the orb turns it to the
      // front.
      const scale = width / layoutWidth;
      const rise = focusRise(r) * peel + r * HOP_ARC * arc * Math.sin(Math.PI * amount);
      const lat = lerp(tile.lat, tile.openLat, peel);
      const local = amount || hover ? localTransform(tile, lat, rise, scale) : tile.rest;
      const transform = local.css;
      if (appliedTransformRef.current.get(tile.key) !== transform) {
        appliedTransformRef.current.set(tile.key, transform);
        el.style.transform = transform;
      }
      // WebGL draws the piece bent, under its (empty) button. Open and flat,
      // the piece shows its own image instead: the sharp layer, or the video.
      const image = imagesRef.current.get(tile.key);
      const onCanvas = renderer !== null && image !== undefined && !(amount > 0 && bend < FLAT_BEND);
      // The empty hit target never needs per-frame opacity writes.
      const opacityValue = onCanvas ? "1" : opacity.toFixed(3);
      if (appliedOpacityRef.current.get(tile.key) !== opacityValue) {
        appliedOpacityRef.current.set(tile.key, opacityValue);
        el.style.opacity = opacityValue;
      }

      if (onCanvas !== el.hasAttribute("data-gl")) el.toggleAttribute("data-gl", onCanvas);
      if (onCanvas) {
        pieces.push({
          image,
          matrix: multiply(camera, local.matrix),
          width: layoutWidth,
          height: layoutWidth / tile.aspect,
          // The surface's curvature where the piece sits, risen off it, in
          // the piece's own (scaled) pixels.
          curveX: (bend * scale * tile.curveX) / (1 + rise * tile.curveX),
          curveY: (bend * scale * tile.curveY) / (1 + rise * tile.curveY),
          opacity,
        });
      }

      const interactive =
        focused === null
          ? facing >= FACING_POINTER_MIN && intro > 0.85
          : tile.key === focused;
      if (appliedInteractiveRef.current.get(tile.key) !== interactive) {
        appliedInteractiveRef.current.set(tile.key, interactive);
        el.style.pointerEvents = interactive ? "auto" : "none";
        el.tabIndex = interactive ? 0 : -1;
      }

      if (tile.key === focused) {
        titleTile = tile;
        titleWidth = width;
        const out = facingDirection(tile.lon, lat);
        titlePoint = rotatePoint(
          tile.x + out.x * rise,
          tile.y + out.y * rise,
          tile.z + out.z * rise,
          pitch,
          yaw,
        );
      }
    }

    if (renderer) {
      const { width, height } = viewportSizeRef.current;
      renderer.draw({ width, height, perspective: ORB_PERSPECTIVE, pieces });
    }

    const title = titleRef.current;
    if (title) {
      if (titleTile) {
        const { width: vw, height: vh } = viewportSizeRef.current;
        const scale = perspectiveScale(titlePoint.z * spread + dolly);
        const x = vw / 2 + titlePoint.x * spread * scale;
        const y =
          vh / 2 +
          titlePoint.y * spread * scale +
          (titleWidth / titleTile.aspect / 2) * spread * scale +
          22;
        const reveal = Math.min(1, Math.max(0, ((amounts.get(titleTile.key) ?? 0) - 0.6) / 0.4));
        title.style.transform = `translate3d(${x.toFixed(1)}px, ${(y + (1 - reveal) * 8).toFixed(1)}px, 0) translateX(-50%)`;
        title.style.opacity = reveal.toFixed(3);
      } else {
        title.style.opacity = "0";
      }
    }

    return settling;
  }, [readFrame]);

  const computePieceRects = useCallback((): PieceRect[] => {
    const list = tilesRef.current;
    const r = shapeRef.current.rx;
    const { width: vw, height: vh } = viewportSizeRef.current;
    if (list.length === 0 || r === 0 || vw < 20) return [];

    const { intro, amounts, focused, dim, camera, opacityFor } = readFrame();
    const out: PieceRect[] = [];

    for (let i = 0; i < list.length; i += 1) {
      const tile = list[i]!;
      const amount = amounts.get(tile.key) ?? 0;
      const hover = hoverAmountsRef.current.get(tile.key) ?? 0;
      const arc = arcAmountsRef.current.get(tile.key) ?? 0;

      const resting = tile.tileWidth * (1 + HOVER_LIFT * hover);
      const width = lerp(resting, tile.focusWidth, amount);
      const shade = Math.max(0, dim - amount);
      const opacity = opacityFor(tile, hover, shade, amount);

      const peel = 1 - (1 - amount) ** 3;
      const bend =
        (1 - peel) *
        (amount > 0 ? 1 - smoothstep(shade / DIM_FLATTEN) : 1) *
        smoothstep((intro - 0.45) / 0.55);

      const layoutWidth = amount > 0 ? tile.focusWidth : tile.tileWidth;
      const layoutHeight = layoutWidth / tile.aspect;
      const scale = width / layoutWidth;
      const rise = focusRise(r) * peel + r * HOP_ARC * arc * Math.sin(Math.PI * amount);
      const lat = lerp(tile.lat, tile.openLat, peel);
      const local = amount || hover ? localTransform(tile, lat, rise, scale) : tile.rest;
      const matrix = multiply(camera, local.matrix);
      const vz = matrix[14]!;
      const pScale = perspectiveScale(vz);
      const matScale = Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!) || 1;
      const isFlatOpen = amount > 0 && bend < FLAT_BEND;

      out.push({
        workId: tile.id,
        key: tile.key,
        cx: vw / 2 + matrix[12]! * pScale,
        cy: vh / 2 + matrix[13]! * pScale,
        width: layoutWidth * matScale * pScale,
        height: layoutHeight * matScale * pScale,
        opacity,
        depth: vz,
        matrix,
        localWidth: layoutWidth,
        localHeight: layoutHeight,
        curveX: (bend * scale * tile.curveX) / (1 + rise * tile.curveX),
        curveY: (bend * scale * tile.curveY) / (1 + rise * tile.curveY),
        radius: isFlatOpen ? 1 : 0,
        shadow: isFlatOpen ? 1 : 0,
        focused: tile.key === focused,
        order: i,
        image: imagesRef.current.get(tile.key),
      });
    }
    return out;
  }, [readFrame]);

  useImperativeHandle(
    handleRef,
    () => ({
      captureSnapshot: computePieceRects,
      getTargets: computePieceRects,
      setTransitionActive(active: boolean) {
        transitionActiveRef.current = active;
        setTransitionActiveState(active);
        if (viewportRef.current) {
          viewportRef.current.classList.toggle("is-transition-hidden", active);
        }
      },
      onTransitionComplete() {
        lastInteractionRef.current = performance.now();
        paint(0);
        requestPaintRef.current();
      },
    }),
    [computePieceRects, paint],
  );

  // Measure when standalone; when GalleryApp provides `viewport`, skip duplicate observer.
  useEffect(() => {
    if (externalViewport !== undefined) return;
    const el = viewportRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setMeasuredViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [externalViewport]);

  // Without WebGL 2 (or while its context is lost) pieces show their own flat images.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = createOrbRenderer(canvas);
    rendererRef.current = renderer;
    const repaint = () => {
      requestPaintRef.current();
    };
    canvas.addEventListener("webglcontextlost", repaint);
    canvas.addEventListener("webglcontextrestored", repaint);
    repaint();
    return () => {
      canvas.removeEventListener("webglcontextlost", repaint);
      canvas.removeEventListener("webglcontextrestored", repaint);
      renderer?.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedMotionRef.current = query.matches;
      if (query.matches) introRef.current = 1;
      requestPaintRef.current();
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
    if (paused) velocityRef.current = { pitch: 0, yaw: 0 };
    requestPaintRef.current();
  }, [paused]);

  // Sleep between changes. An idle timer restarts drift without polling every
  // frame, and image load events wake the renderer when a texture is ready.
  useEffect(() => {
    let raf = 0;
    let idleTimer = 0;
    let last = performance.now();
    lastInteractionRef.current = last;

    const frame = (now: number) => {
      raf = 0;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const reduced = reducedMotionRef.current;

      if (tilesRef.current.length > 0 && introRef.current < 1) {
        introRef.current = reduced ? 1 : Math.min(1, introRef.current + dt / INTRO_SECONDS);
        if (introRef.current < 1) requestPaintRef.current();
      }

      const tween = tweenRef.current;
      const pose = poseRef.current;
      if (tween) {
        const t = reduced ? 1 : Math.max(0, Math.min(1, (now - tween.start) / tween.duration));
        const turning = !tween.toKey && tween.fromAmounts.size === 0;
        const eased = turning ? easeOutCubic(t) : easeCameraMove(t);
        poseRef.current = {
          pitch: lerp(tween.from.pitch, tween.to.pitch, eased),
          // Repeated key presses can queue more than half a turn. Preserve its direction.
          yaw: (turning ? lerp : lerpAngle)(tween.from.yaw, tween.to.yaw, eased),
          dolly: lerp(tween.from.dolly, tween.to.dolly, eased),
        };
        const amounts = focusAmountsRef.current;
        amounts.clear();
        for (const [key, value] of tween.fromAmounts) {
          if (key !== tween.toKey) amounts.set(key, value * (1 - eased));
        }
        if (tween.toKey) {
          const from = tween.fromAmounts.get(tween.toKey) ?? 0;
          amounts.set(tween.toKey, lerp(from, 1, eased));
        }
        if (t >= 1) {
          tweenRef.current = null;
          amounts.clear();
          if (tween.toKey) amounts.set(tween.toKey, 1);
          dollyTargetRef.current = poseRef.current.dolly;
        }
        requestPaintRef.current();
      } else if (!dragRef.current && !pinchRef.current && !transitionActiveRef.current) {
        const velocity = velocityRef.current;
        const speed = Math.hypot(velocity.pitch, velocity.yaw);
        let next = pose;
        if (speed > INERTIA_MIN && !reduced) {
          const decay = Math.pow(INERTIA_FRICTION, dt * 60);
          velocity.pitch *= decay;
          velocity.yaw *= decay;
          next = {
            ...next,
            pitch: next.pitch + velocity.pitch * dt,
            yaw: next.yaw + velocity.yaw * dt,
          };
        } else if (
          !reduced &&
          !pausedRef.current &&
          focusedKeyRef.current === null &&
          hoveredKeyRef.current === null
        ) {
          const idleFor = now - lastInteractionRef.current;
          if (idleFor > AUTO_SPIN_DELAY) {
            const ramp = Math.min(1, (idleFor - AUTO_SPIN_DELAY) / AUTO_SPIN_RAMP);
            next = {
              ...next,
              yaw: next.yaw + AUTO_SPIN_SPEED * ramp * dt,
              pitch: next.pitch + (IDLE_PITCH - next.pitch) * Math.min(1, dt * 0.5) * ramp,
            };
          } else {
            idleTimer = window.setTimeout(requestPaintRef.current, AUTO_SPIN_DELAY - idleFor + 1);
          }
        }
        const dollyGap = dollyTargetRef.current - next.dolly;
        if (Math.abs(dollyGap) > 0.1) {
          next = { ...next, dolly: next.dolly + dollyGap * (reduced ? 1 : Math.min(1, dt * 12)) };
        }
        if (next !== pose) setPose(next);
      }

      if (!transitionActiveRef.current && paint(dt)) requestPaintRef.current();
    };

    requestPaintRef.current = () => {
      window.clearTimeout(idleTimer);
      if (!raf) raf = requestAnimationFrame(frame);
    };
    requestPaintRef.current();
    return () => {
      requestPaintRef.current = () => {};
      window.clearTimeout(idleTimer);
      cancelAnimationFrame(raf);
    };
  }, [paint, setPose]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isTypingTarget(event.target) || document.querySelector("dialog[open]")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === "Enter" || event.key === " ") suppressClickRef.current = false;
    if (event.key === "Escape") {
      unfocus();
      return;
    }

    const arrows: Record<string, NavDirection> = {
      ArrowRight: "right",
      ArrowLeft: "left",
      ArrowDown: "down",
      ArrowUp: "up",
    };
    const direction = arrows[event.key];

    if (focusedKeyRef.current) {
      if (direction) {
        event.preventDefault();
        hop(direction);
      }
      return;
    }

    if (direction) {
      event.preventDefault();
      if (viewportRef.current?.contains(document.activeElement)) {
        viewportRef.current.focus({ preventScroll: true });
      }
      if (direction === "left") spinBy(0, 0.55);
      else if (direction === "right") spinBy(0, -0.55);
      else if (direction === "up") spinBy(0.32, 0);
      else spinBy(-0.32, 0);
      return;
    }

    if (
      (event.key === "Enter" || event.key === " ") &&
      (document.activeElement === viewportRef.current || document.activeElement === document.body)
    ) {
      event.preventDefault();
      const { pitch, yaw } = tweenRef.current?.to ?? poseRef.current;
      const tile = frontTile(tilesRef.current, pitch, yaw);
      if (tile) focusTile(tile.key);
    }
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      setHintVisible(false);
      markInteraction();
      velocityRef.current = { yaw: 0, pitch: 0 };
      const absX = Math.abs(event.deltaX);
      const absY = Math.abs(event.deltaY);

      if (focusedKeyRef.current) {
        if (absX > absY && absX > 12) {
          const now = performance.now();
          if (now - wheelNavAtRef.current < 420) return;
          wheelNavAtRef.current = now;
          hop(event.deltaX > 0 ? "right" : "left");
          return;
        }
        // Scrolling "out" past a small threshold backs out of focus.
        const now = performance.now();
        const exit = wheelExitRef.current;
        if (now - exit.at > 220) exit.total = 0;
        exit.at = now;
        exit.total = Math.max(0, exit.total + event.deltaY * (event.ctrlKey ? 3 : 1));
        if (exit.total > WHEEL_EXIT) {
          exit.total = 0;
          unfocus();
        }
        return;
      }

      // Let the tail of a trackpad scroll finish closing the current work.
      if (tweenRef.current?.toKey === null && tweenRef.current.fromAmounts.size && absY >= absX) return;
      stopTween();
      if (absX > absY) {
        setPose({ ...poseRef.current, yaw: poseRef.current.yaw - event.deltaX * 0.004 });
        return;
      }
      const zoom = event.deltaY * (event.ctrlKey ? 2.4 : 0.6);
      dollyTargetRef.current = clampDolly(dollyTargetRef.current - zoom, shapeRef.current.rx);
      requestPaintRef.current();
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [hop, markInteraction, setPose, stopTween, unfocus]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const pointers = pointersRef.current;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    markInteraction();

    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      velocityRef.current = { pitch: 0, yaw: 0 };
      if (!focusedKeyRef.current) stopTween();
      else if (dragRef.current?.moved) focusTile(focusedKeyRef.current);
      pinchRef.current = {
        distance: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        dolly: poseRef.current.dolly,
      };
      dragRef.current = null;
      suppressClickRef.current = true;
      setIsSpinning(false);
      return;
    }
    if (pointers.size > 2) return;

    suppressClickRef.current = false;
    // Grabbing the globe catches it mid-spin.
    velocityRef.current = { pitch: 0, yaw: 0 };
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      lastT: event.timeStamp,
      moved: false,
      base: { ...poseRef.current },
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    const pinch = pinchRef.current;
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const delta = distance - pinch.distance;
      setHintVisible(false);
      markInteraction();
      if (focusedKeyRef.current) {
        if (delta < -PINCH_EXIT) {
          pinchRef.current = { distance, dolly: 0 };
          unfocus();
        }
        return;
      }
      stopTween();
      const dolly = clampDolly(pinch.dolly + delta * 0.8, shapeRef.current.rx);
      dollyTargetRef.current = dolly;
      setPose({ ...poseRef.current, dolly });
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const now = event.timeStamp;
    const totalX = event.clientX - drag.startX;
    const totalY = event.clientY - drag.startY;

    if (!drag.moved) {
      if (Math.hypot(totalX, totalY) <= DRAG_THRESHOLD) return;
      drag.moved = true;
      suppressClickRef.current = true;
      // Capture only once it's a drag so plain taps still click their tile.
      event.currentTarget.setPointerCapture(event.pointerId);
      stopTween();
      drag.base = { ...poseRef.current };
      setHintVisible(false);
      setIsSpinning(true);
    }

    markInteraction();
    if (focusedKeyRef.current) {
      // Rubber-band: the globe leans with the finger, then hops or settles.
      setPose({
        pitch: drag.base.pitch - totalY * FOCUS_DRAG_SENSITIVITY,
        yaw: drag.base.yaw + totalX * FOCUS_DRAG_SENSITIVITY,
        dolly: drag.base.dolly,
      });
    } else {
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      const seconds = Math.max(0.008, (now - drag.lastT) / 1000);
      const current = poseRef.current;
      // Follow the finger in screen pixels, including on a zoomed-in globe.
      const radius = shapeRef.current.rx;
      const sensitivity = 1.25 / Math.max(1, radius * perspectiveScale(radius + current.dolly));
      const yawDelta = dx * sensitivity;
      const pitchDelta = -dy * sensitivity;
      const velocity = velocityRef.current;
      velocity.yaw = clamp(lerp(velocity.yaw, yawDelta / seconds, 0.6), -3.5, 3.5);
      velocity.pitch = clamp(lerp(velocity.pitch, pitchDelta / seconds, 0.6), -1.6, 1.6);
      setPose({
        pitch: current.pitch + pitchDelta,
        yaw: current.yaw + yawDelta,
        dolly: current.dolly,
      });
    }
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    drag.lastT = now;
  };

  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    if (!pointers.delete(event.pointerId)) return;
    requestPaintRef.current();

    if (pinchRef.current) {
      if (pointers.size < 2) pinchRef.current = null;
      dragRef.current = null;
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setIsSpinning(false);
    if (!drag.moved) return;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const focused = focusedKeyRef.current;
    if (focused) {
      const direction = directionFromDelta(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
        SWIPE_MIN_DISTANCE,
      );
      if (direction && event.type !== "pointercancel") hop(direction);
      else focusTile(focused);
      return;
    }

    // A pause before release means the fling has already stopped.
    if (event.type === "pointercancel" || reducedMotionRef.current || event.timeStamp - drag.lastT > 90) {
      velocityRef.current = { pitch: 0, yaw: 0 };
    }
  };

  const onBackgroundClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    unfocus();
  };

  const onSelect = useCallback(
    (key: string) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      if (focusedKeyRef.current === key) unfocus();
      else focusTile(key);
    },
    [focusTile, unfocus],
  );

  const onHover = useCallback((key: string | null) => {
    hoveredKeyRef.current = key;
    setHoveredKey(key);
    if (key) lastInteractionRef.current = performance.now();
    requestPaintRef.current();
  }, []);

  const register = useCallback((key: string, el: HTMLButtonElement | null) => {
    const image = el?.querySelector<HTMLImageElement>("img.canvas-work-image");
    if (el) {
      elementsRef.current.set(key, el);
    } else {
      elementsRef.current.delete(key);
    }
    if (image) {
      imagesRef.current.set(key, image);
    } else {
      imagesRef.current.delete(key);
    }
    appliedWidthRef.current.delete(key);
    appliedTransformRef.current.delete(key);
    appliedOpacityRef.current.delete(key);
    appliedInteractiveRef.current.delete(key);
    requestPaintRef.current();
  }, []);

  const focusedTile = focusedKey
    ? tiles.find((tile) => tile.key === focusedKey) ?? null
    : null;
  const hoveredTile =
    !focusedTile && hoveredKey
      ? tiles.find((tile) => tile.key === hoveredKey) ?? null
      : null;
  return (
    <>
      <div
        ref={viewportRef}
        className={`canvas-viewport orb-viewport${isSpinning ? " is-panning" : ""}${focusedTile ? " is-focused" : ""}${transitionActive ? " is-transition-hidden" : ""}`}
        style={{ perspective: `${ORB_PERSPECTIVE}px` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onLoadCapture={() => requestPaintRef.current()}
        onClick={onBackgroundClick}
        tabIndex={0}
        role="application"
        aria-roledescription="3D gallery"
        aria-label="Art orb"
        aria-describedby="orb-instructions"
      >
        <p id="orb-instructions" className="sr-only">
          Arrow keys spin the orb. Enter opens the piece facing you. Tab moves
          between visible pieces. In a piece, arrow keys move to neighbors and
          Escape returns to the orb.
        </p>
        <canvas ref={canvasRef} className="orb-canvas" aria-hidden="true" />
        <div ref={rigRef} className="orb-rig">
          <div ref={stageRef} className="orb-stage">
            {tiles.map((tile) => (
              <OrbWork
                key={tile.key}
                tile={tile}
                focused={tile.key === focusedKey}
                register={register}
                onSelect={onSelect}
                onHover={onHover}
              />
            ))}
          </div>
        </div>
      </div>

      <GalleryCaption
        titleRef={titleRef}
        view="orb"
        focused={focusedTile}
        hovered={transitionActive ? null : hoveredTile}
        showHint={!transitionActive && hintVisible}
        onClose={unfocus}
        onNavigate={hop}
      />
    </>
  );
}
