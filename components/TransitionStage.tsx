"use client";

import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { GalleryView } from "@/components/GalleryHeader";
import { works } from "@/data/works";
import { ORB_PERSPECTIVE } from "@/lib/orbLayout";
import {
  buildEntryChoreography,
  buildMorphChoreography,
  captureMidFlight,
  sampleChoreography,
  type ChoreographyPlan,
} from "@/lib/pieceMorph";
import { createStageRenderer, type StageRenderer } from "@/lib/stageRenderer";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

const IMAGE_WAIT_CAP_MS = 220;
const IMAGE_READY_RATIO = 0.65;

export type TransitionStageHandle = {
  startEntry: (toView: GalleryView, activeHandle: GalleryViewHandle, viewport: Viewport) => void;
  startMorph: (
    sources: PieceRect[],
    fromView: GalleryView,
    toView: GalleryView,
    activeHandle: GalleryViewHandle,
    viewport: Viewport,
  ) => void;
  captureSnapshot: () => PieceRect[] | null;
  registerPieces: (pieces: PieceRect[]) => void;
  nudgeComplete: () => void;
  isActive: () => boolean;
};

type TransitionStageProps = {
  stageRef: React.RefObject<TransitionStageHandle | null>;
  viewport: Viewport | null;
};

type Running = {
  plan: ChoreographyPlan;
  activeHandle: GalleryViewHandle;
  waitingForImages: boolean;
  waitStartedAt: number;
  elapsed: number;
  progress: number;
  speed: number;
  uniqueWorkIds: string[];
};

export function TransitionStage({ stageRef, viewport }: TransitionStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<StageRenderer | null>(null);
  const viewportRef = useRef<Viewport>({ width: 0, height: 0 });
  const runningRef = useRef<Running | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (viewport) viewportRef.current = viewport;
  }, [viewport]);

  useLayoutEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      runningRef.current = null;
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  const registerFromPieces = (pieces: PieceRect[]) => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    for (const p of pieces) {
      if (p.image) renderer.registerImage(p.workId, p.image);
    }
  };

  const stopLoop = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  // Delay WebGL setup until an animation is needed. A reduced-motion visit
  // should never pay for shaders, a drawing buffer, or texture uploads.
  const getRenderer = () => {
    const canvas = canvasRef.current;
    if (!canvas || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    rendererRef.current ??= createStageRenderer(canvas);
    return rendererRef.current.ready ? rendererRef.current : null;
  };

  const finishActive = (activeHandle: GalleryViewHandle) => {
    stopLoop();
    runningRef.current = null;
    activeHandle.setTransitionActive(false);
    activeHandle.onTransitionComplete();
    rendererRef.current?.clear();
    if (canvasRef.current) canvasRef.current.style.opacity = "0";
  };

  const startLoop = () => {
    stopLoop();
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let last = performance.now();

    const tick = (now: number) => {
      const run = runningRef.current;
      const renderer = rendererRef.current;
      const size = viewportRef.current;
      if (!run) return;
      // The DOM view is hidden until handoff, even after a context loss.
      if (!renderer?.ready || motion.matches || size.width < 20 || size.height < 20) {
        finishActive(run.activeHandle);
        return;
      }

      const dtMs = Math.max(0, now - last);
      last = now;

      const liveTargets = run.activeHandle.getTargets();
      registerFromPieces(liveTargets);

      // On initial entry, give the browser a brief moment for thumbnails to decode
      // so the ribbons sweep in with crisp artwork instead of blank frames.
      if (run.waitingForImages) {
        const ready = renderer.readyCount(run.uniqueWorkIds);
        const needed = Math.ceil(run.uniqueWorkIds.length * IMAGE_READY_RATIO);
        const waited = now - run.waitStartedAt;
        if (ready >= needed || waited >= IMAGE_WAIT_CAP_MS || run.uniqueWorkIds.length === 0) {
          run.waitingForImages = false;
        } else {
          rafRef.current = requestAnimationFrame(tick);
          return;
        }
      }

      run.elapsed += dtMs * run.speed;
      const progress = Math.min(1, run.elapsed / run.plan.durationMs);
      run.progress = progress;

      if (progress >= 1) {
        finishActive(run.activeHandle);
        return;
      }

      const pieces = sampleChoreography(run.plan, progress, liveTargets, size);
      if (canvasRef.current && canvasRef.current.style.opacity !== "1") {
        canvasRef.current.style.opacity = "1";
      }
      renderer.draw({
        width: size.width,
        height: size.height,
        perspective: ORB_PERSPECTIVE,
        pieces,
      });

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  };

  useImperativeHandle(stageRef, () => ({
    startEntry(toView, activeHandle, vp) {
      viewportRef.current = vp;
      const targets = activeHandle.getTargets();
      if (!targets.length || !getRenderer()) {
        finishActive(activeHandle);
        return;
      }

      registerFromPieces(targets);
      activeHandle.setTransitionActive(true);

      const plan = buildEntryChoreography(targets, vp, works, toView);
      const uniqueWorkIds = Array.from(new Set(targets.map((t) => t.workId)));
      const now = performance.now();

      runningRef.current = {
        plan,
        activeHandle,
        waitingForImages: true,
        waitStartedAt: now,
        elapsed: 0,
        progress: 0,
        speed: 1,
        uniqueWorkIds,
      };
      if (canvasRef.current) canvasRef.current.style.opacity = "1";
      startLoop();
    },

    startMorph(sources, fromView, toView, activeHandle, vp) {
      viewportRef.current = vp;
      const targets = activeHandle.getTargets();
      const renderer = sources.length && targets.length ? getRenderer() : null;
      if (!renderer) {
        finishActive(activeHandle);
        return;
      }
      registerFromPieces(sources);
      registerFromPieces(targets);

      activeHandle.setTransitionActive(true);
      const plan = buildMorphChoreography(sources, targets, vp, fromView, toView);
      const now = performance.now();

      runningRef.current = {
        plan,
        activeHandle,
        waitingForImages: false,
        waitStartedAt: now,
        elapsed: 0,
        progress: 0,
        speed: 1,
        uniqueWorkIds: [],
      };

      // Paint frame 0 synchronously so there is zero flash between the old view and the canvas.
      if (canvasRef.current) canvasRef.current.style.opacity = "1";
      renderer.draw({
        width: vp.width,
        height: vp.height,
        perspective: ORB_PERSPECTIVE,
        pieces: sampleChoreography(plan, 0, targets, vp),
      });

      startLoop();
    },

    captureSnapshot() {
      const run = runningRef.current;
      if (!run) return null;
      const size = viewportRef.current;
      if (size.width < 20 || size.height < 20) return null;
      const liveTargets = run.activeHandle.getTargets();
      registerFromPieces(liveTargets);
      return captureMidFlight(run.plan, run.progress, liveTargets, size);
    },

    registerPieces(pieces) {
      registerFromPieces(pieces);
    },

    nudgeComplete() {
      const run = runningRef.current;
      if (!run) return;
      run.waitingForImages = false;
      // Gently accelerate the remaining flight so the user's hand always wins
      // without jarring jumps.
      run.speed = Math.max(run.speed, run.plan.mode === "entry" ? 3.8 : 2.6);
    },

    isActive() {
      return runningRef.current !== null;
    },
  }));

  return (
    <canvas
      ref={canvasRef}
      className="transition-stage-canvas"
      aria-hidden="true"
    />
  );
}
