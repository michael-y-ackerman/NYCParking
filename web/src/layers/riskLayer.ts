// Risk layer: block-faces drawn as lines, colored by ticket risk for one hour of the week.
// Built against the contract in ../risk.ts. Reads the fake sample for now; switching to the
// production PMTiles later means changing the source and adding `source-layer`.

import type {
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LineLayerSpecification,
  Map as MapLibreMap,
} from "maplibre-gl";
import { hourKey, RISK_SAMPLE_URL } from "../risk";

export const RISK_SOURCE_ID = "risk";
export const RISK_LAYER_ID = "risk-blockfaces";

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

/** The line layer's spec. `beforeId` places it under that layer (the labels). */
export function riskLayerSpec(hour: number): LineLayerSpecification {
  return {
    id: RISK_LAYER_ID,
    type: "line",
    source: RISK_SOURCE_ID,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": riskColorExpression(hour),
      "line-opacity": CONFIDENCE_OPACITY,
      // Thin when zoomed out, curb-hugging thick when zoomed in.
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
  dataUrl: string = RISK_SAMPLE_URL,
): void {
  const source: GeoJSONSourceSpecification = { type: "geojson", data: dataUrl };
  map.addSource(RISK_SOURCE_ID, source);
  map.addLayer(riskLayerSpec(hour), firstLabelLayerId(map));
}

/** Recolor the risk layer for another hour of the week (for the time controls). */
export function setRiskHour(map: MapLibreMap, hour: number): void {
  map.setPaintProperty(RISK_LAYER_ID, "line-color", riskColorExpression(hour));
}
