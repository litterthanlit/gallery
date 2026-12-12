import type { Ref } from "react";
import type { GalleryView } from "@/components/GalleryHeader";
import { GalleryIcon } from "@/components/GalleryIcon";
import { works, type Work } from "@/data/works";

type GalleryCaptionProps = {
  titleRef: Ref<HTMLDivElement>;
  view: GalleryView;
  focused: Work | null;
  hovered: Work | null;
  showHint: boolean;
  onClose: () => void;
  onNavigate: (direction: "left" | "right") => void;
};

export function GalleryCaption({
  titleRef,
  view,
  focused,
  hovered,
  showHint,
  onClose,
  onNavigate,
}: GalleryCaptionProps) {
  const number = focused ? works.findIndex((work) => work.id === focused.id) + 1 : 0;
  return (
    <>
      <div ref={titleRef} className="orb-title" aria-hidden="true">
        {focused && (
          <>
            <span className="canvas-work-name-title">{focused.title}</span>
            <span className="canvas-work-name-year">{focused.year}</span>
          </>
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {focused ? `${focused.title}, ${focused.year}. ${number} of ${works.length}.` : ""}
      </p>

      {focused ? (
        <>
          <button
            type="button"
            className="orb-close tool-button"
            aria-label={`Back to the ${view}`}
            aria-keyshortcuts="Escape"
            onClick={onClose}
          >
            <GalleryIcon name="back" />
            <span>Back</span>
            <kbd aria-hidden="true">Esc</kbd>
          </button>
          <div className="canvas-focus-nav">
            <button
              type="button"
              className="round-button canvas-nav-btn"
              aria-label="Previous work"
              onClick={() => onNavigate("left")}
            >
              <GalleryIcon name="back" />
            </button>
            <span className="canvas-caption-index">
              {String(number).padStart(2, "0")} <span>/</span> {String(works.length).padStart(2, "0")}
            </span>
            <button
              type="button"
              className="round-button canvas-nav-btn"
              aria-label="Next work"
              onClick={() => onNavigate("right")}
            >
              <GalleryIcon name="forward" />
            </button>
          </div>
          {focused.note && <p className="canvas-caption-note">{focused.note}</p>}
        </>
      ) : hovered ? (
        <p key={hovered.id} className="canvas-hint orb-hover-label" aria-hidden="true">
          {hovered.title}
          <span className="canvas-work-name-year">{hovered.year}</span>
        </p>
      ) : showHint ? (
        <p className="canvas-hint gesture-hint">
          <span>
            <GalleryIcon name="drag" size={16} />
            {view === "field" ? "Drag to pan" : "Drag to rotate"}
          </span>
          <span className="scroll-hint">
            <GalleryIcon name="scroll" size={16} />
            {view === "field" ? "Scroll to pan" : "Scroll to zoom"}
          </span>
          <span className="open-hint">
            <GalleryIcon name="pointer" size={16} />
            <span className="mouse-hint">Click to open</span>
            <span className="touch-hint">Tap to open</span>
          </span>
        </p>
      ) : null}
    </>
  );
}
