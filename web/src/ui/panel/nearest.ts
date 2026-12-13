// Finding the block-face closest to a point. Pure geometry, so it works the same for
// GeoJSON features (the fake sample) and vector-tile features (the production PMTiles).

/** The parts of a GeoJSON feature this module reads. */
export interface LineFeature {
  geometry: { type: string; coordinates?: unknown };
}

export interface Nearest<F> {
  feature: F;
  /** Distance from the point to the feature, in meters. */
  meters: number;
}

const METERS_PER_DEGREE_LAT = 110_540;
const METERS_PER_DEGREE_LNG_AT_EQUATOR = 111_320;

type Position = [number, number];

function isPosition(value: unknown): value is Position {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  );
}

/** The lines of a LineString or MultiLineString; other geometry types give none. */
export function linesOf(geometry: LineFeature["geometry"]): Position[][] {
  const coords = geometry.coordinates;
  if (!Array.isArray(coords)) return [];
  if (geometry.type === "LineString") return [coords.filter(isPosition)];
  if (geometry.type === "MultiLineString") {
    return coords
      .filter(Array.isArray)
      .map((line: unknown[]) => line.filter(isPosition));
  }
  return [];
}

/**
 * Distance in meters from a point to a line, in a flat projection around the point.
 * Accurate to well under a meter over a few hundred meters, which is all we need.
 */
export function distanceToLineMeters(
  lng: number,
  lat: number,
  line: readonly Position[],
): number {
  const kx = METERS_PER_DEGREE_LNG_AT_EQUATOR * Math.cos((lat * Math.PI) / 180);
  const ky = METERS_PER_DEGREE_LAT;
  const pts = line.map(([x, y]) => [(x - lng) * kx, (y - lat) * ky]);
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(pts[0][0], pts[0][1]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    // Where the closest point falls along the segment, clamped to its ends.
    const t =
      len2 === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/**
 * The feature closest to (lng, lat), or null if none is within `maxMeters`.
 * Ties go to the first feature.
 */
export function nearestFeature<F extends LineFeature>(
  features: readonly F[],
  lng: number,
  lat: number,
  maxMeters = Infinity,
): Nearest<F> | null {
  let best: Nearest<F> | null = null;
  for (const feature of features) {
    for (const line of linesOf(feature.geometry)) {
      const meters = distanceToLineMeters(lng, lat, line);
      if (meters <= maxMeters && (best === null || meters < best.meters)) {
        best = { feature, meters };
      }
    }
  }
  return best;
}

/**
 * The point on a feature's lines closest to (lng, lat), as [lng, lat], or null if it has
 * no lines. Used to remember where a picked curb is (W29: the parked car, share links).
 */
export function closestPoint(
  feature: LineFeature,
  lng: number,
  lat: number,
): Position | null {
  const kx = METERS_PER_DEGREE_LNG_AT_EQUATOR * Math.cos((lat * Math.PI) / 180);
  const ky = METERS_PER_DEGREE_LAT;
  let best: Position | null = null;
  let bestD = Infinity;
  const consider = (x: number, y: number) => {
    const d = Math.hypot((x - lng) * kx, (y - lat) * ky);
    if (d < bestD) {
      bestD = d;
      best = [x, y];
    }
  };
  for (const line of linesOf(feature.geometry)) {
    if (line.length === 1) consider(line[0][0], line[0][1]);
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1];
      const [bx, by] = line[i];
      const dx = (bx - ax) * kx;
      const dy = (by - ay) * ky;
      const len2 = dx * dx + dy * dy;
      const t =
        len2 === 0
          ? 0
          : Math.min(
              1,
              Math.max(0, ((lng - ax) * kx * dx + (lat - ay) * ky * dy) / len2),
            );
      consider(ax + t * (bx - ax), ay + t * (by - ay));
    }
  }
  return best;
}

/** Ground meters covered by one screen pixel at a latitude and zoom (512 px tiles). */
export function metersPerPixel(lat: number, zoom: number): number {
  return (
    (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom + 9)
  );
}
