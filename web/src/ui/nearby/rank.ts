// Ranking block-faces near a place by the chance of a ticket for a stay (W27).
// Pure functions: no map, no DOM, so they work the same for the GeoJSON sample and the
// vector tiles, and are easy to test.

import { stayRisk, type BlockFaceProps } from "../../risk";
import {
  distanceToLineMeters,
  linesOf,
  type LineFeature,
} from "../panel/nearest";

/** Walking pace, meters per minute (about 4.8 km/h, an easy city pace). */
export const WALK_METERS_PER_MIN = 80;
/**
 * Streets are a grid, not a straight line: walking distance is about this many times the
 * straight-line distance. Manhattan's grid gives about 1.27 on average; 1.3 errs long.
 */
export const STREET_FACTOR = 1.3;

/** The walking limits the user can pick, in minutes. */
export const WALK_CHOICES = [3, 5, 10] as const;
export type WalkMinutes = (typeof WALK_CHOICES)[number];

/** How many spots to show. */
export const MAX_RESULTS = 5;

type Position = [number, number];

/** A feature as the map returns it: line geometry plus block-face properties. */
export interface RiskFeature extends LineFeature {
  properties: unknown;
}

export interface NearbySpot {
  props: BlockFaceProps;
  id: string;
  /** Chance of a ticket for the stay (0–1). */
  risk: number;
  /** Straight-line distance from the place to the curb, meters. */
  meters: number;
  /** Estimated walk, whole minutes (at least 1). */
  walkMinutes: number;
  /** Where to put the spot's number on the map: the middle of its line. */
  labelAt: Position;
}

/** Estimated walking minutes for a straight-line distance, rounded up, at least 1. */
export function walkMinutesFor(meters: number): number {
  return Math.max(
    1,
    Math.ceil((meters * STREET_FACTOR) / WALK_METERS_PER_MIN - 1e-9),
  );
}

/** Straight-line meters reachable within a walk of `minutes`. */
export function radiusMetersFor(minutes: number): number {
  return (minutes * WALK_METERS_PER_MIN) / STREET_FACTOR;
}

/** A [west, south, east, north] box around a point, `meters` out on every side. */
export function boundsAround(
  lng: number,
  lat: number,
  meters: number,
): [[number, number], [number, number]] {
  const dLat = meters / 110_540;
  const dLng = meters / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [
    [lng - dLng, lat - dLat],
    [lng + dLng, lat + dLat],
  ];
}

/** Length of a line in (flat, lat-scaled) degrees: only used to compare and walk along. */
function flatLength(line: readonly Position[], kx: number): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    total += Math.hypot(
      (line[i][0] - line[i - 1][0]) * kx,
      line[i][1] - line[i - 1][1],
    );
  }
  return total;
}

/** The point halfway along a line. */
export function midpointOf(line: readonly Position[]): Position {
  if (line.length === 1) return line[0];
  const kx = Math.cos((line[0][1] * Math.PI) / 180);
  let left = flatLength(line, kx) / 2;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const step = Math.hypot((bx - ax) * kx, by - ay);
    if (step >= left && step > 0) {
      const t = left / step;
      return [ax + (bx - ax) * t, ay + (by - ay) * t];
    }
    left -= step;
  }
  return line[line.length - 1];
}

/**
 * The block-faces within a walk of `maxMinutes` from (lng, lat), safest first, at most
 * `limit`. Risk is compared in whole percentage points, so a hair-thin difference never puts
 * a farther curb ahead of a closer one; ties go to the shorter walk.
 *
 * Features may repeat (vector tiles cut a block-face where tiles meet): each id counts once,
 * at its closest piece. `excludeId` (the user's own spot) is left out.

 *
 * TODO(follow-up): leave out curbs where parking isn't allowed once R1's parking rules
 * are in, and consider ranking low-confidence curbs lower (see notes/W27.md).
 */
export function rankNearby(
  features: readonly RiskFeature[],
  lng: number,
  lat: number,
  maxMinutes: number,
  startHour: number,
  stayHours: number,
  excludeId?: string,
  limit = MAX_RESULTS,
): NearbySpot[] {
  const maxMeters = radiusMetersFor(maxMinutes);
  const byId = new Map<
    string,
    { props: BlockFaceProps; meters: number; longest: Position[]; len: number }
  >();
  const kx = Math.cos((lat * Math.PI) / 180);

  for (const feature of features) {
    const props = feature.properties as BlockFaceProps | null;
    if (!props || props.id === undefined || props.id === null) continue;
    const id = String(props.id);
    if (id === excludeId) continue;
    for (const line of linesOf(feature.geometry)) {
      if (line.length === 0) continue;
      const meters = distanceToLineMeters(lng, lat, line);
      const len = flatLength(line, kx);
      const seen = byId.get(id);
      if (!seen) {
        byId.set(id, { props, meters, longest: line, len });
      } else {
        if (meters < seen.meters) seen.meters = meters;
        if (len > seen.len) {
          seen.longest = line;
          seen.len = len;
        }
      }
    }
  }

  const spots: NearbySpot[] = [];
  for (const [id, { props, meters, longest }] of byId) {
    if (meters > maxMeters) continue;
    spots.push({
      props,
      id,
      risk: stayRisk(props, startHour, stayHours),
      meters,
      walkMinutes: walkMinutesFor(meters),
      labelAt: midpointOf(longest),
    });
  }
  const points = (risk: number) => Math.round(risk * 100);
  spots.sort(
    (a, b) =>
      points(a.risk) - points(b.risk) ||
      a.meters - b.meters ||
      (a.id < b.id ? -1 : 1),
  );
  return spots.slice(0, limit);
}
