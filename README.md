# Art — litt.

A gallery for works from [litt.design/art](https://www.litt.design/art).

## Run locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000/art](http://localhost:3000/art). The root redirects there too.

## How to explore

The site opens on the **Ring** (pieces standing along the rim of an invisible crater). Switch to the **Orb** (pieces on a rotating globe) or the **Field** (an endless masonry wall) from the header, or link to them directly: `/art?view=orb`, `/art?view=field`.

Every open piece has its own link: `/art?work=litopia` or `/art?view=field&work=litopia`. Opening a piece adds a history entry, so the browser's **Back** closes it; hopping between pieces updates the link in place, and switching views keeps the open piece. Old `/art?view=ring` links still work.

**Index** lists the collection with thumbnails. Search by title or year, then select a piece or press **Enter** to open the first match. **Copy link** shares the current view and work. **Fullscreen** is available in supported browsers.

In **Ring** and **Orb**, the nearest piece stays in full color as the others gradually fade with distance. Hover over a piece or press **Tab** to bring it into focus.

**Pause** stops automatic rotation across Ring and Orb. Reduced motion skips the animated entrance, view transitions, and automatic rotation. Motion pieces show their poster until you press **Play** when reduced motion is enabled.

### Ring

The catalog stands in order along the rim of an invisible crater, each piece at its own height on a mountainous ridge, like a slow procession.

- **Drag** along the ring to turn it, or across it to tilt. On tall screens the ring stands nearly upright. Flings carry momentum, and it drifts when left alone
- **Scroll / pinch** to move closer or farther; horizontal trackpad scroll turns it
- **Click** a piece to bring it forward; the rest of the ring dims and the camera eases in
- **Swipe**, arrows, or the ← → buttons step to the next or previous piece around the ring
- **Esc**, **Back**, click empty space, or scroll / pinch out to return
- Keyboard: ← → turn one piece at a time, ↑ ↓ tilt, **Enter** opens the piece in front

The ridge's shape (relief height, the slow swell) lives in [`lib/ringLayout.ts`](lib/ringLayout.ts).

### Orb

- The globe fits between the controls on desktop and fills most of the width on phones. It stays round as you tilt it and drifts slowly when left alone.
- Pieces follow the curve in staggered rows that narrow toward the poles. Works fade as they turn away, and only the near side responds to clicks.
- **Drag** to spin — fling it for inertia, grab it to catch it
- **Scroll / pinch** to move closer or farther; horizontal trackpad scroll spins
- **Hover** a piece for its title, **click** to peel it off the sphere and bring it forward, flat and at full size
- **Swipe**, arrows, or the ← → buttons hop to a neighboring piece
- **Esc**, **Back**, click empty space, or scroll / pinch out to return
- Keyboard: arrows spin the orb, **Enter** opens the piece facing you, **Tab** moves between visible pieces

### Field

A Cosmos-style infinite canvas with roomier gutters: equal-width columns of work at their true proportions, repeating in every direction. Each column cycles through the whole catalog in its own order, so every piece is always nearby.

- **Drag** or **scroll** (trackpad) to wander — flings carry a little momentum
- **Pinch** or **⌘/Ctrl + scroll** to zoom at the cursor
- **Click** a piece to bring it up; the rest of the wall steps back
- **Swipe**, arrows, or the ← → buttons hop to the neighboring piece
- **Esc**, **Back**, click empty space, or scroll away to return
- Keyboard: arrows pan the wall, **Enter** opens the piece in the middle

Layout constants (column width, gutter, how many columns fit) live in [`lib/fieldLayout.ts`](lib/fieldLayout.ts).

## How a frame reaches the screen

[`GalleryApp`](components/GalleryApp.tsx) owns browser history and measures the viewport. It mounts one view at a time. [`useGalleryInput`](components/useGalleryInput.ts) handles gestures and keyboard input across all three views. Each camera decides how to respond.

- **Ring and Orb** share [`SpatialMotion`](lib/spatialMotion.ts) for camera movement and focus. [`spatialFrame`](lib/spatialFrame.ts) projects tiles into reusable buffers. [`spatialPlayer`](lib/spatialPlayer.ts) schedules frames and applies the results to buttons and the Orb canvas. Both views sleep between interactions until an image loads or idle rotation resumes.
- **Field** moves a single world element. [`fieldCamera`](lib/fieldCamera.ts) keeps a margin of mounted tiles around the viewport so small pans can reuse the same list. Each placement has its own ID, while the URL uses the catalog work ID.
- **Entry and view switches** use [`TransitionStage`](components/TransitionStage.tsx). It reads the incoming view's projected tiles through `getTargets()` and calls `reveal()` when the view can take over. Treat target data as read-only and valid for the current frame. Capture a new snapshot when redirecting an animation in progress.

## Link previews

Shared links unfurl with a generated card: `/art/og` for the gallery and `/art/og?work=<id>` for a single piece (the artwork, title, year and its number in the catalog). Cards are rendered on demand by [`app/og/route.tsx`](app/og/route.tsx) and cached for a week.

Previews need an absolute URL. On Vercel it's picked up automatically; for a custom domain set `NEXT_PUBLIC_SITE_URL` (e.g. `https://art.litt.design`).

## Add a work

1. Drop the image into [`public/works/`](public/works/).
2. Add an entry to [`data/works.ts`](data/works.ts) with `width` / `height` (natural pixel size):

```ts
{
  id: "piece-slug",
  title: "Piece Title",
  year: 2025,
  src: "/works/piece-slug.jpg",
  width: 1600,
  height: 1200,
  note: "Optional one-liner",
}
```

Images are resized and converted (AVIF/WebP) by `next/image` on request, so drop in the full-resolution file. Tiles load a small version and the full-size one loads only when a piece is opened. Animated GIFs can't be resized and are served as-is, so keep them small (or use a video).

## Checks

```bash
npm test
npm run lint
npm run build
npx playwright install chromium
npm run test:e2e
```

The browser tests start or reuse a local server. To test a running build, set `PLAYWRIGHT_BASE_URL` to its origin, such as `http://localhost:3000`. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use an installed Chromium binary instead of Playwright’s download.

## Stack

Next.js App Router, TypeScript, Tailwind CSS v4. Static catalog — no CMS or backend.
