"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FieldGallery } from "@/components/FieldGallery";
import { GalleryHeader, type GalleryView } from "@/components/GalleryHeader";
import { OrbGallery } from "@/components/OrbGallery";
import { RingGallery } from "@/components/RingGallery";
import { TransitionStage, type TransitionStageHandle } from "@/components/TransitionStage";
import { GalleryTools } from "@/components/GalleryTools";
import { ActiveVideoRef } from "@/components/WorkImage";
import { works } from "@/data/works";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

type GalleryAppProps = {
  view: GalleryView;
};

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
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [paused, setPaused] = useState(false);
  const [indexOpen, setIndexOpen] = useState(false);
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

  const switchView = useCallback((next: GalleryView) => {
    if (next === activeView) return;
    const sources =
      stageRef.current?.captureSnapshot() ??
      viewHandleRef.current?.captureSnapshot() ??
      [];
    pendingMorphRef.current = { sources, fromView: activeView };
    setActiveView(next);
  }, [activeView]);

  useEffect(() => {
    const onPopState = () => {
      setIndexOpen(false);
      switchView(viewFromSearch(window.location.search));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [switchView]);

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
      pendingMorphRef.current = null;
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

  // Hand the first gesture or navigation key to the live view during capture,
  // before the gallery handles the same event. View switches still redirect
  // from the current animation frame.
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onInteract = (event: Event) => {
      const stage = stageRef.current;
      if (!stage?.isActive()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event instanceof KeyboardEvent) {
        if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
        if (target?.closest("dialog, input, textarea, select, [contenteditable]")) return;
        const navigate = event.key.startsWith("Arrow") || event.key === "Escape" || event.key === "Tab";
        const activate = (event.key === "Enter" || event.key === " ") && !target?.closest(".canvas-header");
        if (!navigate && !activate) return;
      } else if (target?.closest(".canvas-header")) {
        return;
      }
      stage.finish();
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

  const onFocusChange = useCallback((workId: string | null) => {
    const url = new URL(window.location.href);
    const current = url.searchParams.get("work");
    if (current === workId) return;

    if (workId) url.searchParams.set("work", workId);
    else url.searchParams.delete("work");

    // Mark the entry itself so Forward → close still returns to the overview.
    // A direct link has no overview behind it, so it closes in place.
    const returnView = window.history.state?.galleryReturnView;
    if (workId && !works.some((work) => work.id === current)) {
      window.history.pushState({ galleryReturnView: viewFromSearch(url.search) }, "", url);
    } else if (!workId && returnView === viewFromSearch(url.search)) {
      window.history.back();
    } else {
      window.history.replaceState(workId ? { galleryReturnView: returnView } : null, "", url);
    }
  }, []);

  const onViewChange = (next: GalleryView) => {
    if (next === activeView) return;
    switchView(next);
    const url = new URL(window.location.href);
    if (next === "ring") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    const galleryReturnView = window.history.state?.galleryReturnView;
    window.history.replaceState({ galleryReturnView }, "", url);
  };

  const View = activeView === "ring" ? RingGallery : activeView === "orb" ? OrbGallery : FieldGallery;

  return (
    <div ref={shellRef} className="canvas-shell" data-view={activeView}>
      <GalleryHeader
        view={activeView}
        currentWork={requestedWork}
        onViewChange={onViewChange}
        onSelect={onFocusChange}
        indexOpen={indexOpen}
        onIndexChange={setIndexOpen}
      />
      <GalleryTools
        video={video}
        view={activeView}
        currentWork={requestedWork}
        paused={paused}
        onPauseChange={setPaused}
      />
      <TransitionStage stageRef={stageRef} viewport={viewport} />
      {viewport && (
        <ActiveVideoRef value={setVideo}>
          <View
            requestedWork={requestedWork}
            onFocusChange={onFocusChange}
            paused={paused || indexOpen}
            viewport={viewport}
            handleRef={viewHandleRef}
            startHidden
            skipBuiltInIntro
          />
        </ActiveVideoRef>
      )}
    </div>
  );
}
