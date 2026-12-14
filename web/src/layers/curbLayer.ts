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
export const CURB_SIGN_ICONS_LAYER_ID = "curb-icons-signs";

/** Icons appear from this zoom: further out they'd bury the risk lines. */
export const CURB_POINT_MIN_ZOOM = 16.5;
/**
 * Signposts, the most numerous, wait until here (W31): at 16.5-17.5 they crowded the
 * hydrants and bus stops, which matter more.
 */
export const CURB_SIGN_MIN_ZOOM = 17.5;

const W = 'fill="#fff"';
const rect = (
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill = W,
) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ${fill}/>`;
const dot = (cx: number, cy: number, r: number, fill = W) =>
  `<circle cx="${cx}" cy="${cy}" r="${r}" ${fill}/>`;

/**
 * Each kind's color, name and glyph (W31 redraw: simple filled shapes on a 24px grid, so
 * they stay readable at 12-18px on the map). The spot panel shows the same icons as a key.
 */
export const CURB_BADGES: Record<
  CurbPointKind,
  { color: string; name: string; glyph: (color: string) => string }
> = {
  hydrant: {
    color: "#7b3294",
    name: "hydrant",
    // Cap, domed top, body with side nozzles and a front cap, base.
    glyph: (color) =>
      rect(11, 4, 2, 2, 0.5) +
      dot(12, 9.5, 3.5) +
      rect(8.5, 9.5, 7, 8, 1) +
      rect(6, 11.5, 3, 2.5, 0.6) +
      rect(15, 11.5, 3, 2.5, 0.6) +
      dot(12, 13, 1.2, `fill="${color}"`) +
      rect(7.5, 17.5, 9, 2, 0.6),
  },
  bus_stop: {
    color: "#1f5fbf",
    name: "bus stop",
    // A bus from the front: body, windscreen, headlights, wheels.
    glyph: (color) =>
      rect(6.5, 4.5, 11, 13, 2.5) +
      rect(8, 6.5, 8, 5, 1, `fill="${color}"`) +
      dot(9, 14.5, 1, `fill="${color}"`) +
      dot(15, 14.5, 1, `fill="${color}"`) +
      rect(7.5, 17, 2.5, 2.5, 0.8) +
      rect(14, 17, 2.5, 2.5, 0.8),
  },
  meter: {
    color: "#3d4654",
    name: "meter",
    // A parking meter: rounded head with a display and coin slot, a pole on a base.
    glyph: (color) =>
      rect(8, 4, 8, 8.5, 4) +
      rect(9.8, 6, 4.4, 2.6, 0.6, `fill="${color}"`) +
      rect(11.4, 9.6, 1.2, 1.6, 0.3, `fill="${color}"`) +
      rect(11.1, 12.5, 1.8, 5.5, 0) +
      rect(8.5, 18, 7, 1.8, 0.6),
  },
  sign: {
    color: "#6b7280",
    name: "sign",
    // A posted sign on a pole: a board with three lines of rules.
    glyph: (color) =>
      rect(6.5, 4, 11, 9, 1.2) +
      rect(8.5, 5.9, 7, 1.4, 0.3, `fill="${color}"`) +
      rect(8.5, 8.3, 5, 1.4, 0.3, `fill="${color}"`) +
      rect(8.5, 10.7, 6, 1.4, 0.3, `fill="${color}"`) +
      rect(11.1, 13, 1.8, 6.5, 0),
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
    // Hydrants, bus stops and meters from 16.5; signposts from 17.5 (their own layer,
    // since a layer's filter can't depend on the zoom).
    const isSign: ExpressionSpecification = ["==", ["get", "kind"], "sign"];
    const iconLayers: {
      id: string;
      minzoom: number;
      filter: ExpressionSpecification;
    }[] = [
      {
        id: CURB_ICONS_LAYER_ID,
        minzoom: CURB_POINT_MIN_ZOOM,
        filter: ["!", isSign],
      },
      {
        id: CURB_SIGN_ICONS_LAYER_ID,
        minzoom: CURB_SIGN_MIN_ZOOM,
        filter: isSign,
      },
    ];
    for (const { id, minzoom, filter } of iconLayers) {
      map.addLayer({
        id,
        type: "symbol",
        source: CURB_SOURCE_ID,
        "source-layer": CURB_POINTS_LAYER,
        minzoom,
        filter,
        layout: {
          "icon-image": ICON_NAME,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 16.5, 0.5, 18, 0.75],
          // Always drawn, never hidden by (or hiding) street names.
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    }
    addCurbIcons(map).catch((err: unknown) => {
      console.warn("Curb icons did not load", err);
    });
  };
  if (map.isStyleLoaded()) add();
  else map.once("load", add);
}
