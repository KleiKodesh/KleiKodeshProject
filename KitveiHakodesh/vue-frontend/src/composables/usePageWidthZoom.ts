/**
 * The navigation pages (catalog, search, settings...) zoom out as the room they get narrows:
 * full size from FULL_SIZE_WIDTH up, scaled down in proportion below it, never under MIN_ZOOM.
 * One rule for wherever such a page is drawn - the main area and the rail's side panel.
 * CSS zoom scales the whole page (text, spacing, icons) and Chromium hands zoomed geometry to
 * the page's scrollers and measurements.
 */
const FULL_SIZE_WIDTH = 360
const MIN_ZOOM = 0.85

export function pageZoomForWidth(width: number): number {
  if (width <= 0) return 1
  return Math.max(MIN_ZOOM, Math.min(1, width / FULL_SIZE_WIDTH))
}
