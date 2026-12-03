/**
 * Shared screen-space & 3D piece representation used to hand pieces seamlessly
 * between gallery states (Ring, Orb, Field) and the entry choreography.
 */

export type Viewport = {
  width: number;
  height: number;
};

export type PieceRect = {
  /** Catalog work id (e.g. "litopia"). */
  workId: string;
  /** Unique slot key inside its view. */
  key: string;
  /** Screen-space center X, Y (CSS px from viewport top-left). */
  cx: number;
  cy: number;
  /** Rendered screen-space width & height (CSS px). */
  width: number;
  height: number;
  /** Opacity (0..1). */
  opacity: number;
  /** Depth for painter's order (larger = nearer viewer). */
  depth: number;
  /** View-space 3D center (CSS px from viewport center; +Z toward viewer). */
  vx?: number;
  vy?: number;
  vz?: number;
  /**
   * Optional full 4×4 view-space transform matrix (column-major, CSS px) and
   * unscaled local width/height — provided by 3D views like the Orb so the
   * morph renderer matches their exact perspective and orientation.
   */
  matrix?: Float32Array;
  localWidth?: number;
  localHeight?: number;
  /** Surface curvature (1 / CSS px) in unscaled piece pixels (Orb only). */
  curveX?: number;
  curveY?: number;
  /** Corner radius in screen CSS px (1 for Ring/Orb, ~3 for Field). */
  radius?: number;
  /** Drop shadow strength (0 for curved Orb, 1 for flat Ring/Field). */
  shadow?: number;
  /** Depth-of-field blur strength (0 = sharp, 1 = far soft focus). */
  blur?: number;
  /** True when this piece is the currently focused / open work. */
  focused?: boolean;
  /** Natural ordering index inside the view (used for wave staggers). */
  order?: number;
  /** Reference to an already-loaded DOM image element when available. */
  image?: HTMLImageElement;
};

export type GalleryViewHandle = {
  /** Capture the exact live screen-space state of every visible piece right now. */
  captureSnapshot: () => PieceRect[];
  /** Query the live target state of every piece in this view. */
  getTargets: () => PieceRect[];
  /** Hide or show the view's pieces while the transition stage draws them. */
  setTransitionActive: (active: boolean) => void;
  /** Called on the exact frame the transition finishes and hands control back. */
  onTransitionComplete: () => void;
};
