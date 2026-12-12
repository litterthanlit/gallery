"use client";

import Image from "next/image";
import { createContext, useContext, useEffect, useState, type RefCallback } from "react";
import type { Work } from "@/data/works";
import { withBase } from "@/lib/basePath";

/** Must match `images.qualities` in next.config.ts. */
export const TILE_QUALITY = 62;
const DETAIL_QUALITY = 85;
/** Keep the sharp layer around while a piece shrinks back, so it doesn't pop. */
const DETAIL_LINGER_MS = 900;

// Connect just the open video to the controls outside the moving tile.
export const ActiveVideoRef = createContext<RefCallback<HTMLVideoElement> | null>(null);

type WorkImageProps = {
  work: Work;
  /** `sizes` for the always-on tile image — its largest on-screen width. */
  tileSizes: string;
  /** `sizes` for the sharp layer shown while the piece is open. */
  detailSizes: string;
  /** Load and show the sharp layer. */
  detail: boolean;
  loading?: "lazy" | "eager";
};

/**
 * A work as two layers: a small optimized tile that always loads, and a
 * detail layer — the full-size image, or the video for motion pieces — that
 * only loads when the piece is opened and fades in over it.
 */
export function WorkImage({
  work,
  tileSizes,
  detailSizes,
  detail,
  loading = "lazy",
}: WorkImageProps) {
  // Animated GIFs can't be resized by the optimizer — serve them as-is, once.
  const animated = work.src.toLowerCase().endsWith(".gif");
  const [lingering, setLingering] = useState(detail);
  const [detailLoaded, setDetailLoaded] = useState(false);
  if (detail && !lingering) setLingering(true);

  useEffect(() => {
    if (detail || !lingering) return;
    const timer = window.setTimeout(() => {
      setLingering(false);
      setDetailLoaded(false);
    }, DETAIL_LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [detail, lingering]);

  const videoRef = useContext(ActiveVideoRef);
  const showDetail = !animated && (detail || lingering);
  // Some films start on black. Keep a sharp still for reduced motion until
  // the visitor explicitly presses Play, without preloading the film.
  const showPoster = showDetail && work.video && !detailLoaded &&
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  return (
    <>
      <Image
        src={withBase(work.src)}
        alt=""
        width={work.width}
        height={work.height}
        sizes={showPoster ? detailSizes : tileSizes}
        quality={TILE_QUALITY}
        loading={loading}
        unoptimized={animated}
        draggable={false}
        className="canvas-work-image"
      />
      {showDetail && work.video ? (
        <video
          ref={detail ? videoRef : null}
          width={work.width}
          height={work.height}
          muted
          loop
          playsInline
          preload="none"
          aria-hidden="true"
          onPlaying={() => setDetailLoaded(true)}
          className={`canvas-work-image-detail${detailLoaded ? " is-loaded" : ""}`}
        >
          {work.video.map((source) => (
            <source
              key={source}
              src={withBase(source)}
              type={source.endsWith(".webm") ? "video/webm" : "video/mp4"}
            />
          ))}
        </video>
      ) : showDetail ? (
        <Image
          src={withBase(work.src)}
          alt=""
          width={work.width}
          height={work.height}
          sizes={detailSizes}
          quality={DETAIL_QUALITY}
          loading="eager"
          fetchPriority="high"
          draggable={false}
          onLoad={() => setDetailLoaded(true)}
          className={`canvas-work-image-detail${detailLoaded ? " is-loaded" : ""}`}
        />
      ) : null}
    </>
  );
}
