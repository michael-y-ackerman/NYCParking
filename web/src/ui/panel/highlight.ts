// Outline the selected block-face on the map, under the risk line itself.
// Reuses the risk layer's source and, for the PMTiles, its source layer.

import type { LineLayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import { RISK_LAYER_ID } from "../../layers/riskLayer";
import { ACCENT } from "../tokens";

export const HIGHLIGHT_LAYER_ID = "spot-highlight";

const NO_MATCH = "";

function filterFor(id: string): LineLayerSpecification["filter"] {
  return ["==", ["get", "id"], id];
}

/** Outline the block-face with this id, or clear the outline with null. */
export function setHighlight(map: MapLibreMap, id: string | null): void {
  if (!map.getLayer(HIGHLIGHT_LAYER_ID)) {
    const risk = map.getLayer(RISK_LAYER_ID);
    if (!risk || id === null) return;
    const spec: LineLayerSpecification = {
      id: HIGHLIGHT_LAYER_ID,
      type: "line",
      source: risk.source,
      filter: filterFor(NO_MATCH),
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ACCENT,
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
  map.setFilter(HIGHLIGHT_LAYER_ID, filterFor(id ?? NO_MATCH));
}
