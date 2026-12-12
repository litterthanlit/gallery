"use client";

import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { WorkImage } from "@/components/WorkImage";
import { GalleryCaption } from "@/components/GalleryCaption";
import { works } from "@/data/works";
import {
  clamp,
  easeInOutCubic,
  fitRect,
  lerp,
  zoomAt,
  type Camera,
} from "@/lib/camera";
import {
  directionFromDelta,
  findNeighbor,
  type NavDirection,
  type Rect,
} from "@/lib/canvasLayout";
import {
  COLUMN_WIDTH,
  createFieldLayout,
  homePoint,
  itemsInRect,
  nearestPlacement,
  overviewScale,
  type FieldItem,
} from "@/lib/fieldLayout";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

type FieldGalleryProps = {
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
  /** Skip the legacy fade-in when TransitionStage drives entry/morphs. */
  skipBuiltInIntro?: boolean;
};

const FOCUS_DURATION = 620;
const UNFOCUS_DURATION = 480;
const PAN_FRICTION = 0.92;
/** px/s below which a fling comes to rest. */
const PAN_MIN_SPEED = 12;
const DRAG_THRESHOLD = 5;
const SWIPE_MIN_DISTANCE = 64;
/** Mount pieces this far (in viewports) beyond the edges so they're ready. */
const OVERSCAN = 0.35;
/** Refill before reaching the edge of the mounted area, including morph targets. */
const REFILL_MARGIN = 0.12;
const MAX_ZOOM = 3;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function viewRect(camera: Camera, viewport: Viewport, overscan = 0): Rect {
  const width = viewport.width / camera.scale;
  const height = viewport.height / camera.scale;
  return {
    x: -camera.x / camera.scale - width * overscan,
    y: -camera.y / camera.scale - height * overscan,
    width: width * (1 + overscan * 2),
    height: height * (1 + overscan * 2),
  };
}

function cameraCenteredOn(x: number, y: number, scale: number, viewport: Viewport): Camera {
  return {
    scale,
    x: viewport.width / 2 - x * scale,
    y: viewport.height / 2 - y * scale,
  };
}

function focusedCamera(item: FieldItem, viewport: Viewport): Camera {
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
  const target = cameraCenteredOn(
    item.x + item.displayWidth / 2,
    item.y + item.displayHeight / 2,
    scale,
    viewport,
  );
  target.y -= 18;
  return target;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

type FieldPieceProps = {
  item: FieldItem;
  focused: boolean;
  tileSizes: string;
  onSelect: (item: FieldItem, keyboard: boolean) => void;
  onHover: (id: string | null) => void;
  registerImage: (itemId: string, el: HTMLButtonElement | null) => void;
};

const FieldPiece = memo(function FieldPiece({
  item,
  focused,
  tileSizes,
  onSelect,
  onHover,
  registerImage,
}: FieldPieceProps) {
  const setButton = useCallback((el: HTMLButtonElement | null) => {
    registerImage(item.id, el);
  }, [registerImage, item.id]);

  // The detail is constrained by height as well as width. Portraits on
  // wide displays otherwise request a much larger source than they show.
  const heightLimit = Math.ceil(60 * item.width / item.height);
  return (
    <button
      ref={setButton}
      type="button"
      className={`field-item${focused ? " is-focused" : ""}`}
      style={{
        left: item.x,
        top: item.y,
        width: item.displayWidth,
        height: item.displayHeight,
      }}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(item, event.detail === 0);
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse" && !event.buttons) onHover(item.id);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") onHover(null);
      }}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) onHover(item.id);
      }}
      onBlur={() => onHover(null)}
      aria-label={`${item.title}, ${item.year}`}
      aria-pressed={focused}
      tabIndex={focused ? 0 : -1}
    >
      <WorkImage
        work={item}
        tileSizes={tileSizes}
        detailSizes={`(max-width: 640px) min(84vw, ${heightLimit}vh), min(60vw, ${heightLimit}vh)`}
        detail={focused}
        loading="eager"
      />
    </button>
  );
});

export function FieldGallery({
  requestedWork,
  onFocusChange,
  viewport: externalViewport,
  handleRef,
  startHidden = false,
  skipBuiltInIntro = false,
}: FieldGalleryProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const layout = useMemo(() => createFieldLayout(works), []);

  const [measuredViewport, setMeasuredViewport] = useState<Viewport | null>(null);
  const viewport = externalViewport ?? measuredViewport;
  const initialMount = useMemo(() => {
    if (!externalViewport || externalViewport.width < 40 || externalViewport.height < 40) {
      return null;
    }
    const home = overviewScale(externalViewport.width);
    const start = homePoint(externalViewport.width);
    let cam = cameraCenteredOn(start.x, start.y, home, externalViewport);
    let focusedItem: FieldItem | null = null;
    if (requestedWork && skipBuiltInIntro) {
      const item = nearestPlacement(layout, requestedWork, start.x, start.y);
      if (item) {
        cam = focusedCamera(item, externalViewport);
        focusedItem = item;
      }
    }
    const bounds = viewRect(cam, externalViewport, OVERSCAN);
    return { home, cam, focusedItem, bounds, nearby: itemsInRect(layout, bounds) };
    // Only used to seed initial state on mount when switching views.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [items, setItems] = useState<FieldItem[]>(() => initialMount?.nearby ?? []);
  const [focusedItem, setFocusedItem] = useState<FieldItem | null>(initialMount?.focusedItem ?? null);
  const focusedId = focusedItem?.id;
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hintVisible, setHintVisible] = useState(() => !initialMount?.focusedItem);
  const [isPanning, setIsPanning] = useState(false);
  const [transitionActive, setTransitionActiveState] = useState(startHidden);

  const cameraRef = useRef<Camera>(initialMount?.cam ?? { x: 0, y: 0, scale: 1 });
  const viewportSizeRef = useRef<Viewport>(externalViewport ?? { width: 0, height: 0 });
  const homeScaleRef = useRef(initialMount?.home ?? 1);
  const initializedRef = useRef(initialMount !== null);
  const mountedBoundsRef = useRef<Rect | null>(initialMount?.bounds ?? null);
  const focusedItemRef = useRef<FieldItem | null>(initialMount?.focusedItem ?? null);
  const itemImagesRef = useRef(new Map<string, HTMLImageElement>());
  const tweenRef = useRef<number | null>(null);
  const inertiaRef = useRef<number | null>(null);
  const velocityRef = useRef({ x: 0, y: 0 });
  const idleTimerRef = useRef<number | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; camera: Camera; x: number; y: number } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastT: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const onFocusChangeRef = useRef(onFocusChange);

  useEffect(() => {
    onFocusChangeRef.current = onFocusChange;
  }, [onFocusChange]);

  const registerImage = useCallback(
    (itemId: string, el: HTMLButtonElement | null) => {
      const img = el?.querySelector<HTMLImageElement>("img.canvas-work-image");
      if (img) {
        itemImagesRef.current.set(itemId, img);
      } else {
        itemImagesRef.current.delete(itemId);
      }
    },
    [],
  );

  // Overscan keeps offscreen buttons mounted. Let the browser track visibility
  // instead of measuring every tile on every camera frame.
  useLayoutEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const buttons = world.querySelectorAll<HTMLButtonElement>(".field-item");
    if (focusedId) {
      for (const button of buttons) button.tabIndex = button.classList.contains("is-focused") ? 0 : -1;
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        (entry.target as HTMLButtonElement).tabIndex = entry.intersectionRatio >= 0.5 ? 0 : -1;
      }
    }, { threshold: 0.5 });
    for (const button of buttons) observer.observe(button);
    return () => observer.disconnect();
  }, [items, focusedId]);

  /** Keep the caption pinned under the open piece, in screen space. */
  const placeTitle = useCallback(() => {
    const title = titleRef.current;
    if (!title) return;
    const item = focusedItemRef.current;
    if (!item) {
      title.style.opacity = "0";
      return;
    }
    const cam = cameraRef.current;
    const x = cam.x + (item.x + item.displayWidth / 2) * cam.scale;
    const y = cam.y + (item.y + item.displayHeight) * cam.scale + 14;
    title.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translateX(-50%)`;
    title.style.opacity = "1";
  }, []);

  /**
   * Move the camera: write the transform straight to the DOM, and only touch
   * React state when the set of nearby pieces actually changes.
   */
  const applyCamera = useCallback(
    (next: Camera) => {
      cameraRef.current = next;
      const world = worldRef.current;
      if (world) {
        world.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.scale})`;
        // Composite while moving; drop the hint at rest so Chrome re-rasters
        // the pieces sharply at the new zoom.
        world.style.willChange = "transform";
        if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = window.setTimeout(() => {
          if (worldRef.current) worldRef.current.style.willChange = "auto";
        }, 180);
      }
      const size = viewportSizeRef.current;
      // Reuse the overscan until we pan near an edge, or zoom in enough
      // that the previous bounds retain too many offscreen tiles.
      const bounds = mountedBoundsRef.current;
      const needed = viewRect(next, size, REFILL_MARGIN);
      if (
        !bounds ||
        needed.x < bounds.x || needed.y < bounds.y ||
        needed.x + needed.width > bounds.x + bounds.width ||
        needed.y + needed.height > bounds.y + bounds.height ||
        bounds.width > needed.width * 1.8 || bounds.height > needed.height * 1.8
      ) {
        const nextBounds = viewRect(next, size, OVERSCAN);
        mountedBoundsRef.current = nextBounds;
        const nearby = itemsInRect(layout, nextBounds);
        setItems((prev) =>
          prev.length === nearby.length && prev.every((item, i) => item === nearby[i]) ? prev : nearby,
        );
      }
      placeTitle();
    },
    [layout, placeTitle],
  );

  const stopMotion = useCallback(() => {
    if (tweenRef.current !== null) cancelAnimationFrame(tweenRef.current);
    if (inertiaRef.current !== null) cancelAnimationFrame(inertiaRef.current);
    tweenRef.current = null;
    inertiaRef.current = null;
    velocityRef.current = { x: 0, y: 0 };
  }, []);

  const animateTo = useCallback(
    (target: Camera, duration: number) => {
      stopMotion();
      const from = cameraRef.current;
      const start = performance.now();
      if (prefersReducedMotion()) {
        applyCamera(target);
        return;
      }
      const tick = (now: number) => {
        const t = clamp((now - start) / duration, 0, 1);
        const e = easeInOutCubic(t);
        applyCamera({
          x: lerp(from.x, target.x, e),
          y: lerp(from.y, target.y, e),
          scale: lerp(from.scale, target.scale, e),
        });
        tweenRef.current = t < 1 ? requestAnimationFrame(tick) : null;
      };
      tweenRef.current = requestAnimationFrame(tick);
    },
    [applyCamera, stopMotion],
  );

  const startInertia = useCallback(() => {
    if (prefersReducedMotion()) return;
    let last = performance.now();
    const tick = (now: number) => {
      // rAF timestamps can precede the performance.now() taken above.
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const velocity = velocityRef.current;
      const decay = Math.pow(PAN_FRICTION, dt * 60);
      velocity.x *= decay;
      velocity.y *= decay;
      const cam = cameraRef.current;
      applyCamera({ ...cam, x: cam.x + velocity.x * dt, y: cam.y + velocity.y * dt });
      inertiaRef.current =
        Math.hypot(velocity.x, velocity.y) > PAN_MIN_SPEED ? requestAnimationFrame(tick) : null;
    };
    inertiaRef.current = requestAnimationFrame(tick);
  }, [applyCamera]);

  const setFocus = useCallback(
    (item: FieldItem | null) => {
      focusedItemRef.current = item;
      setFocusedItem(item);
      onFocusChangeRef.current(item ? item.workId : null);
      placeTitle();
    },
    [placeTitle],
  );

  const focusItem = useCallback(
    (item: FieldItem) => {
      setFocus(item);
      setHintVisible(false);
      animateTo(focusedCamera(item, viewportSizeRef.current), FOCUS_DURATION);
    },
    [animateTo, setFocus],
  );

  const unfocus = useCallback(() => {
    if (!focusedItemRef.current) return;
    setFocus(null);
    const size = viewportSizeRef.current;
    const cam = cameraRef.current;
    const centerX = (size.width / 2 - cam.x) / cam.scale;
    const centerY = (size.height / 2 - cam.y) / cam.scale;
    animateTo(cameraCenteredOn(centerX, centerY, homeScaleRef.current, size), UNFOCUS_DURATION);
  }, [animateTo, setFocus]);

  const hop = useCallback(
    (direction: NavDirection) => {
      const current = focusedItemRef.current;
      if (!current) return;
      const around = itemsInRect(layout, {
        x: current.x - COLUMN_WIDTH * 3,
        y: current.y - COLUMN_WIDTH * 4,
        width: COLUMN_WIDTH * 7,
        height: COLUMN_WIDTH * 8 + current.displayHeight,
      });
      const next = findNeighbor(around, current.id, direction);
      if (next) focusItem(next as FieldItem);
    },
    [focusItem, layout],
  );

  const onSelect = useCallback(
    (item: FieldItem, keyboard: boolean) => {
      if (!keyboard && suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      if (focusedItemRef.current?.id === item.id) {
        unfocus();
        return;
      }
      focusItem(item);
    },
    [focusItem, unfocus],
  );

  const computePieceRects = useCallback((): PieceRect[] => {
    const size = viewportSizeRef.current;
    if (size.width < 20 || size.height < 20) return [];
    const cam = cameraRef.current;
    const focused = focusedItemRef.current?.id;
    // Include items visible inside the viewport plus a tiny edge margin so pieces
    // peeking at the edges morph cleanly in and out.
    const visible = itemsInRect(layout, viewRect(cam, size, 0.08));
    const out: PieceRect[] = [];

    for (let i = 0; i < visible.length; i += 1) {
      const item = visible[i]!;
      const isFocused = item.id === focused;
      out.push({
        workId: item.workId,
        key: item.id,
        cx: cam.x + (item.x + item.displayWidth / 2) * cam.scale,
        cy: cam.y + (item.y + item.displayHeight / 2) * cam.scale,
        width: item.displayWidth * cam.scale,
        height: item.displayHeight * cam.scale,
        opacity: focused && !isFocused ? 0.22 : 1,
        depth: isFocused ? 1000 : 0,
        radius: 3 * cam.scale,
        shadow: 1,
        focused: isFocused,
        order: i,
        image: itemImagesRef.current.get(item.id),
      });
    }
    return out;
  }, [layout]);

  useImperativeHandle(
    handleRef,
    () => ({
      captureSnapshot: computePieceRects,
      getTargets: computePieceRects,
      setTransitionActive(active: boolean) {
        setTransitionActiveState(active);
        if (viewportRef.current) {
          viewportRef.current.classList.toggle("is-transition-hidden", active);
        }
        if (!active) {
          placeTitle();
        }
      },
      onTransitionComplete() {
        placeTitle();
      },
    }),
    [computePieceRects, placeTitle],
  );

  // Sync camera & visible items whenever viewport arrives or resizes.
  useLayoutEffect(() => {
    if (!viewport || viewport.width < 40 || viewport.height < 40) return;
    const previous = viewportSizeRef.current;
    const previousHome = homeScaleRef.current;
    viewportSizeRef.current = viewport;
    const home = overviewScale(viewport.width);
    homeScaleRef.current = home;
    if (!initializedRef.current) {
      initializedRef.current = true;
      const start = homePoint(viewport.width);
      applyCamera(cameraCenteredOn(start.x, start.y, home, viewport));
    } else if (previous.width !== viewport.width || previous.height !== viewport.height) {
      // A tween computed for the old viewport must not overwrite the resize.
      stopMotion();
      const focused = focusedItemRef.current;
      if (focused) {
        applyCamera(focusedCamera(focused, viewport));
      } else {
        const cam = cameraRef.current;
        const x = (previous.width / 2 - cam.x) / cam.scale;
        const y = (previous.height / 2 - cam.y) / cam.scale;
        const scale = clamp(cam.scale * home / previousHome, home * 0.45, Math.max(home, MAX_ZOOM));
        applyCamera(cameraCenteredOn(x, y, scale, viewport));
      }
    }
  }, [applyCamera, stopMotion, viewport]);

  // Measure when standalone; when GalleryApp provides `viewport`, skip duplicate observer.
  useEffect(() => {
    if (externalViewport !== undefined) return;
    const el = viewportRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const size = { width: entry.contentRect.width, height: entry.contentRect.height };
      if (size.width < 40 || size.height < 40) return;
      setMeasuredViewport(size);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [externalViewport]);

  const measured = viewport !== null;

  // The world div mounts after the first measure; paint the camera onto it.
  const attachWorld = useCallback((el: HTMLDivElement | null) => {
    worldRef.current = el;
    if (!el) return;
    const cam = cameraRef.current;
    el.style.transform = `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.scale})`;
  }, []);

  // Follow the URL: open the requested work's nearest placement, or zoom back
  // out when it's cleared (e.g. the Back button).
  const followRequestedWork = useEffectEvent(() => {
    const current = focusedItemRef.current?.workId ?? null;
    if (current === requestedWork) return;
    if (!requestedWork) {
      unfocus();
      return;
    }
    const size = viewportSizeRef.current;
    const cam = cameraRef.current;
    const item = nearestPlacement(
      layout,
      requestedWork,
      (size.width / 2 - cam.x) / cam.scale,
      (size.height / 2 - cam.y) / cam.scale,
    );
    if (item) focusItem(item);
  });

  useEffect(() => {
    if (!measured) return;
    // Next frame, so a deep link paints the wall first and then flies in.
    const frame = requestAnimationFrame(() => followRequestedWork());
    return () => cancelAnimationFrame(frame);
  }, [measured, requestedWork]);

  useEffect(() => () => {
    stopMotion();
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
  }, [stopMotion]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isTypingTarget(event.target) || document.querySelector("dialog[open]")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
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
    if (direction) {
      event.preventDefault();
      setHintVisible(false);
      if (focusedItemRef.current) {
        hop(direction);
        return;
      }
      const step = 320;
      const cam = cameraRef.current;
      const dx = direction === "left" ? step : direction === "right" ? -step : 0;
      const dy = direction === "up" ? step : direction === "down" ? -step : 0;
      animateTo({ ...cam, x: cam.x + dx, y: cam.y + dy }, 360);
      return;
    }
    if (
      (event.key === "Enter" || event.key === " ") &&
      !focusedItemRef.current &&
      (document.activeElement === viewportRef.current || document.activeElement === document.body)
    ) {
      event.preventDefault();
      const size = viewportSizeRef.current;
      const cam = cameraRef.current;
      const cx = (size.width / 2 - cam.x) / cam.scale;
      const cy = (size.height / 2 - cam.y) / cam.scale;
      const nearest = itemsInRect(layout, viewRect(cam, size))
        .map((item) => ({
          item,
          d: Math.hypot(item.x + item.displayWidth / 2 - cx, item.y + item.displayHeight / 2 - cy),
        }))
        .sort((a, b) => a.d - b.d)[0];
      if (nearest) focusItem(nearest.item);
    }
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // Trackpad scroll pans (like Cosmos); pinch / ctrl-scroll zooms at the cursor.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      setHintVisible(false);
      stopMotion();
      const cam = cameraRef.current;
      if (event.ctrlKey || event.metaKey) {
        const rect = el.getBoundingClientRect();
        const factor = Math.exp(-event.deltaY * 0.01);
        const scale = clamp(cam.scale * factor, homeScaleRef.current * 0.45, MAX_ZOOM);
        const next = zoomAt(cam, event.clientX - rect.left, event.clientY - rect.top, scale);
        if (focusedItemRef.current && scale < cam.scale) setFocus(null);
        applyCamera(next);
        return;
      }
      // Wandering off an open piece closes it (the camera stays put).
      if (focusedItemRef.current) setFocus(null);
      const lines = event.deltaMode === 1 ? 16 : 1;
      applyCamera({ ...cam, x: cam.x - event.deltaX * lines, y: cam.y - event.deltaY * lines });
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [applyCamera, setFocus, stopMotion]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const pointers = pointersRef.current;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    stopMotion();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const rect = event.currentTarget.getBoundingClientRect();
      pinchRef.current = {
        distance: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)),
        camera: cameraRef.current,
        x: (a!.x + b!.x) / 2 - rect.left,
        y: (a!.y + b!.y) / 2 - rect.top,
      };
      dragRef.current = null;
      setIsPanning(false);
      suppressClickRef.current = true;
      return;
    }
    if (pointers.size > 2) return;
    suppressClickRef.current = false;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      lastT: performance.now(),
      moved: false,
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
      const rect = event.currentTarget.getBoundingClientRect();
      const scale = clamp(
        pinch.camera.scale * (distance / pinch.distance),
        homeScaleRef.current * 0.45,
        MAX_ZOOM,
      );
      // Compare against the gesture start, not the last move event. Slow
      // pinches can cross the threshold over dozens of tiny steps.
      if (focusedItemRef.current && scale < pinch.camera.scale * 0.9) setFocus(null);
      const next = zoomAt(pinch.camera, pinch.x, pinch.y, scale);
      next.x += (a!.x + b!.x) / 2 - rect.left - pinch.x;
      next.y += (a!.y + b!.y) / 2 - rect.top - pinch.y;
      applyCamera(next);
      setHintVisible(false);
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const totalX = event.clientX - drag.startX;
    const totalY = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(totalX, totalY) <= DRAG_THRESHOLD) return;
      drag.moved = true;
      suppressClickRef.current = true;
      // Capture only once it's a drag, so plain taps still click pieces.
      event.currentTarget.setPointerCapture(event.pointerId);
      setIsPanning(true);
      setHoveredId(null);
      setHintVisible(false);
    }
    const now = performance.now();
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    const seconds = Math.max(0.008, (now - drag.lastT) / 1000);
    const velocity = velocityRef.current;
    velocity.x = lerp(velocity.x, dx / seconds, 0.6);
    velocity.y = lerp(velocity.y, dy / seconds, 0.6);
    const cam = cameraRef.current;
    // With a piece open the wall leans with the finger, then hops or settles.
    const resistance = focusedItemRef.current ? 0.45 : 1;
    applyCamera({ ...cam, x: cam.x + dx * resistance, y: cam.y + dy * resistance });
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    drag.lastT = now;
  };

  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    if (!pointers.delete(event.pointerId)) return;
    if (pinchRef.current) {
      if (pointers.size < 2) pinchRef.current = null;
      dragRef.current = null;
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setIsPanning(false);
    if (!drag.moved) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    const focused = focusedItemRef.current;
    if (event.type === "pointercancel") {
      if (focused) focusItem(focused);
      return;
    }
    if (focused) {
      const direction = directionFromDelta(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
        SWIPE_MIN_DISTANCE,
      );
      if (direction) {
        hop(direction);
      } else {
        focusItem(focused);
      }
      return;
    }
    if (performance.now() - drag.lastT > 90) return; // paused before release
    startInertia();
  };

  const onBackgroundClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    unfocus();
  };

  const tileSizes = viewport
    ? `${Math.ceil(COLUMN_WIDTH * overviewScale(viewport.width) * 1.25)}px`
    : "240px";
  const focusedWork = focusedItem ? works.find((work) => work.id === focusedItem.workId) ?? null : null;
  const hoveredTile = !focusedItem && !isPanning && hoveredId
    ? items.find((item) => item.id === hoveredId)
    : null;
  return (
    <>
      <div
        ref={viewportRef}
        className={`canvas-viewport field-viewport${isPanning ? " is-panning" : ""}${transitionActive ? " is-transition-hidden" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onClick={onBackgroundClick}
        tabIndex={0}
        role="application"
        aria-roledescription="infinite canvas"
        aria-label="Art field"
        aria-describedby="field-instructions"
      >
        <p id="field-instructions" className="sr-only">
          Drag or scroll to wander. Arrow keys move around; Enter opens the
          piece in the middle. In a piece, arrow keys move to neighbors and
          Escape returns to the field.
        </p>
        {viewport ? (
          <div
            ref={attachWorld}
            className={`field-world${focusedId ? " is-focus-mode" : ""}${skipBuiltInIntro ? " is-transition-managed" : ""}`}
          >
            {items.map((item) => (
              <FieldPiece
                key={item.id}
                item={item}
                focused={item.id === focusedId}
                tileSizes={tileSizes}
                onSelect={onSelect}
                onHover={setHoveredId}
                registerImage={registerImage}
              />
            ))}
          </div>
        ) : null}
      </div>

      <GalleryCaption
        titleRef={titleRef}
        view="field"
        focused={focusedWork}
        hovered={transitionActive ? null : hoveredTile ?? null}
        showHint={!transitionActive && hintVisible}
        onClose={unfocus}
        onNavigate={hop}
      />
    </>
  );
}
