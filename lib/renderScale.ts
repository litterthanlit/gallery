/** Keep the moving canvas within a pixel budget on Retina and large displays.
 * The open artwork uses its own full-resolution DOM image or video.
 */
export function renderScale(width: number, height: number) {
  return Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(1_600_000 / (width * height)));
}

/** Both renderers need the same curvature at the view switch handoff. */
export const CURVE_GRID = 8;
