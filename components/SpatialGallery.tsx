"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GalleryCaption } from "@/components/GalleryCaption";
import { SpatialWork } from "@/components/SpatialWork";
import { useGalleryInput } from "@/components/useGalleryInput";
import { useGalleryTransition, type GalleryProps } from "@/components/useGalleryTransition";
import type { NavDirection } from "@/lib/canvasLayout";
import { ORB_PERSPECTIVE } from "@/lib/orbLayout";
import { createLayout, type SpatialView, type Tile } from "@/lib/spatialMotion";
import { createSpatialPlayer } from "@/lib/spatialPlayer";

export function SpatialGallery({
  view,
  paused,
  viewport,
  handleRef,
  requestedWork,
  onFocusChange,
}: GalleryProps & { view: SpatialView; paused: boolean }) {
  const layout = useMemo(() => createLayout(view, viewport), [view, viewport]);
  const [player] = useState(() => createSpatialPlayer(layout, requestedWork));
  const { motion } = player;
  const [focused, setFocused] = useState(() => motion.focused);
  const [hovered, setHovered] = useState<string | null>(null);
  const [hint, setHint] = useState(!focused);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rig = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const wheel = useRef({ lastHop: -Infinity, lastExit: 0, total: 0, closing: false });
  const pinch = useRef<number | null>(null);

  useLayoutEffect(() => player.mount(canvas.current, rig.current, title.current!), [player]);
  useLayoutEffect(() => player.resize(layout), [player, layout]);

  useLayoutEffect(() => {
    motion.pause(paused);
    player.request();
  }, [paused, motion, player]);

  const focus = useCallback(
    (tile: Tile | null) => {
      if (!tile && motion.focused === null) return;
      if (tile) {
        player.transferFocus(tile.key);
        wheel.current.total = 0;
        wheel.current.closing = false;
      }
      motion.focus(tile, performance.now());
      setFocused(tile?.key ?? null);
      setHint(false);
      player.request();
      onFocusChange(tile?.id ?? null);
    },
    [motion, onFocusChange, player],
  );

  // Back/Forward changes the URL independently of a gesture. A local
  // selection is already in motion by the time its URL reaches React.
  useEffect(() => {
    const current = motion.layout.tiles.find((tile) => tile.key === motion.focused);
    if ((current?.id ?? null) === requestedWork) return;
    const frame = requestAnimationFrame(() => {
      focus(requestedWork ? motion.front(requestedWork) : null);
    });
    return () => cancelAnimationFrame(frame);
  }, [requestedWork, motion, focus]);

  const select = useCallback(
    (key: string) => {
      focus(
        key === motion.focused
          ? null
          : (motion.layout.tiles.find((tile) => tile.key === key) ?? null),
      );
    },
    [motion, focus],
  );

  const hover = useCallback(
    (key: string | null) => {
      motion.hover(key, performance.now());
      setHovered(key);
      player.request();
    },
    [motion, player],
  );

  function hop(direction: NavDirection) {
    const tile = motion.neighbor(direction);
    if (tile) focus(tile);
  }

  function interact() {
    motion.interact(performance.now());
    setHint(false);
    player.request();
  }

  const { viewportRef, handlers, panning } = useGalleryInput({
    threshold: 4,
    swipeDistance: 56,
    close: () => focus(null),
    openFront: () => {
      if (!motion.focused) focus(motion.front());
    },
    navigate(direction, element) {
      if (motion.focused) return hop(direction);
      if (element.contains(document.activeElement))
        element.focus({ preventScroll: true });
      interact();
      motion.turn(direction, performance.now());
    },
    wheel(event) {
      interact();
      const { deltaX, deltaY, ctrlKey } = event;
      motion.catchSpin();
      const now = performance.now();
      const state = wheel.current;
      if (!motion.focused) {
        if (
          state.closing &&
          now - state.lastExit < 180 &&
          deltaY >= 0 &&
          Math.abs(deltaX) <= Math.max(12, Math.abs(deltaY))
        ) {
          state.lastExit = now;
          return;
        }
        state.closing = false;
        return motion.scroll(deltaX, deltaY, ctrlKey);
      }
      if (Math.abs(deltaX) > Math.max(12, Math.abs(deltaY))) {
        if (now - state.lastHop < 420) return;
        state.lastHop = now;
        hop(deltaX > 0 ? "right" : "left");
      } else {
        if (now - state.lastExit > 220) state.total = 0;
        state.lastExit = now;
        state.total = Math.max(0, state.total + deltaY * (ctrlKey ? 3 : 1));
        if (state.total > 90) {
          state.total = 0;
          state.closing = true;
          focus(null);
        }
      }
    },
    grab() {
      motion.hold(true);
      motion.catchSpin();
      motion.interact(performance.now());
    },
    drag(dx, dy, seconds, first) {
      interact();
      if (first) motion.settle();
      motion.drag(dx, dy, seconds);
    },
    pinch(distance, start) {
      interact();
      const delta = distance - (pinch.current ?? start);
      pinch.current = distance;
      if (motion.focused) {
        if (distance < start - 70) focus(null);
      } else {
        motion.hold(false);
        motion.catchSpin();
        motion.zoomBy(delta * 0.8);
      }
    },
    release(moved, swipe, paused) {
      motion.hold(false);
      pinch.current = null;
      if (paused) motion.catchSpin();
      if (moved && motion.focused) {
        if (swipe) hop(swipe);
        else focus(layout.tiles.find((t) => t.key === motion.focused) ?? null);
      }
      player.request();
    },
  });
  const hidden = useGalleryTransition(handleRef, viewportRef, player.targets, player.reveal);
  const isOrb = view === "orb";
  const tiles = layout.tiles.map((tile) => (
    <SpatialWork
      key={tile.key}
      tile={tile}
      variant={isOrb ? "orb-work" : "ring-work"}
      focused={tile.key === focused}
      register={player.register}
      onSelect={select}
      onHover={hover}
    />
  ));

  return (
    <>
      <div
        ref={viewportRef}
        {...handlers}
        onLoadCapture={(event) => {
          const image = event.target;
          if (
            isOrb &&
            image instanceof HTMLImageElement &&
            image.classList.contains("canvas-work-image")
          ) {
            player.imageLoaded();
          }
        }}
        className={`canvas-viewport ${view}-viewport${panning ? " is-panning" : ""}${focused ? " is-focused" : ""}${hidden ? " is-transition-hidden" : ""}`}
        style={{ perspective: ORB_PERSPECTIVE }}
        tabIndex={0}
        role="application"
        aria-roledescription="3D gallery"
        aria-label={`Art ${view}`}
        aria-describedby={`${view}-instructions`}
      >
        <p id={`${view}-instructions`} className="sr-only">
          {isOrb
            ? "Arrow keys spin the orb."
            : "Left and right arrow keys turn the ring one piece at a time. Up and down tilt it."}{" "}
          Enter opens the piece in front. Tab moves between visible pieces. In a piece, arrow keys
          move to neighbors and Escape returns to the {view}.
        </p>
        {isOrb ? (
          <>
            <canvas ref={canvas} className="orb-canvas" aria-hidden="true" />
            <div ref={rig} className="orb-rig">
              {tiles}
            </div>
          </>
        ) : (
          tiles
        )}
      </div>
      <GalleryCaption
        view={view}
        titleRef={title}
        focused={layout.tiles.find((tile) => tile.key === focused) ?? null}
        hovered={
          hidden || focused ? null : (layout.tiles.find((tile) => tile.key === hovered) ?? null)
        }
        showHint={!hidden && hint}
        onClose={() => focus(null)}
        onNavigate={hop}
      />
    </>
  );
}
