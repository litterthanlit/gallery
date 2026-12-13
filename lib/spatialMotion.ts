import { clamp, easeCameraMove, lerp } from "@/lib/camera";
import type { NavDirection } from "@/lib/canvasLayout";
import * as orb from "@/lib/orbLayout";
import * as ring from "@/lib/ringLayout";
import type { Viewport } from "@/lib/transitionTypes";
import { works } from "@/data/works";

export type SpatialView = "ring" | "orb";
export type Tile = ring.RingTile | orb.OrbTile;
export type Pose = { yaw: number; pitch: number; dolly: number };

export function createLayout(view: SpatialView, size: Viewport) {
  const { width, height } = size;
  if (view === "ring") {
    const camera = ring.ringView(width, height);
    return {
      view,
      size,
      camera,
      radius: camera.radius,
      tiles: ring.placeOnRing(works, width, height),
      pitch: ring.restPitch(width, height),
    };
  }
  const radius = orb.orbRadius(width, height);
  return {
    view,
    size,
    radius,
    tiles: orb.placeOnOrb(works, radius, width, height),
    pitch: 0,
  };
}

export type Layout = ReturnType<typeof createLayout>;

type Tween = {
  from: Pose;
  to: Pose;
  amounts: Map<string, number>;
  start: number;
  duration: number;
};

const tuning = {
  ring: { yaw: ring.INITIAL_YAW, drift: 0.045, minSpeed: 0.01 },
  orb: { yaw: Math.PI / 5, drift: 0.07, minSpeed: 0.02 },
};
const SPIN_PITCH_LIMIT = Math.PI / 3;
const duration = { open: 490, hop: 390, close: 340, turn: 260 };
const DRIFT_DELAY = 2600;
const DRIFT_RAMP = 1800;

/** One camera per mounted view. Timestamps are in ms, integration steps in seconds. */
export class SpatialMotion {
  layout: Layout;
  pose: Pose;
  focused: string | null = null;
  hovered: string | null = null;
  amounts = new Map<string, number>();
  clock = 0;
  private lastInteraction = 0;
  private held = false;
  private paused = false;
  swipe: { key: string; x: number; y: number; scale: number; release: number | null } | null = null;
  private restPitch: number;
  private tween: Tween | null = null;
  private velocity = { yaw: 0, pitch: 0 };
  private zoomTarget = 0;

  constructor(layout: Layout, requestedWork: string | null) {
    this.layout = layout;
    this.restPitch = layout.pitch;
    this.pose = { yaw: tuning[layout.view].yaw, pitch: layout.pitch, dolly: 0 };
    // A deep link or view switch must have its final pose before entry starts.
    const tile = requestedWork && this.front(requestedWork);
    if (tile) {
      this.focused = tile.key;
      this.pose = this.openPose(tile);
      this.settle();
    }
  }

  resize(layout: Layout) {
    if (layout === this.layout) return;
    const ratio = layout.radius / this.layout.radius;
    if (layout.view === "ring" && !this.focused) {
      const overview = this.tween?.to ?? this.pose;
      overview.pitch = ring.clampPitch(overview.pitch + layout.pitch - this.layout.pitch);
    }
    this.layout = layout;
    this.restPitch = layout.pitch;
    this.zoomTarget *= ratio;
    this.pose = { ...this.pose, dolly: this.pose.dolly * ratio };
    if (this.tween) {
      this.tween.from.dolly *= ratio;
      this.tween.to.dolly *= ratio;
    }
  }

  front(workId?: string): Tile | null {
    const layout = this.layout;
    const pose = this.tween?.to ?? this.pose;
    if (layout.view === "ring") {
      const tiles = workId ? layout.tiles.filter((t) => t.id === workId) : layout.tiles;
      return ring.frontTile(tiles, pose.yaw);
    }
    const tiles = workId ? layout.tiles.filter((t) => t.id === workId) : layout.tiles;
    return orb.frontTile(tiles, pose.pitch, pose.yaw);
  }

  neighbor(direction: NavDirection): Tile | null {
    const { layout, focused, pose } = this;
    const from = layout.tiles.find((tile) => tile.key === focused);
    if (!from) return null;
    const step = direction === "left" || direction === "up" ? -1 : 1;
    if (layout.view === "ring" && "index" in from) {
      const tiles = layout.tiles;
      return tiles[(from.index + step + tiles.length) % tiles.length];
    }
    if (layout.view === "orb") {
      const next = orb.findOrbNeighbor(layout.tiles, from.key, direction, pose.pitch, pose.yaw);
      if (next) return next;
    }
    // Fall back to catalog order if there is no visible Orb neighbor.
    const index = works.findIndex((work) => work.id === from.id);
    const next = works[(index + step + works.length) % works.length];
    return layout.tiles.find((tile) => tile.id === next.id) ?? null;
  }

  private openPose(tile: Tile): Pose {
    const r = this.layout.radius;
    if ("angle" in tile) return { yaw: ring.yawToFront(tile.angle), pitch: 0.16, dolly: r * 0.3 };
    const { pitch, yaw } = orb.rotationToFront(tile.x, tile.y, tile.z);
    return { pitch, yaw, dolly: orb.focusDolly(r) };
  }

  focus(tile: Tile | null, now: number) {
    const { view } = this.layout;
    const hopping = this.focused !== null;
    if (!hopping && view === "ring") this.restPitch = this.pose.pitch;
    this.focused = tile?.key ?? null;
    if (tile) {
      this.animate(this.openPose(tile), hopping ? duration.hop : duration.open, now);
    } else {
      const pitch =
        view === "ring"
          ? this.restPitch
          : clamp(this.pose.pitch, -SPIN_PITCH_LIMIT, SPIN_PITCH_LIMIT);
      this.animate({ ...this.pose, pitch, dolly: 0 }, duration.close, now);
    }
  }

  turn(direction: NavDirection, now: number) {
    const { view, tiles } = this.layout;
    const target = this.tween?.to ?? this.pose;
    const slot = view === "ring" ? (2 * Math.PI) / Math.max(1, tiles.length) : 0.55;
    const tilt = view === "ring" ? -0.12 : 0.32;
    const yaw = target.yaw + (direction === "left" ? slot : direction === "right" ? -slot : 0);
    const pitch = target.pitch + (direction === "up" ? tilt : direction === "down" ? -tilt : 0);
    this.animate(
      {
        ...target,
        yaw,
        pitch:
          view === "ring"
            ? ring.clampPitch(pitch)
            : clamp(pitch, -SPIN_PITCH_LIMIT, SPIN_PITCH_LIMIT),
      },
      duration.turn,
      now,
    );
  }

  private animate(to: Pose, duration: number, now: number) {
    this.lastInteraction = now;
    this.catchSpin();
    this.tween = {
      from: { ...this.pose },
      to,
      amounts: new Map(this.amounts),
      start: now,
      duration,
    };
  }

  /** A drag can interrupt a hop. Keep the current pose and settle the open tile. */
  settle() {
    this.tween = null;
    this.amounts.clear();
    if (this.focused) this.amounts.set(this.focused, 1);
    this.zoomTarget = this.pose.dolly;
  }

  interact(now: number) {
    this.lastInteraction = now;
  }

  hover(key: string | null, now: number) {
    this.hovered = key;
    if (key) this.interact(now);
  }

  pause(paused: boolean) {
    this.paused = paused;
    if (paused) this.catchSpin();
  }

  hold(held: boolean) {
    this.held = held;
    if (held) this.swipe = null;
  }

  catchSpin() {
    this.velocity = { yaw: 0, pitch: 0 };
  }

  zoomBy(delta: number) {
    const { radius, view } = this.layout;
    this.zoomTarget =
      view === "ring"
        ? clamp(this.zoomTarget + delta, -0.7 * radius, 0.55 * radius)
        : clamp(this.zoomTarget + delta, -1.1 * radius, 0.45 * radius);
  }

  scroll(dx: number, dy: number, ctrl: boolean) {
    if (!this.focused && this.tween?.amounts.size && Math.abs(dy) >= Math.abs(dx)) return;
    if (this.tween) this.settle();
    if (Math.abs(dx) > Math.abs(dy)) {
      this.pose.yaw -= dx * (this.layout.view === "ring" ? 1 / (this.layout.radius * 1.4) : 0.004);
    } else {
      this.zoomBy(-dy * (ctrl ? 2.4 : 0.6));
    }
  }

  private tilt(delta: number) {
    // At a pole an open Orb can be tilted past the free-spin limit. Let
    // the user move back toward that range without snapping to its edge.
    const limit = this.focused
      ? Math.PI / 2
      : Math.max(SPIN_PITCH_LIMIT, Math.abs(this.pose.pitch));
    const pitch = this.pose.pitch + delta;
    this.pose.pitch =
      this.layout.view === "ring" ? ring.clampPitch(pitch) : clamp(pitch, -limit, limit);
  }

  drag(dx: number, dy: number, seconds: number) {
    const { layout, pose } = this;
    if (this.focused) {
      if (layout.view === "ring") {
        pose.yaw += dx * 0.0018;
        const swipe = (this.swipe ??= { key: this.focused, x: 0, y: 0, scale: 1, release: null });
        swipe.x += dx;
        swipe.y += dy;
        swipe.scale = 0.65 / (1 + Math.hypot(swipe.x, swipe.y) / 140);
      } else {
        pose.yaw += dx * 0.0022;
        this.tilt(-dy * 0.0022);
      }
      return;
    }
    let yaw, pitch;
    if (layout.view === "ring") {
      // Drag along the ring to turn, across it to tilt, even in portrait.
      const { tx, ty } = layout.camera;
      yaw = (dx * tx + dy * ty) / (layout.radius * 1.4);
      pitch = (dy * tx - dx * ty) * 0.0028;
    } else {
      const sensitivity =
        1 / Math.max(1, layout.radius * orb.perspectiveScale(layout.radius + pose.dolly));
      yaw = (dx * sensitivity) / Math.max(0.5, Math.cos(pose.pitch));
      pitch = -dy * sensitivity;
    }
    this.velocity.yaw = clamp(lerp(this.velocity.yaw, yaw / seconds, 0.6), -3.5, 3.5);
    this.velocity.pitch = clamp(lerp(this.velocity.pitch, pitch / seconds, 0.6), -1.6, 1.6);
    pose.yaw += yaw;
    this.tilt(pitch);
  }

  private sampleTween(tween: Tween, now: number, reduced: boolean) {
    const { from, to, amounts } = tween;
    const t = reduced ? 1 : clamp((now - tween.start) / tween.duration, 0, 1);
    const turning = !this.focused && amounts.size === 0;
    const eased = turning ? 1 - (1 - t) ** 3 : easeCameraMove(t);
    this.pose = {
      yaw: (turning ? lerp : orb.lerpAngle)(from.yaw, to.yaw, eased),
      pitch: lerp(from.pitch, to.pitch, eased),
      dolly: lerp(from.dolly, to.dolly, eased),
    };
    if (t === 1) return this.settle();
    for (const [key, value] of amounts) this.amounts.set(key, value * (1 - eased));
    if (this.focused)
      this.amounts.set(this.focused, lerp(amounts.get(this.focused) ?? 0, 1, eased));
  }

  /** Advance the camera and return ms until the next frame, or null to sleep. */
  advance(now: number, dt: number, reduced: boolean, hidden: boolean): number | null {
    const { view } = this.layout;
    if (this.swipe && !this.held) {
      const swipe = this.swipe;
      if (swipe.release === null) {
        swipe.release = now;
        swipe.x *= swipe.scale;
        swipe.y *= swipe.scale;
      }
      const t = (now - swipe.release) * 0.028;
      swipe.scale = (1 + t) * Math.exp(-t);
      if (reduced || swipe.scale < 0.001) this.swipe = null;
    }
    if (this.tween) this.sampleTween(this.tween, now, reduced);
    if (this.tween) return 0;
    if (reduced) this.catchSpin();
    let zooming = false;
    if (!this.held) {
      const gap = this.zoomTarget - this.pose.dolly;
      this.pose.dolly += reduced || Math.abs(gap) <= 0.1 ? gap : gap * Math.min(1, dt * 12);
      zooming = Math.abs(gap) > 0.1 && !reduced;
    }
    if (reduced || hidden) return null;
    if (this.held) return null;

    const speed = this.velocity;
    if (Math.hypot(speed.yaw, speed.pitch) > tuning[view].minSpeed) {
      const decay = Math.pow(0.91, dt * 60);
      speed.yaw *= decay;
      speed.pitch *= decay;
      this.pose.yaw += speed.yaw * dt;
      this.tilt(speed.pitch * dt);
      return 0;
    }
    if (this.swipe || zooming) return 0;
    if (this.focused || this.hovered || this.paused) return null;
    const idle = now - this.lastInteraction - DRIFT_DELAY;
    if (idle < 0) return -idle;
    if (view === "ring") this.clock += dt;
    const ramp = Math.min(1, idle / DRIFT_RAMP);
    this.pose.yaw += tuning[view].drift * ramp * dt;
    this.tilt((this.restPitch - this.pose.pitch) * Math.min(1, dt * 0.5) * ramp);
    return 0;
  }
}
