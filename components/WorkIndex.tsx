"use client";

import Image from "next/image";
import { useLayoutEffect, useRef, useState } from "react";
import { GalleryIcon } from "@/components/GalleryIcon";
import { TILE_QUALITY } from "@/components/WorkImage";
import { works } from "@/data/works";
import { withBase } from "@/lib/basePath";

const entries = works.map((work, i) => ({
  ...work,
  number: String(i + 1).padStart(2, "0"),
  searchText: `${work.title} ${work.year}`.toLowerCase(),
}));

type WorkIndexProps = {
  currentWork: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
};

export function WorkIndex({ currentWork, onSelect, onClose }: WorkIndexProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const matches = entries.filter((entry) => entry.searchText.includes(search));

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function select(id: string) {
    onClose();
    onSelect(id);
  }

  return (
    <dialog
      className="work-index"
      ref={dialogRef}
      aria-labelledby="index-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="index-panel">
        <div className="index-heading">
          <h2 id="index-title">Work index</h2>
          <button
            className="round-button"
            aria-label="Close index"
            onClick={onClose}
          >
            <GalleryIcon name="close" />
          </button>
        </div>
        <label className="index-search">
          <GalleryIcon name="search" size={18} />
          <input
            type="search"
            aria-label="Search by title or year"
            placeholder="Search by title or year"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && matches.length && !event.nativeEvent.isComposing) {
                event.preventDefault();
                select(matches[0].id);
              }
            }}
          />
        </label>
        <div className="index-results">
          <p role="status" className={matches.length ? "sr-only" : "index-empty"}>
            {matches.length
              ? `${matches.length} ${matches.length === 1 ? "work" : "works"}`
              : "No works found. Try a different title or year."}
          </p>
          {matches.map((work) => (
            <button
              key={work.id}
              className="index-row"
              onClick={() => select(work.id)}
              aria-current={work.id === currentWork || undefined}
            >
              <span className="index-number" aria-hidden="true">
                {work.number}
              </span>
              <Image
                src={withBase(work.src)}
                width={work.width}
                height={work.height}
                quality={TILE_QUALITY}
                sizes="52px"
                alt=""
              />
              <span className="index-title">
                {work.title}
                {work.video && <GalleryIcon name="play" size={14} />}
              </span>
              <span className="index-year">{work.year}</span>
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}
