// The area the risk data covers, read from the loaded risk source rather than hardcoded,
// so it grows by itself when the data does (e.g. citywide later).
//
// The area is a bounding box: the smallest west/south/east/north rectangle around every
// block-face. It's cheap and works for both kinds of source:
//  - Vector tiles (the real PMTiles, the default): the `bounds` the tiles declare.
//  - GeoJSON (the fake sample, with ?risk=sample): computed from the features.
// A box is rough. Around the Upper West Side it also takes in slivers of Central Park,
// the Hudson and a few blocks just outside the pilot. Spots there count as "inside".
// TODO(follow-up): if that misleads users, ship an exact coverage outline with the tiles
// (e.g. a small GeoJSON from the pipeline, or PMTiles metadata) and test against that.

import type {
  GeoJSONSource,
  Map as MapLibreMap,
  VectorTileSource,
} from "maplibre-gl";
import { RISK_SOURCE_ID } from "./riskLayer";

/** [[west, south], [east, north]] in degrees, the same shape MapLibre's fitBounds takes. */
export type Bounds = [[number, number], [number, number]];

/** Vector sources say this (the whole world) when the tiles don't declare their extent. */
const MAX_PLAUSIBLE_SPAN_DEG = 5;

/** Bounding box of every coordinate in a GeoJSON object, or null if it has none. */
export function bboxOfGeoJSON(data: unknown): Bounds | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === "number" && typeof value[1] === "number") {
      const [x, y] = value as [number, number];
      west = Math.min(west, x);
      east = Math.max(east, x);
      south = Math.min(south, y);
      north = Math.max(north, y);
      return;
    }
    value.forEach(visit);
  };
  const walk = (obj: unknown): void => {
    if (!obj || typeof obj !== "object") return;
    const o = obj as Record<string, unknown>;
    if (Array.isArray(o.features)) o.features.forEach(walk);
    if (Array.isArray(o.geometries)) o.geometries.forEach(walk);
    if (o.geometry) walk(o.geometry);
    if ("coordinates" in o) visit(o.coordinates);
  };
  walk(data);
  return west <= east && south <= north
    ? [
        [west, south],
        [east, north],
      ]
    : null;
}

/** A vector source's declared [west, south, east, north], or null if it's just "the world". */
export function boundsFromTileJSON(
  bounds: readonly number[] | undefined,
): Bounds | null {
  if (!bounds || bounds.length !== 4 || !bounds.every(Number.isFinite))
    return null;
  const [west, south, east, north] = bounds;
  const tooBig =
    east - west > MAX_PLAUSIBLE_SPAN_DEG ||
    north - south > MAX_PLAUSIBLE_SPAN_DEG;
  return west < east && south < north && !tooBig
    ? [
        [west, south],
        [east, north],
      ]
    : null;
}

export function isInsideBounds(
  bounds: Bounds,
  lng: number,
  lat: number,
): boolean {
  const [[west, south], [east, north]] = bounds;
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

/**
 * The area the loaded risk data covers, or null if it isn't known (source missing, not
 * loaded yet, or tiles that don't declare their extent).
 */
export async function riskCoverage(map: MapLibreMap): Promise<Bounds | null> {
  const source = map.getSource(RISK_SOURCE_ID);
  if (!source) return null;
  try {
    if (source.type === "geojson") {
      return bboxOfGeoJSON(await (source as GeoJSONSource).getData());
    }
    if (source.type === "vector") {
      // Only set once the TileJSON (or PMTiles header) has loaded.
      return boundsFromTileJSON((source as VectorTileSource).bounds);
    }
  } catch (err) {
    console.error(err);
  }
  return null;
}
