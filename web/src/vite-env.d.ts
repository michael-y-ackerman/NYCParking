interface ImportMetaEnv {
  /** Full URL of the basemap .pmtiles file. Unset in dev (served from data/tiles). */
  readonly VITE_BASEMAP_URL?: string;
  /** Full URL of the risk .pmtiles file. Unset in dev (served from data/tiles). */
  readonly VITE_RISK_TILES_URL?: string;
  /** Full URL of the block-stats .pmtiles file (W28). Unset in dev (served from data/tiles). */
  readonly VITE_BLOCKSTATS_URL?: string;
  /** Full URL of the curb .pmtiles file (W25). Unset in dev (served from data/tiles). */
  readonly VITE_CURB_TILES_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
