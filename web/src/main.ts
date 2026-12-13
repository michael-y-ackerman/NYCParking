import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { basemapLayers } from "./layers/basemap";
import { addRiskLayer, chooseRiskData, setRiskStay } from "./layers/riskLayer";
import "./style.css";
import { addAbout } from "./ui/about";
import { NearbyFinder } from "./ui/nearby";
import { SpotPanel } from "./ui/panel";
import { SearchControl } from "./ui/search";
import { TimeControl, type TimeSelection } from "./ui/time";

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
  import.meta.env.VITE_BASEMAP_URL || "/tiles/nyc-basemap.pmtiles",
  window.location.href,
).href;

// Risk map tiles: from data/tiles in dev, R2 in production (set VITE_RISK_TILES_URL;
// `||` so an empty value counts as unset).
// Add ?risk=sample to the page URL to show the fake sample instead (UI work, tests).
const riskData = chooseRiskData(
  window.location.search,
  new URL(
    import.meta.env.VITE_RISK_TILES_URL || "/tiles/risk.pmtiles",
    window.location.href,
  ).href,
);

// The basemap's fonts and icons, served from our own site (public/basemap; see
// scripts/basemap-assets.mjs). Joined as text: `new URL` would escape the {placeholders}.
const ASSETS = `${window.location.origin}${import.meta.env.BASE_URL}basemap`;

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
    layers: basemapLayers("protomaps"),
  },
});

// "Now" or a later day and hour, plus how long you're staying. Added to the map below,
// under the search box.
const time = new TimeControl();

// Risk colors for the whole chosen stay (start hour in NYC time + length); recolor when the
// choice changes.
map.on("load", () => {
  const { startHour, stayHours } = time.getSelection();
  addRiskLayer(map, startHour, riskData, stayHours);
  time.onChange((sel) => setRiskStay(map, sel.startHour, sel.stayHours));
});

// Tap a block-face to see the ticket risk for the chosen stay there.
const startOf = (sel: TimeSelection) =>
  sel.mode === "now" ? "now" : sel.startHour;
const initial = time.getSelection();
// Ticket history and fines per curb (W28): a second tiles file next to the risk tiles,
// from data/tiles in dev, R2 in production (set VITE_BLOCKSTATS_URL).
const blockStatsUrl = new URL(
  import.meta.env.VITE_BLOCKSTATS_URL || "/tiles/blockstats.pmtiles",
  window.location.href,
).href;
const spotPanel = new SpotPanel(
  map,
  { start: startOf(initial), durationHours: initial.stayHours },
  blockStatsUrl,
);
time.onChange((sel) => spotPanel.update(startOf(sel), sel.stayHours));

// "Find a safer spot nearby" (W27), inside the spot panel: ranks the curbs within a short
// walk of the picked spot for the same stay. Re-ranks after the panel takes a new stay.
const nearby = new NearbyFinder(map, spotPanel);
time.onChange(() => nearby.update());

// Address search and "use my location" (top-left). Picking a place opens the spot panel
// for the nearest block-face, preferring the curb on the searched address's own street.
map.addControl(
  new SearchControl({
    bounds: NYC_BOUNDS,
    onPick: (place) =>
      void spotPanel.openNearest(place.lng, place.lat, place.street),
  }),
  "top-left",
);

// The time bar sits right under the search box (W14). At the top, the spot panel never
// covers it: on phones the panel is a bottom sheet, on wider screens a card on the right.
map.addControl(time, "top-left");

// About button (top-right) and a one-line disclaimer until the user closes it.
addAbout(map);
