// Fades the map outside New York City (W31; was W38), mostly New Jersey across the Hudson,
// so the city reads as the map's subject. The shape is public/nyc-mask.geojson, made by
// scripts/nyc-mask.py: a box around the region with the five boroughs cut out of it.

import type { Map as MapLibreMap } from "maplibre-gl";

export const NYC_MASK_SOURCE_ID = "nyc-mask";
export const NYC_MASK_LAYER_ID = "nyc-mask";
/** The faded area takes the basemap's land color (earth in basemap.ts), mostly opaque. */
const MASK_COLOR = "#e6e4e0";
const MASK_OPACITY = 0.72;
/** A thin line along the city border. */
const EDGE_COLOR = "#b9b5ad";

/** Absolute URL of the mask file. Absolute because MapLibre fetches it in a worker. */
export function nycMaskUrl(): string {
  return new URL(
    `${import.meta.env.BASE_URL}nyc-mask.geojson`,
    window.location.href,
  ).href;
}

/** Add the mask above the basemap. Call once the style has loaded, before the risk lines. */
export function addNycMask(map: MapLibreMap, url = nycMaskUrl()): void {
  if (map.getSource(NYC_MASK_SOURCE_ID)) return;
  map.addSource(NYC_MASK_SOURCE_ID, { type: "geojson", data: url });
  map.addLayer({
    id: NYC_MASK_LAYER_ID,
    type: "fill",
    source: NYC_MASK_SOURCE_ID,
    paint: { "fill-color": MASK_COLOR, "fill-opacity": MASK_OPACITY },
  });
  map.addLayer({
    id: `${NYC_MASK_LAYER_ID}-edge`,
    type: "line",
    source: NYC_MASK_SOURCE_ID,
    paint: { "line-color": EDGE_COLOR, "line-width": 1 },
  });
}
