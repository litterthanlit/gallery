"use client";

import { useEffect, useState } from "react";
import type { GalleryView } from "@/components/GalleryHeader";
import { GalleryIcon } from "@/components/GalleryIcon";

function FullscreenButton() {
  const [fullscreen, setFullscreen] = useState(false);
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    const sync = () => {
      setFullscreen(Boolean(document.fullscreenElement));
      setAvailable(document.fullscreenEnabled);
    };
    sync();
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  if (!available) return null;
  const label = fullscreen ? "Exit fullscreen" : "Fullscreen";
  return (
    <button
      type="button"
      className="tool-button fullscreen-button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await document.documentElement.requestFullscreen();
        } catch {
          // A host frame may disallow fullscreen despite advertising support.
          setAvailable(false);
        }
      }}
    >
      <GalleryIcon name={fullscreen ? "shrink" : "expand"} />
      <span>{label}</span>
    </button>
  );
}

function VideoButton({ video }: { video: HTMLVideoElement }) {
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPlaying(!video.paused);
    let resume = false;
    const play = () => void video.play().catch(sync);
    const onVisibilityChange = () => {
      if (document.hidden) {
        resume = !video.paused;
        video.pause();
      } else if (resume) {
        play();
      }
    };
    const onMotionChange = () => {
      if (motion.matches) {
        resume = false;
        video.pause();
      }
    };

    video.addEventListener("play", sync);
    video.addEventListener("pause", sync);
    motion.addEventListener("change", onMotionChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    video.setAttribute("muted", "");
    if (!motion.matches && !document.hidden) play();
    sync();
    return () => {
      video.removeEventListener("play", sync);
      video.removeEventListener("pause", sync);
      motion.removeEventListener("change", onMotionChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      // The image lingers as the piece shrinks. Stop decoding right away.
      video.pause();
    };
  }, [video]);

  const label = playing ? "Pause video" : "Play video";
  return (
    <button
      type="button"
      className="tool-button video-button"
      aria-label={label}
      title={label}
      onClick={() => {
        if (video.paused) void video.play().catch(() => setPlaying(false));
        else video.pause();
      }}
    >
      <GalleryIcon name={playing ? "pause" : "play"} size={17} />
      <span>{playing ? "Pause" : "Play"}</span>
    </button>
  );
}

function CopyLink() {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");

  useEffect(() => {
    if (status !== "copied") return;
    const id = window.setTimeout(() => setStatus("idle"), 1800);
    return () => clearTimeout(id);
  }, [status]);

  if (status === "manual") {
    return (
      <input
        className="work-url"
        aria-label="Link to work"
        autoFocus
        readOnly
        value={window.location.href}
        onFocus={(event) => event.target.select()}
        onBlur={() => setStatus("idle")}
      />
    );
  }
  const copied = status === "copied";
  const label = copied ? "Copied" : "Copy link";
  return (
    <button
      className="tool-button copy-button"
      type="button"
      aria-label={label}
      title={label}
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(window.location.href);
          setStatus("copied");
        } catch {
          setStatus("manual");
        }
      }}
    >
      <GalleryIcon name={copied ? "check" : "link"} size={18} />
      <span>{label}</span>
    </button>
  );
}

type GalleryToolsProps = {
  view: GalleryView;
  currentWork: string | null;
  video: HTMLVideoElement | null;
  paused: boolean;
  onPauseChange: (paused: boolean) => void;
};

export function GalleryTools({ view, currentWork, video, paused, onPauseChange }: GalleryToolsProps) {
  const action = paused ? "Resume rotation" : "Pause rotation";
  return (
    <div className="gallery-tools">
      {!currentWork && view !== "field" && (
        <button
          className="tool-button rotation-button"
          type="button"
          aria-label={action}
          title={action}
          onClick={() => onPauseChange(!paused)}
        >
          <GalleryIcon name={paused ? "play" : "pause"} size={17} />
          <span>{paused ? "Resume" : "Pause"}</span>
        </button>
      )}
      <div className="right-tools">
        {video && <VideoButton video={video} />}
        {currentWork && <CopyLink key={currentWork} />}
        <FullscreenButton />
      </div>
    </div>
  );
}
