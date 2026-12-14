// The area the risk data covers, read from the loaded risk source rather than hardcoded,
// so it grows by itself when the data does (e.g. citywide later).
//
// The real map tiles carry an outline of that area in their metadata (W15; contract
// RISK_COVERAGE_KEY in pipeline/nycparking/schema.py). Without one (the fake sample with
// ?risk=sample, or tiles built before W15) the area is the bounding box of the data, which
// is rough: it takes in water, parks and blocks just outside.

import type {
  GeoJSONSource,
  Map as MapLibreMap,
  VectorTileSource,
} from "maplibre-gl";
import { PMTiles } from "pmtiles";
import { RISK_SOURCE_ID } from "./riskLayer";

/** [[west, south], [east, north]] in degrees, the same shape MapLibre's fitBounds takes. */
export type Bounds = [[number, number], [number, number]];

/** GeoJSON MultiPolygon coordinates: polygons, each an outer ring and then its holes. */
export type Outline = [number, number][][][];

export interface Coverage {
  /** Box around the area, for showing it on the map. */
  bounds: Bounds;
  /** The area itself, or null if only the box is known. */
  outline: Outline | null;
}

/** Key in the risk tiles' metadata (RISK_COVERAGE_KEY in the pipeline's schema.py). */
const METADATA_KEY = "coverage";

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

/** The outline in the tiles' metadata, or null if it has none or isn't a MultiPolygon. */
export function outlineFromMetadata(metadata: unknown): Outline | null {
  const shape = (metadata as Record<string, unknown> | null | undefined)?.[
    METADATA_KEY
  ] as { type?: unknown; coordinates?: unknown } | undefined;
  if (shape?.type !== "MultiPolygon" || !Array.isArray(shape.coordinates))
    return null;
  return shape.coordinates.length ? (shape.coordinates as Outline) : null;
}

/**
 * Whether a point is in the covered area: inside one of the outline's polygons and not in
 * one of its holes, or inside the box when there's no outline.
 */
export function isCovered(
  coverage: Coverage,
  lng: number,
  lat: number,
): boolean {
  if (!coverage.outline) return isInsideBounds(coverage.bounds, lng, lat);
  return coverage.outline.some((rings) => {
    // Even-odd rule: a ray east from the point crosses all the rings an odd number of
    // times only when the point is inside the outer ring and outside every hole.
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[i];
        const [x2, y2] = ring[j];
        if (
          y1 > lat !== y2 > lat &&
          lng < x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1)
        )
          inside = !inside;
      }
    }
    return inside;
  });
}

// One read of the metadata per tiles file.
const outlines = new Map<string, Promise<Outline | null>>();

async function readOutline(sourceUrl: string): Promise<Outline | null> {
  const url = sourceUrl.replace(/^pmtiles:\/\//, "");
  let outline = outlines.get(url);
  if (!outline) {
    outline = new PMTiles(url).getMetadata().then(outlineFromMetadata);
    outlines.set(url, outline);
  }
  try {
    return await outline;
  } catch (err) {
    outlines.delete(url); // try again next time
    console.error(err);
    return null;
  }
}

/**
 * The area the loaded risk data covers, or null if it isn't known (source missing, not
 * loaded yet, or tiles that don't declare their extent).
 */
export async function riskCoverage(map: MapLibreMap): Promise<Coverage | null> {
  const source = map.getSource(RISK_SOURCE_ID);
  if (!source) return null;
  try {
    if (source.type === "geojson") {
      const bounds = bboxOfGeoJSON(await (source as GeoJSONSource).getData());
      return bounds && { bounds, outline: null };
    }
    if (source.type === "vector") {
      const { bounds: declared, url } = source as VectorTileSource;
      // Only set once the TileJSON (or PMTiles header) has loaded.
      const bounds = boundsFromTileJSON(declared);
      return bounds && { bounds, outline: await readOutline(url) };
    }
  } catch (err) {
    console.error(err);
  }
  return null;
}
