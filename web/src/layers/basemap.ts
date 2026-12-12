// Basemap style: the Protomaps layers, toned down so the risk colors stand out.

import { layers, namedFlavor, type Flavor } from "@protomaps/basemaps";
import type { LayerSpecification } from "maplibre-gl";

/** "soft" keeps a little color and a few place names; "minimal" is near-white. */
export type BasemapLook = "soft" | "minimal";

/** Only these place names are kept: the ones people find their way by. */
const PLACE_KINDS = ["station", "park"];

const GRAY_TEXT = "#7d8288";
/** Parks and other green areas, without the green that would compete with "low risk". */
const OPEN_SPACE = "#d9dcd6";

function softFlavor(): Flavor {
  const base = namedFlavor("light");
  return {
    ...base,
    earth: "#e6e4e0",
    park_a: OPEN_SPACE,
    park_b: OPEN_SPACE,
    wood_a: OPEN_SPACE,
    wood_b: OPEN_SPACE,
    scrub_a: OPEN_SPACE,
    scrub_b: OPEN_SPACE,
    zoo: OPEN_SPACE,
    water: "#c3d3dd",
    buildings: "#d3d1cd",
    landcover: {
      grassland: OPEN_SPACE,
      barren: "#e6e4e0",
      urban_area: "#e6e4e0",
      farmland: OPEN_SPACE,
      glacier: "#ffffff",
      scrub: OPEN_SPACE,
      forest: OPEN_SPACE,
    },
    pois: {
      blue: GRAY_TEXT,
      green: GRAY_TEXT,
      lapis: GRAY_TEXT,
      pink: GRAY_TEXT,
      red: GRAY_TEXT,
      slategray: GRAY_TEXT,
      tangerine: GRAY_TEXT,
      turquoise: GRAY_TEXT,
    },
  };
}

/** The basemap's layers, drawing from the vector source `source`. */
export function basemapStyle(
  source: string,
  look: BasemapLook,
): LayerSpecification[] {
  const flavor = look === "soft" ? softFlavor() : namedFlavor("white");
  const all = layers(source, flavor, { lang: "en" }) as LayerSpecification[];
  return all.map((layer) => {
    if (layer.id !== "pois" || layer.type !== "symbol" || !layer.filter) {
      return layer;
    }
    // Names only: the icons come in bright colors that compete with the risk lines.
    const layout = { ...layer.layout };
    delete layout["icon-image"];
    delete layout["text-offset"];
    delete layout["text-variable-anchor"];
    return {
      ...layer,
      layout,
      filter: [
        "all",
        layer.filter,
        ["in", ["get", "kind"], ["literal", PLACE_KINDS]],
      ] as typeof layer.filter,
    };
  });
}
