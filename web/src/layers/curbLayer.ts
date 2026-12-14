// What's on the curb (W25): small badges for hydrants, bus stops, meters and signposts
// when zoomed in close, and the curbs' rules as an invisible layer the spot panel reads.
// Contract in ../curb.ts.

import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import {
  CURB_LINES_LAYER,
  CURB_POINTS_LAYER,
  type CurbPointKind,
} from "../curb";
import { RISK_MIN_ZOOM } from "../risk";

export const CURB_SOURCE_ID = "curb";
export const CURB_LINES_LAYER_ID = "curb-hidden";
export const CURB_DOTS_LAYER_ID = "curb-dots";
export const CURB_LETTERS_LAYER_ID = "curb-letters";

/** Badges appear from this zoom: further out they'd bury the risk lines. */
export const CURB_POINT_MIN_ZOOM = 16.5;

/** Each kind's badge letter and color. The spot panel shows the same badges as a key. */
export const CURB_BADGES: Record<
  CurbPointKind,
  { letter: string; color: string; name: string }
> = {
  hydrant: { letter: "H", color: "#7b3294", name: "hydrant" },
  bus_stop: { letter: "B", color: "#1f5fbf", name: "bus stop" },
  meter: { letter: "$", color: "#333333", name: "meter" },
  sign: { letter: "S", color: "#6b6b6b", name: "sign" },
};

/** In dev, Vite serves data/tiles; in production set VITE_CURB_TILES_URL to the R2 file. */
export function curbTilesUrl(): string {
  return new URL(
    import.meta.env.VITE_CURB_TILES_URL || "/tiles/curb.pmtiles",
    window.location.href,
  ).href;
}

function byKind(field: "letter" | "color"): ExpressionSpecification {
  const { hydrant, bus_stop, meter, sign } = CURB_BADGES;
  return [
    "match",
    ["get", "kind"],
    "hydrant",
    hydrant[field],
    "bus_stop",
    bus_stop[field],
    "meter",
    meter[field],
    sign[field],
  ];
}

/** Add the curb tiles and their layers. Safe to call before the map's style has loaded. */
export function addCurbLayer(map: MapLibreMap, url = curbTilesUrl()): void {
  const add = () => {
    if (map.getSource(CURB_SOURCE_ID)) return;
    map.addSource(CURB_SOURCE_ID, {
      type: "vector",
      url: `pmtiles://${url}`,
    });
    // Draws nothing: MapLibre only loads a source's tiles for visible layers, and the
    // spot panel reads the curbs from the loaded tiles.
    map.addLayer({
      id: CURB_LINES_LAYER_ID,
      type: "line",
      source: CURB_SOURCE_ID,
      "source-layer": CURB_LINES_LAYER,
      minzoom: RISK_MIN_ZOOM,
      paint: { "line-opacity": 0 },
    });
    map.addLayer({
      id: CURB_DOTS_LAYER_ID,
      type: "circle",
      source: CURB_SOURCE_ID,
      "source-layer": CURB_POINTS_LAYER,
      minzoom: CURB_POINT_MIN_ZOOM,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 16.5, 6, 18, 9],
        "circle-color": byKind("color"),
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
      },
    });
    map.addLayer({
      id: CURB_LETTERS_LAYER_ID,
      type: "symbol",
      source: CURB_SOURCE_ID,
      "source-layer": CURB_POINTS_LAYER,
      minzoom: CURB_POINT_MIN_ZOOM,
      layout: {
        "text-field": byKind("letter"),
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 16.5, 9, 18, 12],
        // Always with its circle, never hidden by (or hiding) street names.
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "text-color": "#ffffff" },
    });
  };
  if (map.isStyleLoaded()) add();
  else map.once("load", add);
}
