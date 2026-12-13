"use client";

import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { WorkImage } from "@/components/WorkImage";
import { works } from "@/data/works";
import { clamp, easeInOutCubic, lerp, zoomAt, type Camera } from "@/lib/camera";
import { centerOf, findNeighbor, type NavDirection } from "@/lib/canvasLayout";
import {
  COLUMN_WIDTH,
  createFieldLayout,
  itemsInRect,
  nearestPlacement,
  overviewScale,
  type FieldItem,
} from "@/lib/fieldLayout";
import { GalleryCaption } from "@/components/GalleryCaption";
import { useGalleryInput } from "@/components/useGalleryInput";
import { useGalleryTransition, type GalleryProps } from "@/components/useGalleryTransition";
import { centered, fieldWindow, focusCamera, initialField, viewRect } from "@/lib/fieldCamera";
import type { PieceRect } from "@/lib/transitionTypes";

const FOCUS_DURATION = 620;
const UNFOCUS_DURATION = 480;
const PAN_FRICTION = 0.92;
/** px/s below which a fling comes to rest. */
const PAN_MIN_SPEED = 12;
const MAX_ZOOM = 3;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type FieldPieceProps = {
  item: FieldItem;
  focused: boolean;
  tileSizes: string;
  onSelect: (item: FieldItem) => void;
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
  const setButton = useCallback(
    (el: HTMLButtonElement | null) => {
      registerImage(item.id, el);
    },
    [registerImage, item.id],
  );

  // The detail is constrained by height as well as width. Portraits on
  // wide displays otherwise request a much larger source than they show.
  const heightLimit = Math.ceil((60 * item.width) / item.height);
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
        onSelect(item);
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

export function FieldGallery({ requestedWork, onFocusChange, viewport, handleRef }: GalleryProps) {
  const worldRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const [layout] = useState(() => createFieldLayout(works));
  const [initial] = useState(() => initialField(layout, viewport, requestedWork));
  const [items, setItems] = useState(initial.window.items);
  const [focused, setFocused] = useState(initial.item);
  const [hintVisible, setHintVisible] = useState(!initial.item);
  const cameraRef = useRef(initial.camera);
  const nearbyRef = useRef(initial.window);
  const viewportSizeRef = useRef(viewport);
  const focusedItemRef = useRef(initial.item);
  const targetsRef = useRef<PieceRect[] | null>(null);
  const itemImagesRef = useRef(new Map<string, HTMLImageElement>());
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const tweenRef = useRef<number | null>(null);
  const inertiaRef = useRef<number | null>(null);
  const velocityRef = useRef({ x: 0, y: 0 });
  const idleTimerRef = useRef<number | null>(null);
  const pinch = useRef<{ camera: Camera; x: number; y: number } | null>(null);

  const registerImage = useCallback((itemId: string, el: HTMLButtonElement | null) => {
    targetsRef.current = null;
    const img = el?.querySelector<HTMLImageElement>("img.canvas-work-image");
    if (img) {
      itemImagesRef.current.set(itemId, img);
    } else {
      itemImagesRef.current.delete(itemId);
    }
  }, []);

  // Overscan keeps offscreen buttons mounted. Let the browser track visibility
  // instead of measuring every tile on every camera frame.
  useLayoutEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const buttons = world.querySelectorAll<HTMLButtonElement>(".field-item");
    if (focused) {
      for (const button of buttons)
        button.tabIndex = button.classList.contains("is-focused") ? 0 : -1;
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          (entry.target as HTMLButtonElement).tabIndex = entry.intersectionRatio >= 0.5 ? 0 : -1;
        }
      },
      { threshold: 0.5 },
    );
    for (const button of buttons) observer.observe(button);
    return () => observer.disconnect();
  }, [items, focused]);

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
      targetsRef.current = null;
      const nearby = fieldWindow(layout, next, viewportSizeRef.current, nearbyRef.current);
      if (nearby !== nearbyRef.current) {
        nearbyRef.current = nearby;
        setItems(nearby.items);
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
      if (prefersReducedMotion()) return applyCamera(target);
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
      targetsRef.current = null;
      setFocused(item);
      onFocusChange(item?.workId ?? null);
      placeTitle();
    },
    [onFocusChange, placeTitle],
  );

  const focusItem = useCallback(
    (item: FieldItem) => {
      setFocus(item);
      setHintVisible(false);
      animateTo(focusCamera(item, viewportSizeRef.current), FOCUS_DURATION);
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
    animateTo(centered(centerX, centerY, overviewScale(size.width), size), UNFOCUS_DURATION);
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
      if (next) focusItem(next);
    },
    [focusItem, layout],
  );

  const onSelect = useCallback(
    (item: FieldItem) => {
      if (focusedItemRef.current?.id === item.id) unfocus();
      else focusItem(item);
    },
    [focusItem, unfocus],
  );

  function targets(): PieceRect[] {
    if (targetsRef.current) return targetsRef.current;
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
    targetsRef.current = out;
    return out;
  }

  useLayoutEffect(() => {
    const old = viewportSizeRef.current;
    const cam = cameraRef.current;
    viewportSizeRef.current = viewport;
    if (old === viewport) {
      applyCamera(cam);
      return;
    }
    stopMotion();
    const item = focusedItemRef.current;
    applyCamera(
      item
        ? focusCamera(item, viewport)
        : centered(
            (old.width / 2 - cam.x) / cam.scale,
            (old.height / 2 - cam.y) / cam.scale,
            clamp(
              (cam.scale * overviewScale(viewport.width)) / overviewScale(old.width),
              overviewScale(viewport.width) * 0.45,
              Math.max(MAX_ZOOM, overviewScale(viewport.width)),
            ),
            viewport,
          ),
    );
  }, [applyCamera, stopMotion, viewport]);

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
    followRequestedWork();
  }, [requestedWork]);

  useEffect(
    () => () => {
      stopMotion();
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    },
    [stopMotion],
  );

  function zoom(x: number, y: number, scale: number, element: HTMLDivElement) {
    const rect = element.getBoundingClientRect();
    const next = clamp(scale, overviewScale(viewport.width) * 0.45, MAX_ZOOM);
    applyCamera(zoomAt(cameraRef.current, x - rect.left, y - rect.top, next));
  }

  const { viewportRef, handlers, panning } = useGalleryInput({
    threshold: 5,
    swipeDistance: 64,
    close: unfocus,
    openFront() {
      if (focusedItemRef.current) return;
      const area = viewRect(cameraRef.current, viewport);
      let nearest: FieldItem | null = null;
      let best = Infinity;
      for (const item of itemsInRect(layout, area)) {
        const { x, y } = centerOf(item);
        const distance = Math.hypot(x - area.x - area.width / 2, y - area.y - area.height / 2);
        if (distance < best) {
          nearest = item;
          best = distance;
        }
      }
      if (nearest) focusItem(nearest);
    },
    navigate(direction) {
      setHintVisible(false);
      if (focusedItemRef.current) return hop(direction);
      const cam = cameraRef.current;
      const dx = direction === "left" ? 320 : direction === "right" ? -320 : 0;
      const dy = direction === "up" ? 320 : direction === "down" ? -320 : 0;
      animateTo({ ...cam, x: cam.x + dx, y: cam.y + dy }, 360);
    },
    wheel(event, element) {
      setHintVisible(false);
      stopMotion();
      const cam = cameraRef.current;
      if (event.ctrlKey || event.metaKey) {
        const scale = cam.scale * Math.exp(-event.deltaY * 0.01);
        if (focusedItemRef.current && scale < cam.scale) setFocus(null);
        zoom(event.clientX, event.clientY, scale, element);
        return;
      }
      if (focusedItemRef.current) setFocus(null);
      const lines = event.deltaMode === 1 ? 16 : 1;
      applyCamera({ ...cam, x: cam.x - event.deltaX * lines, y: cam.y - event.deltaY * lines });
    },
    grab: stopMotion,
    startPinch(center, element) {
      const rect = element.getBoundingClientRect();
      pinch.current = {
        camera: cameraRef.current,
        x: center.x - rect.left,
        y: center.y - rect.top,
      };
    },
    pinch(distance, start, center, element) {
      const initial = pinch.current;
      if (!initial) return;
      setHintVisible(false);
      const rect = element.getBoundingClientRect();
      const scale = clamp(
        (initial.camera.scale * distance) / start,
        overviewScale(viewport.width) * 0.45,
        MAX_ZOOM,
      );
      if (focusedItemRef.current && scale < initial.camera.scale * 0.9) setFocus(null);
      const next = zoomAt(initial.camera, initial.x, initial.y, scale);
      next.x += center.x - rect.left - initial.x;
      next.y += center.y - rect.top - initial.y;
      applyCamera(next);
    },
    drag(dx, dy, seconds) {
      setHintVisible(false);
      const velocity = velocityRef.current;
      velocity.x = lerp(velocity.x, dx / seconds, 0.6);
      velocity.y = lerp(velocity.y, dy / seconds, 0.6);
      const cam = cameraRef.current;
      const resistance = focusedItemRef.current ? 0.45 : 1;
      applyCamera({ ...cam, x: cam.x + dx * resistance, y: cam.y + dy * resistance });
    },
    release(moved, swipe, paused) {
      pinch.current = null;
      if (!moved) return;
      if (focusedItemRef.current) {
        if (swipe) hop(swipe);
        else focusItem(focusedItemRef.current);
      } else if (!paused) startInertia();
    },
  });
  const hidden = useGalleryTransition(handleRef, viewportRef, targets, placeTitle);
  const tileSizes = `${Math.ceil(COLUMN_WIDTH * overviewScale(viewport.width) * 1.25)}px`;
  return (
    <>
      <div
        ref={viewportRef}
        {...handlers}
        className={`canvas-viewport field-viewport${panning ? " is-panning" : ""}${hidden ? " is-transition-hidden" : ""}`}
        tabIndex={0}
        role="application"
        aria-roledescription="infinite canvas"
        aria-label="Art field"
        aria-describedby="field-instructions"
      >
        <p id="field-instructions" className="sr-only">
          Drag or scroll to wander. Arrow keys move around. Enter opens the piece in the middle. In
          a piece, arrow keys move to neighbors and Escape returns to the field.
        </p>
        <div ref={worldRef} className={`field-world${focused ? " is-focus-mode" : ""}`}>
          {items.map((item) => (
            <FieldPiece
              key={item.id}
              item={item}
              focused={item.id === focused?.id}
              tileSizes={tileSizes}
              onSelect={onSelect}
              onHover={setHoveredId}
              registerImage={registerImage}
            />
          ))}
        </div>
      </div>
      <GalleryCaption
        view="field"
        titleRef={titleRef}
        focused={focused ? (works.find((work) => work.id === focused.workId) ?? null) : null}
        hovered={
          hidden || focused || panning
            ? null
            : (items.find((item) => item.id === hoveredId) ?? null)
        }
        showHint={!hidden && hintVisible}
        onClose={unfocus}
        onNavigate={hop}
      />
    </>
  );
}
