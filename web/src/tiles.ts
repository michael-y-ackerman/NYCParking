// Where the map files (*.pmtiles) come from. Dev and production both read the public R2
// bucket. To test files you built yourself, set the VITE_*_URL variables (in web/.env or
// the shell) to /tiles/<name>.pmtiles, which the dev server serves from data/tiles.

/**
 * Public address of the map file bucket `nycparking-tiles` (no trailing slash). The deploy
 * workflow prints it. If empty, the files are read from data/tiles instead.
 */
const TILES_BASE: string =
  "https://pub-f205fc966fde400b9322522370a37ae7.r2.dev";

/**
 * The address of one map file. The bucket's names carry a version (`risk-v1`): bump it
 * with a change to the file's format, so the site and its data change together.
 */
export function mapFileUrl(
  override: string | undefined,
  base: string,
  hostedName: string,
  localName: string,
): string {
  // `||` so an empty variable counts as unset.
  return (
    override ||
    (base ? `${base}/${hostedName}.pmtiles` : `/tiles/${localName}.pmtiles`)
  );
}

export const BASEMAP_URL = mapFileUrl(
  import.meta.env.VITE_BASEMAP_URL,
  TILES_BASE,
  "basemap-v4",
  "nyc-basemap",
);
export const RISK_TILES_URL = mapFileUrl(
  import.meta.env.VITE_RISK_TILES_URL,
  TILES_BASE,
  "risk-v1",
  "risk",
);
export const BLOCKSTATS_URL = mapFileUrl(
  import.meta.env.VITE_BLOCKSTATS_URL,
  TILES_BASE,
  "blockstats-v1",
  "blockstats",
);
export const CURB_TILES_URL = mapFileUrl(
  import.meta.env.VITE_CURB_TILES_URL,
  TILES_BASE,
  "curb-v1",
  "curb",
);
