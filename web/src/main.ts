import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Protocol } from "pmtiles";
import { basemapLayers } from "./layers/basemap";
import { addNycMask } from "./layers/nycMask";
import { addRiskLayer, chooseRiskData, setRiskStay } from "./layers/riskLayer";
import { addZoomHint } from "./layers/zoomHint";
import "./style.css";
import { addAbout } from "./ui/about";
import { LegendControl } from "./ui/legend";
import { NearbyFinder } from "./ui/nearby";
import { MyCar } from "./ui/mycar";
import { SpotPanel } from "./ui/panel";
import { SearchControl } from "./ui/search";
import { TimeControl, type TimeSelection } from "./ui/time";
import { DEFAULT_STAY_HOURS } from "./ui/time/selection";
import { readView, writeView } from "./url";

// Upper West Side, our pilot area.
const UWS_CENTER: [number, number] = [-73.9754, 40.787];

// A link or bookmark may name a spot, time and stay (W29; see url.ts).
const linked = readView(window.location.search);

/** How far in a linked spot opens, close enough to tell the two curbs apart. */
const SPOT_ZOOM = 17;

// The five boroughs' outer edges; users can't pan or zoom out past these. New Jersey and
// the rest still show inside this box, faded by the NYC mask (layers/nycMask.ts).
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
  center: linked.spot ? [linked.spot.lng, linked.spot.lat] : UWS_CENTER,
  zoom: linked.spot ? SPOT_ZOOM : 14.5,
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
if (linked.start !== "now" || linked.stay !== undefined) {
  time.setSelection({ start: linked.start, stayHours: linked.stay });
}

// Risk colors for the whole chosen stay (start hour in NYC time + length); recolor when the
// choice changes.
map.on("load", () => {
  // Fade everything outside the city, above the basemap and under the risk lines.
  addNycMask(map);
  const { startHour, stayHours } = time.getSelection();
  addRiskLayer(map, startHour, riskData, stayHours);
  time.onChange((sel) => setRiskStay(map, sel.startHour, sel.stayHours));
  // Reopen a linked spot once its curbs are drawn.
  if (linked.spot) {
    void spotPanel.openNearest(
      linked.spot.lng,
      linked.spot.lat,
      linked.spot.street,
    );
  }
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

// Keep the page address in step with the spot, time and stay, so it can be shared or
// bookmarked. replaceState: no new history entry per tap.
function syncUrl(): void {
  const spot = spotPanel.getSpot();
  const sel = time.getSelection();
  const search = writeView(window.location.search, {
    spot: spot
      ? {
          lat: spot.lat,
          lng: spot.lng,
          street: String(spot.props.street ?? "") || undefined,
        }
      : undefined,
    start: sel.mode === "now" ? "now" : sel.startHour,
    stay: sel.stayHours === DEFAULT_STAY_HOURS ? undefined : sel.stayHours,
  });
  if (search !== window.location.search) {
    const { pathname, hash } = window.location;
    history.replaceState(history.state, "", `${pathname}${search}${hash}`);
  }
}
spotPanel.onChange(syncUrl);
time.onChange(syncUrl);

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

// Map key for the line colors (W6). Added first among the bottom-left cards, so it stays
// at the bottom and the notice and car card stack above it.
const legend = new LegendControl();
legend.setStay(initial.stayHours);
time.onChange((sel) => legend.setStay(sel.stayHours));
map.addControl(legend, "bottom-left");

// Curbs are drawn from zoom 14 (C3); zoomed out further, a button offers to zoom in.
addZoomHint(map);

// About button (top-right) and a one-line disclaimer until the user closes it.
addAbout(map);

// "I parked here" in the spot panel, and a card for the parked car (W29). Added after the
// notice so it stacks above it (bottom corners stack upward).
map.addControl(
  new MyCar(map, spotPanel, {
    shareUrl: () => {
      syncUrl();
      return window.location.href;
    },
  }),
  "bottom-left",
);

// Installable app with an offline app shell (W29). Production only: in dev a service worker
// would serve stale files.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .then(() => navigator.serviceWorker.ready)
      .then((reg) =>
        // Files index.html doesn't name, for the offline copy (see public/sw.js).
        reg.active?.postMessage({ type: "cache", urls: [maplibreWorkerUrl] }),
      )
      .catch(() => {
        // No offline mode, but the site works as usual.
      });
  });
}
