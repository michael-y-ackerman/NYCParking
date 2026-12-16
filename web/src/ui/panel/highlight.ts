// Outline the selected block on the map, under the risk lines: the side the panel shows in
// full, the side across the street faintly (W45).
// Reuses the risk layer's source and, for the PMTiles, its source layer.

import type { LineLayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import { RISK_LAYER_ID, RISK_LINE_OFFSET } from "../../layers/riskLayer";
import { ACCENT } from "../tokens";

export const HIGHLIGHT_LAYER_ID = "spot-highlight";

const OTHER_SIDE_OPACITY = 0.35;

function filterFor(ids: string[]): LineLayerSpecification["filter"] {
  return ["in", ["get", "id"], ["literal", ids]];
}

/**
 * Outline the block-face with this id, and faintly the one across the street (`otherId`).
 * A null id clears the outline.
 */
export function setHighlight(
  map: MapLibreMap,
  id: string | null,
  otherId: string | null = null,
): void {
  if (!map.getLayer(HIGHLIGHT_LAYER_ID)) {
    const risk = map.getLayer(RISK_LAYER_ID);
    if (!risk || id === null) return;
    const spec: LineLayerSpecification = {
      id: HIGHLIGHT_LAYER_ID,
      type: "line",
      source: risk.source,
      filter: filterFor([]),
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ACCENT,
        "line-offset": RISK_LINE_OFFSET,
        "line-width": [
          "interpolate",
          ["exponential", 1.6],
          ["zoom"],
          12,
          5,
          15,
          9,
          18,
          20,
        ],
      },
    };
    if (risk.sourceLayer) spec["source-layer"] = risk.sourceLayer;
    map.addLayer(spec, RISK_LAYER_ID);
  }
  const ids = [id, otherId].filter((i) => i !== null);
  map.setFilter(HIGHLIGHT_LAYER_ID, filterFor(id === null ? [] : ids));
  map.setPaintProperty(HIGHLIGHT_LAYER_ID, "line-opacity", [
    "case",
    ["==", ["get", "id"], id ?? ""],
    1,
    OTHER_SIDE_OPACITY,
  ]);
}
