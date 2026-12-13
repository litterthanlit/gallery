import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from "react";
import { directionFromDelta, type NavDirection } from "@/lib/canvasLayout";

type Point = { x: number; y: number };
type Drag = {
  id: number;
  start: Point;
  last: Point;
  time: number;
  moved: boolean;
};

type Controls = {
  threshold: number;
  swipeDistance: number;
  close: () => void;
  openFront: () => void;
  navigate: (direction: NavDirection, element: HTMLDivElement) => void;
  wheel: (event: WheelEvent, element: HTMLDivElement) => void;
  grab: () => void;
  drag: (dx: number, dy: number, seconds: number, first: boolean) => void;
  startPinch?: (center: Point, element: HTMLDivElement) => void;
  pinch: (distance: number, start: number, center: Point, element: HTMLDivElement) => void;
  release: (moved: boolean, swipe: NavDirection | null, paused: boolean) => void;
};

const arrows: Record<string, NavDirection> = {
  ArrowRight: "right",
  ArrowLeft: "left",
  ArrowDown: "down",
  ArrowUp: "up",
};

/** Recognize gestures once. Each camera decides what distances and directions mean. */
export function useGalleryInput(controls: Controls) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const pinchStart = useRef<number | null>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [panning, setPanning] = useState(false);

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.isComposing || document.querySelector("dialog[open]")) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input,textarea,select"))
    )
      return;
    const direction = arrows[event.key];
    if (event.key === "Escape") controls.close();
    else if (direction) {
      event.preventDefault();
      if (viewportRef.current) controls.navigate(direction, viewportRef.current);
    } else if (
      (event.key === "Enter" || event.key === " ") &&
      (document.activeElement === viewportRef.current || document.activeElement === document.body)
    ) {
      event.preventDefault();
      controls.openFront();
    }
  });

  const wheel = useEffectEvent(controls.wheel);
  useEffect(() => {
    const element = viewportRef.current!;
    const onKey = (event: KeyboardEvent) => keyDown(event);
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      wheel(event, element);
    };
    window.addEventListener("keydown", onKey);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      element.removeEventListener("wheel", onWheel);
    };
  }, []);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const point = { x: event.clientX, y: event.clientY };
    const active = pointers.current;
    active.set(event.pointerId, point);
    if (active.size === 1) {
      controls.grab();
      suppressClick.current = false;
      drag.current = {
        id: event.pointerId,
        start: point,
        last: point,
        time: performance.now(),
        moved: false,
      };
    } else if (active.size === 2) {
      const [a, b] = active.values();
      controls.startPinch?.({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, event.currentTarget);
      pinchStart.current = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      drag.current = null;
      suppressClick.current = true;
      setPanning(false);
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = pointers.current;
    if (!active.has(event.pointerId)) return;
    const point = { x: event.clientX, y: event.clientY };
    active.set(event.pointerId, point);
    if (pinchStart.current !== null && active.size >= 2) {
      const [a, b] = active.values();
      controls.pinch(
        Math.hypot(a.x - b.x, a.y - b.y),
        pinchStart.current,
        { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        event.currentTarget,
      );
      return;
    }
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const first = !current.moved;
    if (first) {
      if (Math.hypot(point.x - current.start.x, point.y - current.start.y) <= controls.threshold)
        return;
      // Waiting until the threshold keeps ordinary taps targeted at their button.
      event.currentTarget.setPointerCapture(current.id);
      suppressClick.current = true;
      current.moved = true;
      setPanning(true);
    }
    const now = performance.now();
    controls.drag(
      point.x - current.last.x,
      point.y - current.last.y,
      Math.max(0.008, (now - current.time) / 1000),
      first,
    );
    current.last = point;
    current.time = now;
  }

  function endPointer(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pointers.current.size) return;
    pinchStart.current = null;
    const current = drag.current;
    drag.current = null;
    setPanning(false);
    const cancelled = event.type === "pointercancel";
    const swipe =
      current?.moved && !cancelled
        ? directionFromDelta(
            event.clientX - current.start.x,
            event.clientY - current.start.y,
            controls.swipeDistance,
          )
        : null;
    controls.release(
      !!current?.moved,
      swipe,
      cancelled || !current || performance.now() - current.time > 90,
    );
  }

  return {
    panning,
    viewportRef,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
      onClickCapture(event: React.MouseEvent) {
        if (suppressClick.current && event.detail !== 0) event.stopPropagation();
        suppressClick.current = false;
      },
      onClick: controls.close,
    },
  };
}
