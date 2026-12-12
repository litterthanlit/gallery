import { useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { GalleryViewHandle, PieceRect, Viewport } from "@/lib/transitionTypes";

export type GalleryProps = {
  requestedWork: string | null;
  onFocusChange: (workId: string | null) => void;
  viewport: Viewport;
  handleRef: RefObject<GalleryViewHandle | null>;
};

/** The stage holds this handle throughout a flight, even across a resize. */
export function useGalleryTransition(
  handleRef: GalleryProps["handleRef"],
  viewportRef: RefObject<HTMLDivElement | null>,
  targets: () => PieceRect[],
  reveal: () => void,
) {
  const [hidden, setHidden] = useState(true);
  const latest = useRef({ targets, reveal });
  useLayoutEffect(() => {
    latest.current = { targets, reveal };
  });
  useImperativeHandle(
    handleRef,
    () => ({
      getTargets: () => latest.current.targets(),
      reveal() {
        latest.current.reveal();
        // The canvas clears in this same frame, before React's next commit.
        viewportRef.current?.classList.remove("is-transition-hidden");
        setHidden(false);
      },
    }),
    [viewportRef],
  );
  return hidden;
}
