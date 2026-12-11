// Risk layer: block-faces drawn as lines, colored by ticket risk for one hour of the week.
// Built against the contract in ../risk.ts. Reads the real risk map tiles (PMTiles, built
// by the pipeline) by default, or the fake GeoJSON sample when the page URL has
// `?risk=sample` (for UI work and tests that need fixed, known data).

import type {
  ExpressionSpecification,
  LineLayerSpecification,
  Map as MapLibreMap,
  SourceSpecification,
} from "maplibre-gl";
import { hourKey, RISK_SAMPLE_URL, RISK_SOURCE_LAYER } from "../risk";

export const RISK_SOURCE_ID = "risk";
export const RISK_LAYER_ID = "risk-blockfaces";

/** Where the risk data comes from: the real map tiles, or the fake sample. */
export type RiskData =
  | { kind: "tiles"; /** Absolute URL of the .pmtiles file. */ url: string }
  | { kind: "sample"; url: string };

/** Credit shown in the map's corner for the risk lines. */
const RISK_ATTRIBUTION =
  '<a href="https://opendata.cityofnewyork.us/">NYC Open Data</a>';

/**
 * Pick the risk data for a page: the fake sample if its query string has `risk=sample`,
 * otherwise the real tiles at `tilesUrl`.
 */
export function chooseRiskData(search: string, tilesUrl: string): RiskData {
  return new URLSearchParams(search).get("risk") === "sample"
    ? { kind: "sample", url: RISK_SAMPLE_URL }
    : { kind: "tiles", url: tilesUrl };
}

/** The MapLibre source for the risk data. */
export function riskSourceSpec(data: RiskData): SourceSpecification {
  if (data.kind === "sample") return { type: "geojson", data: data.url };
  return {
    type: "vector",
    url: `pmtiles://${data.url}`,
    // Lets MapLibre track each block-face by its id, even when it's cut across tiles.
    promoteId: "id",
    attribution: RISK_ATTRIBUTION,
  };
}

/**
 * Hourly risk (0–1) → color. Green = low, red = high. Each step is also darker than the one
 * before, so the order still reads for color-blind users. Exported for a future legend.
 */
export const RISK_COLOR_STOPS: readonly [number, string][] = [
  [0, "#1a9850"],
  [0.1, "#a6d96a"],
  [0.25, "#fdae61"],
  [0.45, "#e0442b"],
  [0.7, "#8b0a26"],
];

/** Less confident estimates are drawn fainter (conf 0 = low, 1 = medium, 2 = high). */
const CONFIDENCE_OPACITY: ExpressionSpecification = [
  "match",
  ["get", "conf"],
  0,
  0.45,
  1,
  0.75,
  1,
];

/** MapLibre expression that colors each block-face by its risk at `hour` (hour-of-week). */
export function riskColorExpression(hour: number): ExpressionSpecification {
  return [
    "interpolate",
    ["linear"],
    // Missing values are treated as 0 risk rather than breaking the layer.
    ["coalesce", ["get", hourKey(hour)], 0],
    ...RISK_COLOR_STOPS.flat(),
  ] as ExpressionSpecification;
}

/**
 * The line layer's spec. Vector tiles keep block-faces in a named layer inside the tiles
 * (`sourceLayer`); GeoJSON has none.
 */
export function riskLayerSpec(
  hour: number,
  sourceLayer?: string,
): LineLayerSpecification {
  return {
    id: RISK_LAYER_ID,
    type: "line",
    source: RISK_SOURCE_ID,
    ...(sourceLayer ? { "source-layer": sourceLayer } : {}),
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": riskColorExpression(hour),
      "line-opacity": CONFIDENCE_OPACITY,
      // Thin when zoomed out, curb-hugging thick when zoomed in.
      // TODO(follow-up): at the default zoom (14.5) the two curbs of a street are ~2 px
      // apart but the lines are ~4 px wide, so only one side's color shows (W11, notes/W7.md).
      "line-width": [
        "interpolate",
        ["exponential", 1.6],
        ["zoom"],
        12,
        1,
        15,
        3.5,
        18,
        10,
      ],
    },
  };
}

/** First label (symbol) layer in the style, so risk lines go under street names. */
function firstLabelLayerId(map: MapLibreMap): string | undefined {
  return map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
}

/**
 * Add the risk source and layer to a map, colored for `hour` (0 = Monday 00:00 NYC time).
 * Call after the map's "load" event.
 */
export function addRiskLayer(
  map: MapLibreMap,
  hour: number,
  data: RiskData,
): void {
  map.addSource(RISK_SOURCE_ID, riskSourceSpec(data));
  const sourceLayer = data.kind === "tiles" ? RISK_SOURCE_LAYER : undefined;
  map.addLayer(riskLayerSpec(hour, sourceLayer), firstLabelLayerId(map));
}

/** Recolor the risk layer for another hour of the week (for the time controls). */
export function setRiskHour(map: MapLibreMap, hour: number): void {
  map.setPaintProperty(RISK_LAYER_ID, "line-color", riskColorExpression(hour));
}
