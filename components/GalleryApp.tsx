"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { FieldGallery } from "@/components/FieldGallery";
import { GalleryHeader, type GalleryView } from "@/components/GalleryHeader";
import { OrbGallery } from "@/components/OrbGallery";
import { RingGallery } from "@/components/RingGallery";
import { TransitionStage, type TransitionStageHandle } from "@/components/TransitionStage";
import { works } from "@/data/works";
import { withBase } from "@/lib/basePath";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

type GalleryAppProps = {
  view: GalleryView;
};

// History API calls need withBase; pathname already omits it.
function urlFor(pathname: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function viewFromSearch(search: string): GalleryView {
  const value = new URLSearchParams(search).get("view");
  return value === "orb" || value === "field" ? value : "ring";
}

/**
 * Owns the URL and orchestrates fluid piece choreography: the gallery opens by
 * gathering pieces from curving ribbons into place, and switching between Ring,
 * Orb and Field morphs every piece smoothly from its live position to its next
 * state without dropping frames.
 */
export function GalleryApp({ view }: GalleryAppProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [activeView, setActiveView] = useState<GalleryView>(view);
  const [viewport, setViewport] = useState<Viewport | null>(null);

  const shellRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<TransitionStageHandle | null>(null);
  const viewHandleRef = useRef<GalleryViewHandle | null>(null);
  const hasEnteredRef = useRef(false);
  const pendingMorphRef = useRef<{
    sources: PieceRect[];
    fromView: GalleryView;
  } | null>(null);

  const workParam = searchParams.get("work");
  const requestedWork = works.some((work) => work.id === workParam)
    ? workParam
    : null;

  // True while the open piece sits on a history entry we pushed, so closing
  // it can step Back instead of leaving a dead entry behind.
  const pushedRef = useRef(false);

  // Measure once at the shell so incoming views already know the viewport on frame 0.
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = entry.contentRect.width;
      const height = entry.contentRect.height;
      if (width < 20 || height < 20) return;
      setViewport((prev) =>
        prev && prev.width === width && prev.height === height ? prev : { width, height },
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onPopState = () => {
      pushedRef.current = false;
      const next = viewFromSearch(window.location.search);
      setActiveView((current) => {
        if (current === next) return current;
        const sources =
          stageRef.current?.captureSnapshot() ??
          viewHandleRef.current?.captureSnapshot() ??
          [];
        pendingMorphRef.current = { sources, fromView: current };
        return next;
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Keep the tab title on the open piece while browsing (the server sets it
  // for the first load via generateMetadata).
  useEffect(() => {
    const work = works.find((item) => item.id === requestedWork);
    document.title = work ? `${work.title} — litt.` : "Art — litt.";
  }, [requestedWork]);

  // Trigger the initial ribbon entry once measured, or a state morph on every view switch.
  // Runs in useLayoutEffect (after the child view's useLayoutEffect) so the transition
  // canvas paints frame 0 before the browser composites — zero blank frame.
  useLayoutEffect(() => {
    if (!viewport) return;
    const stage = stageRef.current;
    const handle = viewHandleRef.current;
    if (!stage || !handle) return;

    if (!hasEnteredRef.current) {
      hasEnteredRef.current = true;
      stage.startEntry(activeView, handle, viewport);
      return;
    }

    const pending = pendingMorphRef.current;
    if (pending) {
      pendingMorphRef.current = null;
      stage.startMorph(pending.sources, pending.fromView, activeView, handle, viewport);
    }
  }, [activeView, viewport]);

  // A hand always wins: interacting with the canvas during entry/morph smoothly
  // accelerates settling instead of blocking the user.
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onInteract = (event: Event) => {
      const stage = stageRef.current;
      if (!stage?.isActive()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".canvas-header")) return;
      stage.nudgeComplete();
    };
    shell.addEventListener("pointerdown", onInteract, { capture: true });
    shell.addEventListener("wheel", onInteract, { capture: true, passive: true });
    window.addEventListener("keydown", onInteract, { capture: true });
    return () => {
      shell.removeEventListener("pointerdown", onInteract, { capture: true });
      shell.removeEventListener("wheel", onInteract, { capture: true });
      window.removeEventListener("keydown", onInteract, { capture: true });
    };
  }, []);

  const onFocusChange = useCallback(
    (workId: string | null) => {
      const params = new URLSearchParams(window.location.search);
      const current = params.get("work");
      if (current === workId) return;

      if (workId) params.set("work", workId);
      else params.delete("work");
      const url = urlFor(pathname, params);

      if (workId && !current) {
        window.history.pushState(null, "", withBase(url));
        pushedRef.current = true;
      } else if (!workId && pushedRef.current) {
        pushedRef.current = false;
        window.history.back();
      } else {
        window.history.replaceState(null, "", withBase(url));
      }
    },
    [pathname],
  );

  const onViewChange = useCallback(
    (next: GalleryView) => {
      if (next === activeView) return;
      const sources =
        stageRef.current?.captureSnapshot() ??
        viewHandleRef.current?.captureSnapshot() ??
        [];
      pendingMorphRef.current = { sources, fromView: activeView };
      setActiveView(next);

      // Keep the open piece when switching views; update URL synchronously in place.
      const params = new URLSearchParams(window.location.search);
      if (next === "ring") params.delete("view");
      else params.set("view", next);
      pushedRef.current = false;
      window.history.replaceState(null, "", withBase(urlFor(pathname, params)));
    },
    [activeView, pathname],
  );

  return (
    <div ref={shellRef} className="canvas-shell">
      <GalleryHeader view={activeView} onViewChange={onViewChange} />
      <TransitionStage stageRef={stageRef} viewport={viewport} />
      {activeView === "orb" ? (
        <OrbGallery
          key="orb"
          requestedWork={requestedWork}
          onFocusChange={onFocusChange}
          viewport={viewport}
          handleRef={viewHandleRef}
          startHidden
          skipBuiltInIntro
        />
      ) : activeView === "ring" ? (
        <RingGallery
          key="ring"
          requestedWork={requestedWork}
          onFocusChange={onFocusChange}
          viewport={viewport}
          handleRef={viewHandleRef}
          startHidden
          skipBuiltInIntro
        />
      ) : (
        <FieldGallery
          key="field"
          requestedWork={requestedWork}
          onFocusChange={onFocusChange}
          viewport={viewport}
          handleRef={viewHandleRef}
          startHidden
          skipBuiltInIntro
        />
      )}
    </div>
  );
}
