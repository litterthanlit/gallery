"use client";

import Image from "next/image";
import { GalleryIcon } from "@/components/GalleryIcon";
import { WorkIndex } from "@/components/WorkIndex";
import { works } from "@/data/works";
import { withBase } from "@/lib/basePath";

const views = ["ring", "orb", "field"] as const;
export type GalleryView = (typeof views)[number];

type GalleryHeaderProps = {
  view: GalleryView;
  onViewChange: (view: GalleryView) => void;
  currentWork: string | null;
  onSelect: (id: string) => void;
  indexOpen: boolean;
  onIndexChange: (open: boolean) => void;
};

export function GalleryHeader({
  view,
  onViewChange,
  currentWork,
  onSelect,
  indexOpen,
  onIndexChange,
}: GalleryHeaderProps) {
  return (
    <header className="canvas-header">
      <div className="gallery-brand">
        <a
          href="https://www.litt.design"
          className="canvas-logo"
          aria-label="litt.design home"
        >
          <Image
            src={withBase("/logo.png")}
            alt="litt."
            width={723}
            height={814}
            sizes="40px"
            preload
          />
        </a>
        <h1>Selected works</h1>
      </div>

      <div className="gallery-view-toggle" role="group" aria-label="Gallery view">
        {views.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={view === name}
            className="gallery-view-btn"
            onClick={() => onViewChange(name)}
          >
            <GalleryIcon name={name} />
            {name[0].toUpperCase() + name.slice(1)}
          </button>
        ))}
      </div>

      <button
        type="button"
        className="index-trigger"
        aria-haspopup="dialog"
        aria-expanded={indexOpen}
        onClick={() => onIndexChange(true)}
      >
        <GalleryIcon name="index" />
        <span>Index</span>
        <sup aria-hidden="true">{works.length}</sup>
      </button>

      {indexOpen && (
        <WorkIndex
          currentWork={currentWork}
          onSelect={onSelect}
          onClose={() => onIndexChange(false)}
        />
      )}
    </header>
  );
}
