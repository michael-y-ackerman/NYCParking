import { layers, namedFlavor } from "@protomaps/basemaps";
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import "./style.css";

// Upper West Side, our pilot area.
const UWS_CENTER: [number, number] = [-73.9754, 40.787];

// The five boroughs plus a little margin; users can't pan away from NYC.
const NYC_BOUNDS: [[number, number], [number, number]] = [
  [-74.35, 40.42],
  [-73.6, 40.97],
];

// In dev, Vite serves this from data/tiles. In production, set VITE_BASEMAP_URL to the R2 file.
const basemapUrl = new URL(
  import.meta.env.VITE_BASEMAP_URL ?? "/tiles/nyc-basemap.pmtiles",
  window.location.href,
).href;

// Free font and icon files published by Protomaps. Self-host these before launch.
const ASSETS = "https://protomaps.github.io/basemaps-assets";

// MapLibre looks for its worker next to its own file, which breaks once Vite bundles it.
// Point it at the worker file explicitly (works in dev and in production builds).
setWorkerUrl(maplibreWorkerUrl);

const protocol = new Protocol();
addProtocol("pmtiles", protocol.tile);

new MapLibreMap({
  container: "map",
  center: UWS_CENTER,
  zoom: 14.5,
  minZoom: 10,
  maxBounds: NYC_BOUNDS,
  style: {
    version: 8,
    glyphs: `${ASSETS}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${ASSETS}/sprites/v4/light`,
    sources: {
      protomaps: {
        type: "vector",
        url: `pmtiles://${basemapUrl}`,
        attribution:
          '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
      },
    },
    layers: layers("protomaps", namedFlavor("light"), { lang: "en" }),
  },
});
