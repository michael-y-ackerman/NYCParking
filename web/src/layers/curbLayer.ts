// What's on the curb (W25): small icons for hydrants, bus stops, meters and signposts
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
export const CURB_ICONS_LAYER_ID = "curb-icons";

/** Icons appear from this zoom: further out they'd bury the risk lines. */
export const CURB_POINT_MIN_ZOOM = 16.5;

/** Each kind's color, name and glyph. The spot panel shows the same icons as a key. */
export const CURB_BADGES: Record<
  CurbPointKind,
  { color: string; name: string; glyph: (color: string) => string }
> = {
  hydrant: {
    color: "#7b3294",
    name: "hydrant",
    // Cap, body with side nozzles, and a base.
    glyph: () =>
      '<rect x="9.5" y="5" width="5" height="2" rx="1" fill="#fff"/>' +
      '<path d="M8.5 9.5h7V16a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 8.5 16z" fill="#fff"/>' +
      '<rect x="6" y="11" width="3" height="2" rx="0.8" fill="#fff"/>' +
      '<rect x="15" y="11" width="3" height="2" rx="0.8" fill="#fff"/>' +
      '<rect x="8" y="17.5" width="8" height="1.5" rx="0.6" fill="#fff"/>',
  },
  bus_stop: {
    color: "#1f5fbf",
    name: "bus stop",
    // A bus front: body, windscreen in the badge color, two wheels.
    glyph: (color) =>
      '<rect x="7" y="5.5" width="10" height="11" rx="2" fill="#fff"/>' +
      `<rect x="8.5" y="7" width="7" height="3.5" rx="0.5" fill="${color}"/>` +
      '<circle cx="9.5" cy="17.5" r="1.2" fill="#fff"/>' +
      '<circle cx="14.5" cy="17.5" r="1.2" fill="#fff"/>',
  },
  meter: {
    color: "#333333",
    name: "meter",
    // A parking meter: rounded head with a window, and a pole on a base.
    glyph: (color) =>
      '<rect x="9" y="5" width="6" height="5" rx="2.5" fill="#fff"/>' +
      `<rect x="10.5" y="6.5" width="3" height="1.6" rx="0.5" fill="${color}"/>` +
      '<rect x="11.2" y="10" width="1.6" height="8" fill="#fff"/>' +
      '<rect x="9" y="18" width="6" height="1.5" rx="0.7" fill="#fff"/>',
  },
  sign: {
    color: "#6b6b6b",
    name: "sign",
    // A posted sign on a pole: board with two stripes.
    glyph: (color) =>
      '<rect x="7" y="4.5" width="10" height="7.5" rx="1" fill="#fff"/>' +
      `<rect x="9" y="6.5" width="6" height="1.2" fill="${color}"/>` +
      `<rect x="9" y="9" width="4" height="1.2" fill="${color}"/>` +
      '<rect x="11.2" y="12" width="1.6" height="7" fill="#fff"/>',
  },
};

/** One kind's icon as an SVG: a colored circle with a white ring and its glyph. */
export function badgeSvg(kind: CurbPointKind, size?: number): string {
  const { color, glyph } = CURB_BADGES[kind];
  const sizeAttrs = size ? ` width="${size}" height="${size}"` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"${sizeAttrs}>` +
    `<circle cx="12" cy="12" r="11.25" fill="${color}" stroke="#fff" stroke-width="1.5"/>` +
    glyph(color) +
    "</svg>"
  );
}

/** In dev, Vite serves data/tiles; in production set VITE_CURB_TILES_URL to the R2 file. */
export function curbTilesUrl(): string {
  return new URL(
    import.meta.env.VITE_CURB_TILES_URL || "/tiles/curb.pmtiles",
    window.location.href,
  ).href;
}

/** The icon name for each point's kind, e.g. "curb-hydrant". */
const ICON_NAME: ExpressionSpecification = ["concat", "curb-", ["get", "kind"]];

/** Draws one kind's icon at 2x, for the map to use as a symbol image. */
function rasterize(kind: CurbPointKind): Promise<ImageData> {
  const px = 48;
  return new Promise((resolve, reject) => {
    const img = new Image(px, px);
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = px;
      canvas.height = px;
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("no 2d canvas"));
      ctx.drawImage(img, 0, 0, px, px);
      resolve(ctx.getImageData(0, 0, px, px));
    };
    img.onerror = () => reject(new Error(`icon ${kind} failed to load`));
    img.src =
      "data:image/svg+xml;charset=utf-8," +
      encodeURIComponent(badgeSvg(kind, px));
  });
}

/** Register one image per kind with the map. A missing image just doesn't draw. */
async function addCurbIcons(map: MapLibreMap): Promise<void> {
  const kinds = Object.keys(CURB_BADGES) as CurbPointKind[];
  await Promise.all(
    kinds.map(async (kind) => {
      const id = `curb-${kind}`;
      if (map.hasImage(id)) return;
      map.addImage(id, await rasterize(kind), { pixelRatio: 2 });
    }),
  );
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
      id: CURB_ICONS_LAYER_ID,
      type: "symbol",
      source: CURB_SOURCE_ID,
      "source-layer": CURB_POINTS_LAYER,
      minzoom: CURB_POINT_MIN_ZOOM,
      layout: {
        "icon-image": ICON_NAME,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 16.5, 0.5, 18, 0.75],
        // Always drawn, never hidden by (or hiding) street names.
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });
    addCurbIcons(map).catch((err: unknown) => {
      console.warn("Curb icons did not load", err);
    });
  };
  if (map.isStyleLoaded()) add();
  else map.once("load", add);
}
