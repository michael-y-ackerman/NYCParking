import { layers, namedFlavor } from "@protomaps/basemaps";
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { addRiskLayer } from "./layers/riskLayer";
import { hourOfWeek } from "./risk";
import "./style.css";
import { SpotPanel } from "./ui/panel";
import { SearchControl } from "./ui/search";

// Upper West Side, our pilot area.
const UWS_CENTER: [number, number] = [-73.9754, 40.787];

// The five boroughs' outer edges; users can't pan or zoom out past these.
// Parts of New Jersey still show across the Hudson. Hiding them needs a mask (post-MVP).
const NYC_BOUNDS: [[number, number], [number, number]] = [
  [-74.2591, 40.4774],
  [-73.7004, 40.9176],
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

const map = new MapLibreMap({
  container: "map",
  center: UWS_CENTER,
  zoom: 14.5,
  minZoom: 11,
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

// Risk colors for the current NYC hour. The time controls (W2) will call setRiskHour.
map.on("load", () => addRiskLayer(map, hourOfWeek(new Date())));

// Tap a block-face to see the ticket risk for a stay there.
// Until the time controls (W2) exist: a stay of DEFAULT_STAY_HOURS starting now.
// W2 hooks in by calling spotPanel.update(start, durationHours), start = hour-of-week or "now".
const DEFAULT_STAY_HOURS = 1;
const spotPanel = new SpotPanel(map, {
  start: "now",
  durationHours: DEFAULT_STAY_HOURS,
});

// Address search and "use my location" (top-left). Picking a place opens the spot panel
// for the nearest block-face.
map.addControl(
  new SearchControl({
    bounds: NYC_BOUNDS,
    onPick: (place) => void spotPanel.openNearest(place.lng, place.lat),
  }),
  "top-left",
);
