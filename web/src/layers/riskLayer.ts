// Risk layer: block-faces drawn as lines, colored by the chance of a ticket over the chosen
// stay (start hour + length, see stayRisk() in ../risk.ts).
// Built against the contract in ../risk.ts. Reads the real risk map tiles (PMTiles, built
// by the pipeline) by default, or the fake GeoJSON sample when the page URL has
// `?risk=sample` (for UI work and tests that need fixed, known data).

import type {
  ExpressionSpecification,
  LineLayerSpecification,
  Map as MapLibreMap,
  SourceSpecification,
} from "maplibre-gl";
import {
  HOURS_PER_WEEK,
  RISK_LEVEL_CHARS,
  RISK_LEVEL_MAX,
  RISK_MIN_ZOOM,
  RISK_SAMPLE_URL,
  RISK_SOURCE_LAYER,
  wrapHour,
} from "../risk";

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

export const RISK_CASING_LAYER_ID = "risk-casing";

/** Line width by zoom: thin when zoomed out, curb-hugging thick when zoomed in. */
const WIDTHS: readonly [zoom: number, width: number][] = [
  [12, 1],
  [14.5, 2.6],
  [16, 5],
  [18, 10],
];

/** Extra width of the light outline under each line (both edges together). */
const CASING: readonly number[] = [0, 1.6, 2.5, 3];

/**
 * Sideways shift toward the curb (positive = right of travel, where the curb is). The two
 * curbs of a street are only a few pixels apart at mid zooms; this keeps them apart. Zoomed
 * in, the geometry is wide enough on its own.
 */
export const RISK_LINE_OFFSET: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  12,
  0.5,
  14.5,
  1.2,
  16,
  0.5,
  17,
  0,
];

/**
 * Line width by zoom. Less confident lines (conf 0 = low, 1 = medium) are thinner, so they
 * read as less sure. `extra` adds a width per zoom stop (used for the outline).
 */
function lineWidth(extra: readonly number[] = []): ExpressionSpecification {
  return [
    "interpolate",
    ["exponential", 1.6],
    ["zoom"],
    ...WIDTHS.flatMap(([zoom, width], i) => {
      const add = extra[i] ?? 0;
      return [
        zoom,
        [
          "match",
          ["get", "conf"],
          0,
          width * 0.5 + add,
          1,
          width * 0.8 + add,
          width + add,
        ],
      ];
    }),
  ] as ExpressionSpecification;
}

/** A light outline under the risk lines, so they read on the gray basemap. */
export function riskCasingSpec(sourceLayer?: string): LineLayerSpecification {
  return {
    id: RISK_CASING_LAYER_ID,
    type: "line",
    source: RISK_SOURCE_ID,
    ...(sourceLayer ? { "source-layer": sourceLayer } : {}),
    minzoom: RISK_MIN_ZOOM,
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": "#ffffff",
      "line-width": lineWidth(CASING),
      "line-offset": RISK_LINE_OFFSET,
    },
  };
}

/**
 * One hour's risk, decoded from the feature's packed `h` string (see hourlyRisk() in
 * ../risk.ts): the hour's character → its level (0–90) → (level / 90)². A missing string
 * or character counts as 0 rather than breaking the layer.
 */
export function hourRisk(hour: number): ExpressionSpecification {
  const n = wrapHour(hour);
  const char: ExpressionSpecification = [
    "slice",
    ["to-string", ["coalesce", ["get", "h"], ""]],
    n,
    n + 1,
  ];
  const level: ExpressionSpecification = [
    "max",
    ["index-of", char, RISK_LEVEL_CHARS],
    0,
  ];
  return ["^", ["/", level, RISK_LEVEL_MAX], 2];
}

/**
 * MapLibre expression for the chance (0–1) of at least one agent visit during a stay: the same
 * math as stayRisk() in ../risk.ts, 1 − Π(1 − h_n), with a partial last hour weighted by the
 * fraction stayed ((1 − h)^fraction). Hours past h167 wrap to h0. A 1-hour stay is just that
 * hour's value, exactly as before stays were taken into account.
 *
 * @param startHour hour-of-week index where the stay begins
 * @param stayHours length of the stay (may be fractional; capped at one week)
 */
export function stayRiskExpression(
  startHour: number,
  stayHours: number,
): ExpressionSpecification | number {
  const hours = Math.min(Math.max(stayHours, 0), HOURS_PER_WEEK);
  if (hours === 1) return hourRisk(startHour);
  const safeFactors: ExpressionSpecification[] = [];
  for (let n = 0; n < hours; n++) {
    const fraction = Math.min(hours - n, 1);
    const safe: ExpressionSpecification = ["-", 1, hourRisk(startHour + n)];
    safeFactors.push(fraction === 1 ? safe : ["^", safe, fraction]);
  }
  if (safeFactors.length === 0) return 0;
  const safeAll: ExpressionSpecification =
    safeFactors.length === 1
      ? safeFactors[0]
      : (["*", ...safeFactors] as ExpressionSpecification);
  return ["-", 1, safeAll];
}

/**
 * MapLibre expression that colors each block-face by its ticket risk over a stay starting at
 * `startHour` (hour-of-week) and lasting `stayHours` (default 1 hour).
 */
export function riskColorExpression(
  startHour: number,
  stayHours = 1,
): ExpressionSpecification {
  return [
    "interpolate",
    ["linear"],
    stayRiskExpression(startHour, stayHours),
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
  stayHours = 1,
): LineLayerSpecification {
  return {
    id: RISK_LAYER_ID,
    type: "line",
    source: RISK_SOURCE_ID,
    ...(sourceLayer ? { "source-layer": sourceLayer } : {}),
    // No curbs when zoomed out: the tiles have none there (schema.RISK_TILE_ZOOM), and
    // the sample GeoJSON behaves the same way.
    minzoom: RISK_MIN_ZOOM,
    // Butt caps: round ones reach past the line's end and close blocks into boxes.
    layout: { "line-cap": "butt", "line-join": "round" },
    paint: {
      "line-color": riskColorExpression(hour, stayHours),
      "line-width": lineWidth(),
      "line-offset": RISK_LINE_OFFSET,
    },
  };
}

/** First label (symbol) layer in the style, so risk lines go under street names. */
function firstLabelLayerId(map: MapLibreMap): string | undefined {
  return map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
}

/**
 * Add the risk source and layer to a map, colored for a stay starting at `hour`
 * (0 = Monday 00:00 NYC time) and lasting `stayHours`. Call after the map's "load" event.
 */
export function addRiskLayer(
  map: MapLibreMap,
  hour: number,
  data: RiskData,
  stayHours = 1,
): void {
  map.addSource(RISK_SOURCE_ID, riskSourceSpec(data));
  const sourceLayer = data.kind === "tiles" ? RISK_SOURCE_LAYER : undefined;
  const labels = firstLabelLayerId(map);
  map.addLayer(riskCasingSpec(sourceLayer), labels);
  map.addLayer(riskLayerSpec(hour, sourceLayer, stayHours), labels);
}

/** Recolor the risk layer for another stay (for the time controls). */
export function setRiskStay(
  map: MapLibreMap,
  startHour: number,
  stayHours: number,
): void {
  map.setPaintProperty(
    RISK_LAYER_ID,
    "line-color",
    riskColorExpression(startHour, stayHours),
  );
}

/** Recolor the risk layer for a 1-hour stay starting at `hour`. */
export function setRiskHour(map: MapLibreMap, hour: number): void {
  setRiskStay(map, hour, 1);
}
