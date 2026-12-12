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
import { lerpAngle, ORB_PERSPECTIVE } from "@/lib/orbLayout";
import {
  clampPitch,
  createRingProjector,
  frontTile,
  INITIAL_YAW,
  placeOnRing,
  RELIEF,
  restPitch,
  ringView,
  swell,
  yawToFront,
  type Projected,
  type RingPose,
  type RingTile,
  type RingView,
} from "@/lib/ringLayout";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

type Tween = {
  from: RingPose;
  to: RingPose;
  fromAmounts: Map<string, number>;
  toKey: string | null;
  start: number;
  duration: number;
};

type TileElement = {
  button: HTMLButtonElement;
  image?: HTMLImageElement;
  depth: number;
  width?: number;
  opacity?: number;
  layer?: number;
  interactive?: boolean;
};

type SwipeOffset = {
  key: string;
  x: number;
  y: number;
  release: number | null;
  scale: number;
};

type Drag = {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastT: number;
  moved: boolean;
  base: RingPose;
};

const INTRO_SECONDS = 1.8;
const INTRO_SPIN = 0.7;
const FOCUS_PITCH = 0.16;
const FOCUS_DURATION = 490;
const HOP_DURATION = 390;
const UNFOCUS_DURATION = 340;
const PITCH_SENSITIVITY = 0.0028;
const FOCUS_DRAG_SENSITIVITY = 0.0018;
const INERTIA_FRICTION = 0.91;
const INERTIA_MIN = 0.01;
const AUTO_SPIN_SPEED = 0.045;
const AUTO_SPIN_DELAY = 2600;
const AUTO_SPIN_RAMP = 1800;
const SWIPE_MIN_DISTANCE = 56;
const DRAG_THRESHOLD = 4;
const HOVER_LIFT = 0.055;
const FOCUS_DIM = 0.85;
const WHEEL_EXIT = 90;
const PINCH_EXIT = 70;

// Turn the prints along the rim, flattening them as they come forward.
function tileTilt(x: number, radius: number, focus: number) {
  // Account for the off-axis camera too. Even zoomed in on a wide display,
  // the outermost prints must never show their reverse side.
  const limit = 1.22 - Math.atan(Math.abs(x) / ORB_PERSPECTIVE);
  const tilt = Math.sign(x) * Math.min(limit, 0.78 * Math.abs(x) / radius);
  return tilt * (1 - focus);
}

function clampDolly(value: number, radius: number): number {
  return Math.min(radius * 0.55, Math.max(-radius * 0.7, value));
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

type RingGalleryProps = {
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
  /** Skip the legacy fade-in intro when TransitionStage drives entry/morphs. */
  skipBuiltInIntro?: boolean;
  /** Freeze the idle spin and swell while retaining direct interaction. */
  paused?: boolean;
};

export function RingGallery({
  requestedWork,
  onFocusChange,
  viewport: externalViewport,
  handleRef,
  startHidden = false,
  skipBuiltInIntro = false,
  paused = false,
}: RingGalleryProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);

  const [measuredViewport, setMeasuredViewport] = useState<Viewport | null>(null);
  const viewport = externalViewport ?? measuredViewport;
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [hintVisible, setHintVisible] = useState(true);
  const [isSpinning, setIsSpinning] = useState(false);
  const [transitionActive, setTransitionActiveState] = useState(startHidden);

  const compact = (viewport?.width ?? 1200) < 640;
  const view = useMemo(
    () => (viewport ? ringView(viewport.width, viewport.height) : null),
    [viewport],
  );
  const tiles = useMemo(
    () => (viewport ? placeOnRing(works, viewport.width, viewport.height) : []),
    [viewport],
  );

  // Animation state lives in refs; the frame loop reads and paints it.
  const tilesRef = useRef<RingTile[]>([]);
  const viewRef = useRef<RingView | null>(null);
  const viewportSizeRef = useRef<Viewport>({ width: 0, height: 0 });
  const poseRef = useRef<RingPose>({ yaw: INITIAL_YAW, pitch: 0.26, dolly: 0 });
  const restPitchRef = useRef(0.26);
  const dollyTargetRef = useRef(0);
  const velocityRef = useRef({ yaw: 0, pitch: 0 });
  const focusAmountsRef = useRef(new Map<string, number>());
  const hoverAmountsRef = useRef(new Map<string, number>());
  const tweenRef = useRef<Tween | null>(null);
  const introRef = useRef(skipBuiltInIntro ? 1 : 0);
  const transitionActiveRef = useRef(startHidden);
  const initialFocusHandledRef = useRef(false);
  const clockRef = useRef(0);
  const requestFrameRef = useRef<() => void>(() => {});
  const lastInteractionRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const pausedRef = useRef(paused);
  const focusedKeyRef = useRef<string | null>(null);
  const hoveredKeyRef = useRef<string | null>(null);
  const elementsRef = useRef(new Map<string, TileElement>());
  const layersRef = useRef<TileElement[]>([]);
  const targetsRef = useRef<PieceRect[] | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; dolly: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const swipeRef = useRef<SwipeOffset | null>(null);
  const suppressClickRef = useRef(false);
  const wheelNavAtRef = useRef(0);
  const wheelExitRef = useRef({ total: 0, at: 0, closing: false });
  const onFocusChangeRef = useRef(onFocusChange);
  const focusTileRef = useRef<(key: string) => void>(() => {});
  const unfocusRef = useRef<() => void>(() => {});
  const projectedRef = useRef<Projected>({ x: 0, y: 0, side: 0, along: 0, depth: 0, scale: 1 });
  const compactRef = useRef(compact);

  useEffect(() => {
    onFocusChangeRef.current = onFocusChange;
  }, [onFocusChange]);

  useLayoutEffect(() => {
    pausedRef.current = paused;
    if (paused) velocityRef.current = { yaw: 0, pitch: 0 };
    requestFrameRef.current();
  }, [paused]);

  useLayoutEffect(() => {
    if (!viewport || !view) return;
    const previous = viewRef.current;
    const first = previous === null;
    if (previous && previous.radius > 0 && previous.radius !== view.radius) {
      // Dolly is in world pixels. Keep zoom proportional on rotation or resize,
      // including a gesture or focus transition in progress.
      const ratio = view.radius / previous.radius;
      poseRef.current.dolly *= ratio;
      dollyTargetRef.current *= ratio;
      const tween = tweenRef.current;
      if (tween) {
        tween.from.dolly *= ratio;
        tween.to.dolly *= ratio;
      }
      if (pinchRef.current) pinchRef.current.dolly *= ratio;
      if (dragRef.current) dragRef.current.base.dolly *= ratio;
    }
    targetsRef.current = null;
    tilesRef.current = tiles;
    viewRef.current = view;
    const previousSize = viewportSizeRef.current;
    const previousPitch = restPitch(previousSize.width, previousSize.height);
    viewportSizeRef.current = viewport;
    compactRef.current = viewport.width < 640;
    const pitch = restPitch(viewport.width, viewport.height);
    if (first || pitch !== previousPitch || focusedKeyRef.current === null) {
      restPitchRef.current = pitch;
    }
    if (first) {
      poseRef.current.pitch = pitch;
    } else if (pitch !== previousPitch && focusedKeyRef.current === null) {
      // Keep user tilt relative to the new orientation even with drift off.
      const overview = tweenRef.current?.to ?? poseRef.current;
      overview.pitch = clampPitch(overview.pitch + pitch - previousPitch);
    }
    // If mounted with a work already open (e.g. switching views while focused),
    // snap straight to its open pose so the morph lands directly on it.
    if (!initialFocusHandledRef.current && tiles.length > 0) {
      initialFocusHandledRef.current = true;
      if (requestedWork && skipBuiltInIntro) {
        const copy = frontTile(
          tiles.filter((tile) => tile.id === requestedWork),
          poseRef.current.yaw,
        );
        if (copy) {
          restPitchRef.current = pitch;
          poseRef.current = {
            yaw: yawToFront(copy.angle),
            pitch: FOCUS_PITCH,
            dolly: view.radius * 0.3,
          };
          dollyTargetRef.current = view.radius * 0.3;
          focusAmountsRef.current.clear();
          focusAmountsRef.current.set(copy.key, 1);
          focusedKeyRef.current = copy.key;
          setFocusedKey(copy.key);
          setHintVisible(false);
        }
      }
    }
    requestFrameRef.current();
  }, [requestedWork, skipBuiltInIntro, tiles, view, viewport]);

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
    const copy = frontTile(
      tiles.filter((tile) => tile.id === requestedWork),
      poseRef.current.yaw,
    );
    if (copy) focusTileRef.current(copy.key);
  }, [requestedWork, tiles]);

  const markInteraction = useCallback(() => {
    lastInteractionRef.current = performance.now();
  }, []);

  const setPose = useCallback((next: RingPose) => {
    poseRef.current = {
      yaw: next.yaw,
      pitch: clampPitch(next.pitch),
      dolly: clampDolly(next.dolly, viewRef.current?.radius ?? 0),
    };
    requestFrameRef.current();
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
    requestFrameRef.current();
  }, []);

  const animateTo = useCallback(
    (to: RingPose, toKey: string | null, duration: number) => {
      velocityRef.current = { yaw: 0, pitch: 0 };
      tweenRef.current = {
        from: { ...poseRef.current },
        to: {
          yaw: to.yaw,
          pitch: clampPitch(to.pitch),
          dolly: clampDolly(to.dolly, viewRef.current?.radius ?? 0),
        },
        fromAmounts: new Map(focusAmountsRef.current),
        toKey,
        start: performance.now(),
        duration: reducedMotionRef.current ? 1 : duration,
      };
      requestFrameRef.current();
    },
    [],
  );

  const focusTile = useCallback(
    (key: string) => {
      const tile = tilesRef.current.find((item) => item.key === key);
      if (!tile) return;
      const previous = focusedKeyRef.current;
      const hopping = previous !== null;
      if (!hopping) restPitchRef.current = poseRef.current.pitch;
      if (previous && elementsRef.current.get(previous)?.button === document.activeElement) {
        // A keyboard-activated tile shouldn't keep focus after it recedes.
        elementsRef.current.get(key)?.button.focus({ preventScroll: true });
      }
      focusedKeyRef.current = key;
      wheelExitRef.current.total = 0;
      wheelExitRef.current.closing = false;
      setFocusedKey(key);
      setHintVisible(false);
      onFocusChangeRef.current(tile.id);
      markInteraction();
      animateTo(
        {
          yaw: yawToFront(tile.angle),
          pitch: FOCUS_PITCH,
          dolly: (viewRef.current?.radius ?? 0) * 0.3,
        },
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
    animateTo(
      { yaw: poseRef.current.yaw, pitch: restPitchRef.current, dolly: 0 },
      null,
      UNFOCUS_DURATION,
    );
  }, [animateTo, markInteraction]);

  useEffect(() => {
    focusTileRef.current = focusTile;
    unfocusRef.current = unfocus;
  }, [focusTile, unfocus]);

  /** Step along the ring: right/down is the next piece, left/up the previous. */
  const hop = useCallback(
    (direction: NavDirection) => {
      const current = focusedKeyRef.current;
      const list = tilesRef.current;
      const from = list.find((tile) => tile.key === current);
      if (!from) return;
      const step = direction === "left" || direction === "up" ? -1 : 1;
      const next = list[(from.index + step + list.length) % list.length];
      if (next) focusTile(next.key);
    },
    [focusTile],
  );

  const turnBy = useCallback(
    (dYaw: number, dPitch: number) => {
      // Count all arrow presses, even when the previous turn hasn't landed.
      const current = tweenRef.current?.to ?? poseRef.current;
      markInteraction();
      setHintVisible(false);
      animateTo(
        { yaw: current.yaw + dYaw, pitch: current.pitch + dPitch, dolly: current.dolly },
        null,
        260,
      );
    },
    [animateTo, markInteraction],
  );

  // Share one projection between the live DOM and transition snapshots.
  // Snapshots read the current hover amounts without advancing the animation.
  const projectTiles = useCallback(
    (dt: number, snapshot?: PieceRect[]): boolean => {
      const view = viewRef.current;
      const list = tilesRef.current;
      if (!view || list.length === 0) return false;

      const r = view.radius;
      const intro = easeOutCubic(introRef.current);
      const pose = {
        ...poseRef.current,
        yaw: poseRef.current.yaw - (1 - intro) * INTRO_SPIN,
      };
      const seconds = clockRef.current;
      const amplitude = RELIEF * r * intro;
      const amounts = focusAmountsRef.current;
      const focused = focusedKeyRef.current;
      // Keep the highlight while a hovered print travels into focus.
      const highlighted = focused ?? hoveredKeyRef.current;
      // Focus transfers between prints during a hop. Keep the backdrop dim
      // through the midpoint, even when both pieces are halfway open.
      let dim = 0;
      for (const value of amounts.values()) dim += value;
      dim = Math.min(1, dim);

      const { width: vw, height: vh } = viewportSizeRef.current;
      const restLayoutScale = view.perspective / (view.perspective - r);
      const crestLift = amplitude * swell(seconds);
      const project = createRingProjector(view, pose, crestLift);
      // The nearest evenly spaced slot is also the work Enter will open.
      const slot = (Math.PI * 2) / list.length;
      const front = r * Math.cos(pose.yaw - Math.round(pose.yaw / slot) * slot);
      const introOpacity = smoothstep((intro - 0.3) / 0.6);
      const p = projectedRef.current;
      const layers = layersRef.current;
      let layerCount = 0;
      const swipe = swipeRef.current;
      let hoverSettling = false;
      let titleY = 0;
      let titleTile: RingTile | null = null;

      for (const tile of list) {
        project(tile, p);
        const amount = amounts.get(tile.key) ?? 0;

        const hoverTarget = tile.key === highlighted ? 1 : 0;
        let hover = hoverAmountsRef.current.get(tile.key) ?? 0;
        if (!snapshot && hover !== hoverTarget) {
          hover += (hoverTarget - hover) * (1 - Math.exp(-dt * 30));
          if (Math.abs(hoverTarget - hover) < 0.01) hover = hoverTarget;
          else hoverSettling = true;
          hoverAmountsRef.current.set(tile.key, hover);
        }

        // Enlarge about the print's center. Moving its lower edge up on hover
        // puts a stationary pointer back outside, repeatedly retriggering it.
        const baseWidth = tile.tileWidth * p.scale;
        const restWidth = baseWidth * (1 + HOVER_LIFT * hover);
        const restCenterY = p.y - baseWidth / tile.aspect / 2;
        const width = lerp(restWidth, tile.focusWidth, amount);
        const height = width / tile.aspect;
        const offset = swipe?.key === tile.key ? swipe : null;
        const focusX = vw / 2 + (offset ? offset.x * offset.scale : 0);
        const focusY = vh / 2 - (compactRef.current ? 8 : 18) + (offset ? offset.y * offset.scale : 0);
        const centerX = lerp(p.x, focusX, amount);
        const centerY = lerp(restCenterY, focusY, amount);

        const restingOpacity =
          depthOpacity(p.side / front, "ring", hover) * (1 - FOCUS_DIM * (dim - amount));
        const opacity = lerp(restingOpacity, 1, amount) * introOpacity;
        const tilt = tileTilt(p.along, r, amount);
        const element = elementsRef.current.get(tile.key);
        if (snapshot) {
          // Reproduce the DOM's centered rotation and translation on stage.
          const sin = Math.sin(tilt);
          const cos = Math.cos(tilt);
          const { tx, ty } = view;
          const cross = -tx * ty * (1 - cos);
          snapshot.push({
            matrix: new Float32Array([
              cos + ty * ty * (1 - cos), cross, -tx * sin, 0,
              cross, cos + tx * tx * (1 - cos), -ty * sin, 0,
              tx * sin, ty * sin, cos, 0,
              centerX - vw / 2, centerY - vh / 2, 0, 1,
            ]),
            localWidth: width,
            localHeight: height,
            workId: tile.id,
            key: tile.key,
            cx: centerX,
            cy: centerY,
            width,
            height,
            opacity,
            depth: p.depth,
            radius: 1,
            shadow: 1,
            focused: tile.key === focused,
            order: tile.index,
            image: element?.image,
          });
          continue;
        }
        if (!element) continue;
        const el = element.button;

        // Lay out at focus size while (un)focusing so the image stays sharp;
        // the transform only ever scales down.
        const layoutWidth =
          amount > 0 ? tile.focusWidth : tile.tileWidth * restLayoutScale * (1 + HOVER_LIFT);
        // Promote a distant thumbnail directly to its front-of-ring size.
        // Leave the enlarged source in place when it recedes to avoid churn.
        if (dim === 0 && width > tile.tileSizePx * 1.15 && element.image) {
          const sizes = `${Math.ceil(layoutWidth)}px`;
          if (element.image.sizes !== sizes) element.image.sizes = sizes;
        }
        if (element.width !== layoutWidth) {
          element.width = layoutWidth;
          el.style.width = `${layoutWidth}px`;
          el.style.height = `${layoutWidth / tile.aspect}px`;
        }

        el.style.transform = `translate3d(${(centerX - layoutWidth / 2).toFixed(2)}px, ${(centerY - layoutWidth / tile.aspect / 2).toFixed(2)}px, 0) rotate3d(${-view.ty}, ${view.tx}, 0, ${tilt.toFixed(4)}rad) scale(${(width / layoutWidth).toFixed(4)})`;
        const roundedOpacity = Math.round(opacity * 1000) / 1000;
        if (element.opacity !== roundedOpacity) {
          element.opacity = roundedOpacity;
          el.style.opacity = String(roundedOpacity);
        }

        // The selected work stays above any outgoing work, including rapid
        // hops. All unfocused depths are within two radii of the origin.
        element.depth = tile.key === focused ? Infinity : amount > 0 ? (2 + amount) * r : p.depth;
        layers[layerCount++] = element;

        const visible =
          centerX + width / 2 > 0 && centerX - width / 2 < vw &&
          centerY + height / 2 > 0 && centerY - height / 2 < vh;
        const interactive =
          focused === null ? visible && opacity > 0.3 && intro > 0.85 : tile.key === focused;
        if (element.interactive !== interactive) {
          element.interactive = interactive;
          el.style.pointerEvents = interactive ? "auto" : "none";
        }
        // A turned print may be entirely clipped even when its unrotated
        // edge intersects the screen. Keep partial prints clickable.
        const centered = centerX > 0 && centerX < vw && centerY > 0 && centerY < vh;
        const tabIndex = interactive && (centered || tile.key === focused) ? 0 : -1;
        if (el.tabIndex !== tabIndex) el.tabIndex = tabIndex;

        if (tile.key === focused) {
          titleTile = tile;
          titleY = centerY + height / 2 + 22;
        }
      }

      if (snapshot) return false;
      // Only a change of order needs a new z-index. Zoom moves every print
      // by the same depth, and most frames of a turn change no ranks.
      layers.length = layerCount;
      layers.sort((a, b) => a.depth - b.depth);
      for (let i = 0; i < layerCount; i++) {
        const element = layers[i]!;
        if (element.layer !== i) {
          element.layer = i;
          element.button.style.zIndex = String(i);
        }
      }

      const title = titleRef.current;
      if (title) {
        if (titleTile) {
          const reveal = smoothstep(((amounts.get(titleTile.key) ?? 0) - 0.6) / 0.4);
          title.style.transform = `translate3d(${(vw / 2).toFixed(1)}px, ${(titleY + (1 - reveal) * 8).toFixed(1)}px, 0) translateX(-50%)`;
          title.style.opacity = reveal.toFixed(3);
        } else {
          title.style.opacity = "0";
        }
      }

      return hoverSettling;
    },
    [],
  );

  const computePieceRects = useCallback((): PieceRect[] => {
    // The stage requests targets each frame. Its hidden ring only changes
    // when the camera moves, the viewport resizes or a tile is registered.
    if (targetsRef.current) return targetsRef.current;
    const out: PieceRect[] = [];
    projectTiles(0, out);
    if (transitionActiveRef.current) targetsRef.current = out;
    return out;
  }, [projectTiles]);

  useImperativeHandle(
    handleRef,
    () => ({
      captureSnapshot: computePieceRects,
      getTargets: computePieceRects,
      setTransitionActive(active: boolean) {
        transitionActiveRef.current = active;
        if (!active) targetsRef.current = null;
        setTransitionActiveState(active);
        if (viewportRef.current) {
          viewportRef.current.classList.toggle("is-transition-hidden", active);
        }
      },
      onTransitionComplete() {
        lastInteractionRef.current = performance.now();
        projectTiles(0);
        requestFrameRef.current();
      },
    }),
    [computePieceRects, projectTiles],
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

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedMotionRef.current = query.matches;
      if (query.matches) {
        introRef.current = 1;
        velocityRef.current = { yaw: 0, pitch: 0 };
      }
      requestFrameRef.current();
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  // One loop drives intro, tweens, inertia, idle drift, the swell, and painting.
  useEffect(() => {
    let raf: number | null = null;
    let driftTimer: number | null = null;
    let last = performance.now();
    lastInteractionRef.current = last;

    const frame = (now: number) => {
      raf = null;
      targetsRef.current = null;
      if (!viewRef.current || !tilesRef.current.length) return;
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const reduced = reducedMotionRef.current;
      const hidden = transitionActiveRef.current;
      const canDrift = !reduced && !hidden && !pausedRef.current &&
        !focusedKeyRef.current && !hoveredKeyRef.current && !dragRef.current && !pinchRef.current;
      const idleFor = now - lastInteractionRef.current;
      const drifting = canDrift && idleFor >= AUTO_SPIN_DELAY;
      if (drifting) clockRef.current += dt;

      const swipe = swipeRef.current;
      if (swipe && !dragRef.current?.moved) {
        // Critically damped return, independent of the frame rate.
        swipe.release ??= now;
        const t = (now - swipe.release) * 0.028;
        swipe.scale = (1 + t) * Math.exp(-t);
        if (reduced || swipe.scale < 0.001) swipeRef.current = null;
      }

      if (introRef.current < 1) {
        introRef.current = reduced ? 1 : Math.min(1, introRef.current + dt / INTRO_SECONDS);
      }

      const tween = tweenRef.current;
      const pose = poseRef.current;
      if (tween) {
        const t = reduced ? 1 : Math.max(0, Math.min(1, (now - tween.start) / tween.duration));
        const turning = !tween.toKey && tween.fromAmounts.size === 0;
        const eased = turning ? easeOutCubic(t) : easeCameraMove(t);
        poseRef.current = {
          // Repeated key presses can queue more than half a turn. Preserve its direction.
          yaw: (turning ? lerp : lerpAngle)(tween.from.yaw, tween.to.yaw, eased),
          pitch: lerp(tween.from.pitch, tween.to.pitch, eased),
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
      } else if (!dragRef.current && !pinchRef.current && !hidden) {
        const velocity = velocityRef.current;
        const speed = Math.hypot(velocity.yaw, velocity.pitch);
        let next = pose;
        if (speed > INERTIA_MIN && !reduced) {
          const decay = Math.pow(INERTIA_FRICTION, dt * 60);
          velocity.yaw *= decay;
          velocity.pitch *= decay;
          next = {
            ...next,
            yaw: next.yaw + velocity.yaw * dt,
            pitch: next.pitch + velocity.pitch * dt,
          };
        } else if (drifting) {
          const ramp = Math.min(1, (idleFor - AUTO_SPIN_DELAY) / AUTO_SPIN_RAMP);
          next = {
            ...next,
            yaw: next.yaw + AUTO_SPIN_SPEED * ramp * dt,
            pitch:
              next.pitch +
              (restPitchRef.current - next.pitch) * Math.min(1, dt * 0.5) * ramp,
          };
        }
        const dollyGap = dollyTargetRef.current - next.dolly;
        if (Math.abs(dollyGap) > 0.1) {
          next = { ...next, dolly: next.dolly + dollyGap * (reduced ? 1 : Math.min(1, dt * 12)) };
        }
        if (next !== pose) setPose(next);
      }

      // The stage draws hidden tiles. A settled detail or reduced-motion
      // overview sleeps until an interaction, resize, or transition wakes it.
      const settling = !hidden && projectTiles(reduced ? 1 : dt);
      if (settling || drifting || tweenRef.current || introRef.current < 1 || swipeRef.current?.release != null) {
        requestFrameRef.current();
      } else if (canDrift && raf === null) {
        // A single wakeup replaces the frames spent waiting for auto-spin.
        driftTimer = window.setTimeout(() => {
          driftTimer = null;
          requestFrameRef.current();
        }, AUTO_SPIN_DELAY - idleFor);
      }
    };

    requestFrameRef.current = () => {
      if (driftTimer !== null) {
        window.clearTimeout(driftTimer);
        driftTimer = null;
      }
      if (raf === null) raf = requestAnimationFrame(frame);
    };
    requestFrameRef.current();
    return () => {
      if (raf !== null) cancelAnimationFrame(raf);
      if (driftTimer !== null) window.clearTimeout(driftTimer);
      requestFrameRef.current = () => {};
    };
  }, [projectTiles, setPose]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isTypingTarget(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.querySelector("dialog[open]")) return;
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
      // One slot per press, so the arrows walk the ring piece by piece.
      const slot = (Math.PI * 2) / Math.max(1, tilesRef.current.length);
      if (direction === "left") turnBy(slot, 0);
      else if (direction === "right") turnBy(-slot, 0);
      else if (direction === "up") turnBy(0, -0.12);
      else turnBy(0, 0.12);
      return;
    }

    if (
      (event.key === "Enter" || event.key === " ") &&
      (document.activeElement === viewportRef.current || document.activeElement === document.body)
    ) {
      event.preventDefault();
      const tile = frontTile(tilesRef.current, tweenRef.current?.to.yaw ?? poseRef.current.yaw);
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
      const r = viewRef.current?.radius ?? 1;
      const now = performance.now();
      const exit = wheelExitRef.current;

      if (focusedKeyRef.current) {
        if (absX > absY && absX > 12) {
          if (now - wheelNavAtRef.current < 420) return;
          wheelNavAtRef.current = now;
          hop(event.deltaX > 0 ? "right" : "left");
          return;
        }
        // Scrolling "out" past a small threshold backs out of focus.
        if (now - exit.at > 220) exit.total = 0;
        exit.at = now;
        exit.total = Math.max(0, exit.total + event.deltaY * (event.ctrlKey ? 3 : 1));
        if (exit.total > WHEEL_EXIT) {
          exit.total = 0;
          exit.closing = true;
          unfocus();
        }
        return;
      }

      // The inertial tail of the same scroll must not snap the closing work
      // back to a thumbnail or zoom the overview out underneath it.
      if (exit.closing && now - exit.at < 180 && event.deltaY >= 0 && absX <= Math.max(12, absY)) {
        exit.at = now;
        return;
      }
      exit.closing = false;
      stopTween();
      if (absX > absY) {
        setPose({ ...poseRef.current, yaw: poseRef.current.yaw - event.deltaX / (r * 1.4) });
        return;
      }
      const zoom = event.deltaY * (event.ctrlKey ? 2.4 : 0.6);
      dollyTargetRef.current = clampDolly(dollyTargetRef.current - zoom, r);
      requestFrameRef.current();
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
      requestFrameRef.current();
      velocityRef.current = { yaw: 0, pitch: 0 };
      if (!focusedKeyRef.current) stopTween();
      const [a, b] = [...pointers.values()];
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
    // Grabbing the ring catches it mid-turn.
    velocityRef.current = { yaw: 0, pitch: 0 };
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
    const r = viewRef.current?.radius ?? 1;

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
      // The inertia loop pauses while pinching. Track both fingers directly
      // instead of waiting for release to apply the entire zoom at once.
      if (tweenRef.current) return;
      const dolly = clampDolly(pinch.dolly + delta * 0.8, r);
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
      // Follow both axes of the finger with increasing resistance. Keep the
      // offset on this print when a swipe brings its neighbor into focus.
      const resistance = 0.65 / (1 + Math.hypot(totalX, totalY) / 140);
      swipeRef.current = {
        key: focusedKeyRef.current,
        x: totalX * resistance,
        y: totalY * resistance,
        release: null,
        scale: 1,
      };
      setPose({
        ...drag.base,
        yaw: drag.base.yaw + totalX * FOCUS_DRAG_SENSITIVITY,
      });
    } else {
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      const seconds = Math.max(0.008, (now - drag.lastT) / 1000);
      const current = poseRef.current;
      // Resolve the drag along and across the ring, including its portrait roll.
      const { tx, ty } = viewRef.current!;
      const yawDelta = (dx * tx + dy * ty) / (r * 1.4);
      const pitchDelta = (dy * tx - dx * ty) * PITCH_SENSITIVITY;
      const velocity = velocityRef.current;
      velocity.yaw = clamp(lerp(velocity.yaw, yawDelta / seconds, 0.6), -3.5, 3.5);
      velocity.pitch = clamp(lerp(velocity.pitch, pitchDelta / seconds, 0.6), -1.6, 1.6);
      setPose({
        yaw: current.yaw + yawDelta,
        pitch: current.pitch + pitchDelta,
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
    requestFrameRef.current();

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
    if (event.type === "pointercancel") {
      velocityRef.current = { yaw: 0, pitch: 0 };
      if (focused) focusTile(focused);
      return;
    }
    if (focused) {
      const direction = directionFromDelta(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
        SWIPE_MIN_DISTANCE,
      );
      if (direction) hop(direction);
      else focusTile(focused);
      return;
    }

    // A pause before release means the fling has already stopped.
    if (reducedMotionRef.current || event.timeStamp - drag.lastT > 90) {
      velocityRef.current = { yaw: 0, pitch: 0 };
    } else {
      requestFrameRef.current();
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
    requestFrameRef.current();
  }, []);

  const register = useCallback((key: string, el: HTMLButtonElement | null) => {
    if (el) {
      elementsRef.current.set(key, {
        button: el,
        depth: 0,
        image: el.querySelector<HTMLImageElement>("img.canvas-work-image") ?? undefined,
      });
    } else {
      elementsRef.current.delete(key);
    }
    targetsRef.current = null;
    requestFrameRef.current();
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
        className={`canvas-viewport ring-viewport${isSpinning ? " is-panning" : ""}${focusedTile ? " is-focused" : ""}${transitionActive ? " is-transition-hidden" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onClick={onBackgroundClick}
        tabIndex={0}
        role="application"
        aria-roledescription="3D gallery"
        style={{ perspective: ORB_PERSPECTIVE }}
        aria-label="Art ring"
        aria-describedby="ring-instructions"
      >
        <p id="ring-instructions" className="sr-only">
          Left and right arrow keys turn the ring one piece at a time; up and
          down tilt it. Enter opens the piece in front. Tab moves between
          pieces. In a piece, arrow keys move to the next or previous piece and
          Escape returns to the ring.
        </p>
        {tiles.map((tile) => (
          <OrbWork
            key={tile.key}
            tile={tile}
            variant="ring-work"
            focused={tile.key === focusedKey}
            register={register}
            onSelect={onSelect}
            onHover={onHover}
          />
        ))}
      </div>

      <GalleryCaption
        titleRef={titleRef}
        view="ring"
        focused={focusedTile}
        hovered={transitionActive ? null : hoveredTile}
        showHint={!transitionActive && hintVisible}
        onClose={unfocus}
        onNavigate={hop}
      />
    </>
  );
}
