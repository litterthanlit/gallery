"use client";

import { memo, useCallback } from "react";
import { WorkImage } from "@/components/WorkImage";
import type { Tile } from "@/lib/spatialMotion";

type SpatialWorkProps = {
  tile: Tile;
  focused: boolean;
  variant: "orb-work" | "ring-work";
  register: (key: string, el: HTMLButtonElement | null) => void;
  onSelect: (key: string) => void;
  onHover: (key: string | null) => void;
};

/**
 * One tile on the orb (or the ring). Position, scale, opacity, size and tab
 * order are written every frame by the gallery straight to the DOM, so React
 * only renders this when focus changes.
 */
export const SpatialWork = memo(function SpatialWork({
  tile,
  focused,
  variant,
  register,
  onSelect,
  onHover,
}: SpatialWorkProps) {
  const attach = useCallback(
    (element: HTMLButtonElement | null) => {
      register(tile.key, element);
    },
    [register, tile.key],
  );
  return (
    <button
      ref={attach}
      type="button"
      className={`canvas-work ${variant}${focused ? " is-focused" : ""}`}
      data-tile-key={tile.key}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(tile.key);
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") onHover(tile.key);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") onHover(null);
      }}
      onFocus={() => onHover(tile.key)}
      onBlur={() => onHover(null)}
      aria-label={`${tile.title}, ${tile.year}`}
      aria-pressed={focused}
    >
      <span className="canvas-work-plane" aria-hidden="true" />
      <WorkImage
        work={tile}
        tileSizes={`${tile.tileSizePx}px`}
        detailSizes={`${tile.focusSizePx}px`}
        detail={focused}
        loading="eager"
      />
    </button>
  );
});
