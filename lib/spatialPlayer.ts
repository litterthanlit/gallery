import { clamp } from "@/lib/camera";
import { ORB_PERSPECTIVE, smoothstep } from "@/lib/orbLayout";
import { createOrbRenderer, type OrbPiece, type OrbRenderer } from "@/lib/orbRenderer";
import { createSpatialFrame, type ProjectedTile, type SpatialFrame } from "@/lib/spatialFrame";
import { SpatialMotion, type Layout } from "@/lib/spatialMotion";

type Button = {
  element: HTMLButtonElement;
  image?: HTMLImageElement;
  width?: number;
  transform?: string;
  opacity?: string;
  layer?: number;
  interactive?: boolean;
  onCanvas?: boolean;
};

function isSurface(piece: ProjectedTile): piece is ProjectedTile & OrbPiece {
  return (
    piece.onSurface &&
    !!piece.image &&
    !!piece.matrix &&
    piece.localWidth !== undefined &&
    piece.localHeight !== undefined &&
    piece.curveX !== undefined &&
    piece.curveY !== undefined
  );
}

/** DOM state belongs to a mounted button, not to the catalog work it depicts. */
function paint(
  frame: SpatialFrame,
  motion: SpatialMotion,
  buttons: Map<string, Button>,
  rig: HTMLDivElement | null,
  title: HTMLDivElement,
  renderer: OrbRenderer | null,
) {
  if (rig) rig.style.transform = frame.cameraCss;
  const surfaces: OrbPiece[] = [];
  if (!motion.focused) title.style.opacity = "0";

  for (const piece of frame.pieces) {
    const button = buttons.get(piece.key);
    if (!button) continue;
    const { element } = button;
    const { style } = element;
    const { layoutWidth, transform, layer, interactive } = piece;
    const orb = motion.layout.view === "orb";
    if (!orb && !motion.amounts.size && piece.width > piece.tile.tileSizePx * 1.15 && piece.image) {
      const sizes = `${Math.ceil(layoutWidth)}px`;
      if (piece.image.sizes !== sizes) piece.image.sizes = sizes;
    }
    if (button.width !== layoutWidth) {
      button.width = layoutWidth;
      const height = layoutWidth / piece.tile.aspect;
      style.width = `${layoutWidth}px`;
      style.height = `${height}px`;
      if (orb) {
        style.marginLeft = `${-layoutWidth / 2}px`;
        style.marginTop = `${-height / 2}px`;
      }
    }
    if (button.transform !== transform) style.transform = button.transform = transform;
    const onCanvas = !!renderer?.ready && isSurface(piece);
    const opacity = onCanvas ? "1" : piece.opacity.toFixed(3);
    if (button.opacity !== opacity) style.opacity = button.opacity = opacity;
    if (button.layer !== layer) {
      button.layer = layer;
      style.zIndex = String(layer);
    }
    if (button.interactive !== interactive) {
      button.interactive = interactive;
      style.pointerEvents = interactive ? "auto" : "none";
    }

    if (element.tabIndex !== piece.tabIndex) element.tabIndex = piece.tabIndex;
    // Flat pieces keep their sharp DOM image/video. A lost context also
    // returns all drawing to the buttons until the canvas recovers.
    if (button.onCanvas !== onCanvas) {
      button.onCanvas = onCanvas;
      element.toggleAttribute("data-gl", onCanvas);
    }
    if (onCanvas) surfaces.push(piece);
    if (piece.focused) {
      const t = clamp((piece.amount - 0.6) / 0.4, 0, 1);
      const reveal = orb ? t : smoothstep(t);
      const x = orb ? piece.cx : motion.layout.size.width / 2;
      const y = piece.cy + piece.height / 2 + 22 + (1 - reveal) * 8;
      title.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translateX(-50%)`;
      title.style.opacity = reveal.toFixed(3);
    }
  }
  renderer?.draw({ ...motion.layout.size, perspective: ORB_PERSPECTIVE, pieces: surfaces });
}

/** A view sleeps until input, image load, context change, or the idle drift deadline.
 * While the stage owns the screen, only update its targets when the camera moves. */
export function createSpatialPlayer(initial: Layout, requestedWork: string | null) {
  const motion = new SpatialMotion(initial, requestedWork);
  const buttons = new Map<string, Button>();
  let frame = createSpatialFrame(initial);
  let hidden = true;
  let raf: number | null = null;
  let timer: number | null = null;
  let last = 0;
  let reduced = false;
  let draw: (() => void) | null = null;

  function request() {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    if (draw && raf === null) raf = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    raf = null;
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    const delay = motion.advance(now, dt, reduced, hidden);
    const settling = frame.update(motion, reduced ? 1 : dt);
    if (!hidden) draw?.();
    if (settling || delay === 0) request();
    else if (delay !== null) timer = window.setTimeout(request, delay);
  }

  return {
    motion,
    request,
    targets: () => frame.pieces,
    transferFocus(key: string) {
      if (motion.focused && buttons.get(motion.focused)?.element === document.activeElement) {
        buttons.get(key)?.element.focus({ preventScroll: true });
      }
    },
    reveal() {
      hidden = false;
      last = performance.now();
      motion.interact(last);
      if (raf !== null) cancelAnimationFrame(raf);
      tick(last);
    },
    imageLoaded() {
      if (!hidden) request();
    },
    register(key: string, element: HTMLButtonElement | null) {
      if (!element) {
        buttons.delete(key);
        return;
      }
      const image = element.querySelector<HTMLImageElement>("img.canvas-work-image") ?? undefined;
      buttons.set(key, { element, image });
    },
    resize(layout: Layout) {
      if (layout !== motion.layout) {
        motion.resize(layout);
        frame = createSpatialFrame(layout);
      }
      for (const piece of frame.pieces) piece.image = buttons.get(piece.key)?.image;
      frame.update(motion, 0);
      if (!hidden) draw?.();
    },
    mount(canvas: HTMLCanvasElement | null, rig: HTMLDivElement | null, title: HTMLDivElement) {
      const media = window.matchMedia("(prefers-reduced-motion: reduce)");
      const renderer = canvas && createOrbRenderer(canvas);
      draw = () => paint(frame, motion, buttons, rig, title, renderer);
      function syncMotion() {
        reduced = media.matches;
        if (!hidden) request();
      }
      syncMotion();
      media.addEventListener("change", syncMotion);
      canvas?.addEventListener("webglcontextlost", request);
      canvas?.addEventListener("webglcontextrestored", request);
      return () => {
        draw = null;
        if (raf !== null) cancelAnimationFrame(raf);
        if (timer !== null) window.clearTimeout(timer);
        raf = timer = null;
        media.removeEventListener("change", syncMotion);
        canvas?.removeEventListener("webglcontextlost", request);
        canvas?.removeEventListener("webglcontextrestored", request);
        renderer?.dispose();
      };
    },
  };
}
