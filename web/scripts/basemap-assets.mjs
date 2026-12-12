// Downloads the basemap's fonts and icons into public/basemap/, so the site serves them itself.
// The files are committed; rerun only to change them: `node scripts/basemap-assets.mjs`
// from web/.

import { Buffer } from "node:buffer";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Protomaps' published assets, pinned so a rerun gives the same files.
const COMMIT = "028c18f713baecad011301ff7a69acc39bcc2ae7";
const SOURCE = `https://raw.githubusercontent.com/protomaps/basemaps-assets/${COMMIT}`;
const ICON_LICENSE =
  "https://raw.githubusercontent.com/tangrams/icons/master/LICENSE.md";

// The fonts the style names. Its fourth, Devanagari, is skipped: no label in the NYC
// map uses that script.
const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];

// First codepoint of each 256-character glyph file we host: every range the NYC map's
// labels use (measured 2026-12 over all tiles of nyc-basemap.pmtiles), except Chinese and
// Korean characters, which MapLibre draws with a local font. A character outside these
// ranges is also drawn locally, with a console warning, so a newer map can't break labels.
const RANGES = [
  0, // Latin
  256,
  512,
  768, // Greek
  1024, // Cyrillic
  1280, // Hebrew
  1536, // Arabic
  7680, // Vietnamese
  8192, // dashes, curly quotes
  8448,
  8704,
  9728,
  9984,
  11520, // Tifinagh
  65024,
];

const SPRITES = ["light.json", "light.png", "light@2x.json", "light@2x.png"];

// Icons the style asks for but the sprite sheet lacks, each drawn as an existing one.
const ICON_ALIASES = { townhall: "building" };

const out = join(dirname(fileURLToPath(import.meta.url)), "../public/basemap");

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function save(path, data) {
  const file = join(out, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}

await rm(out, { recursive: true, force: true });

for (const font of FONTS) {
  await Promise.all(
    RANGES.map(async (start) => {
      const name = `${start}-${start + 255}.pbf`;
      const url = `${SOURCE}/fonts/${encodeURIComponent(font)}/${name}`;
      await save(`fonts/${font}/${name}`, await download(url));
    }),
  );
}
await save("fonts/OFL.txt", await download(`${SOURCE}/fonts/OFL.txt`));

for (const name of SPRITES) {
  let data = await download(`${SOURCE}/sprites/v4/${name}`);
  if (name.endsWith(".json")) {
    const icons = JSON.parse(data.toString("utf8"));
    for (const [alias, existing] of Object.entries(ICON_ALIASES)) {
      if (!icons[existing]) throw new Error(`No "${existing}" icon in ${name}`);
      icons[alias] ??= icons[existing];
    }
    data = JSON.stringify(icons);
  }
  await save(`sprites/v4/${name}`, data);
}
await save("sprites/LICENSE.md", await download(ICON_LICENSE));
