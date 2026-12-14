// Where to move the map so the picked spot isn't hidden under the spot panel or the
// controls (W22). Pure geometry, in screen pixels from the map's top-left corner.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Room a point needs around it: the search pin stands about this far above its point. */
const PIN = { side: 16, above: 40, below: 12 };

/**
 * The part of the map left to show the spot in: clear of the panel (a bottom sheet if it
 * spans the map's width, otherwise a card on the right) and of the top-left controls
 * (below them or beside them, whichever leaves the roomier area).
 */
export function freeArea(view: Box, panel: Box, controls: Box | null): Box {
  const sheet = panel.right - panel.left >= view.right - view.left - 1;
  const base = sheet
    ? { ...view, bottom: panel.top }
    : { ...view, right: panel.left };
  if (!controls) return base;
  const below = { ...base, top: Math.max(base.top, controls.bottom) };
  const beside = { ...base, left: Math.max(base.left, controls.right) };
  return room(beside) > room(below) ? beside : below;
}

/**
 * How far to pan (MapLibre `panBy` pixels) so the points can be seen, or null if they
 * already can. The first point is the one that matters most: if they don't all fit in the
 * free area, only that one is kept in view.
 */
export function panToReveal(
  points: ScreenPoint[],
  view: Box,
  panel: Box,
  controls: Box | null,
): [number, number] | null {
  if (points.length === 0) return null;
  const box = around(points);
  const hidden =
    !contains(view, box) ||
    overlaps(box, panel) ||
    (controls !== null && overlaps(box, controls));
  if (!hidden) return null;

  const free = freeArea(view, panel, controls);
  const fits =
    box.right - box.left <= free.right - free.left &&
    box.bottom - box.top <= free.bottom - free.top;
  if (!fits && points.length > 1) {
    return panToReveal(points.slice(0, 1), view, panel, controls);
  }
  return [
    Math.round((box.left + box.right - free.left - free.right) / 2),
    Math.round((box.top + box.bottom - free.top - free.bottom) / 2),
  ];
}

function around(points: ScreenPoint[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    left: Math.min(...xs) - PIN.side,
    top: Math.min(...ys) - PIN.above,
    right: Math.max(...xs) + PIN.side,
    bottom: Math.max(...ys) + PIN.below,
  };
}

/** The shorter side of a box: how comfortably something fits in it. */
function room(box: Box): number {
  return Math.min(box.right - box.left, box.bottom - box.top);
}

function contains(outer: Box, inner: Box): boolean {
  return (
    inner.left >= outer.left &&
    inner.top >= outer.top &&
    inner.right <= outer.right &&
    inner.bottom <= outer.bottom
  );
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}
