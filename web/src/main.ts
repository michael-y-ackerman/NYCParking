import { layers, namedFlavor } from "@protomaps/basemaps";
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { addRiskLayer, setRiskHour } from "./layers/riskLayer";
import "./style.css";
import { addAbout } from "./ui/about";
import { SearchControl } from "./ui/search";
import { TimeControl } from "./ui/time";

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

// "Now" or a later day and hour, plus how long you're staying (bottom-left).
// TODO(follow-up): task W3. The spot panel reads time.getSelection() and time.onChange().
const time = new TimeControl();
map.addControl(time, "bottom-left");

// Risk colors for the chosen start hour (NYC time); recolor when the choice changes.
map.on("load", () => {
  addRiskLayer(map, time.getSelection().startHour);
  time.onChange((selection) => setRiskHour(map, selection.startHour));
});

// Address search and "use my location" (top-left).
// TODO(follow-up): task W3. Pass onPick to open the spot panel for the nearest block-face.
map.addControl(new SearchControl({ bounds: NYC_BOUNDS }), "top-left");

// About button (top-right) and a one-line disclaimer until the user closes it.
addAbout(map);
