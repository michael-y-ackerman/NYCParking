interface ImportMetaEnv {
  /** Full URL of the basemap .pmtiles file. Unset in dev (served from data/tiles). */
  readonly VITE_BASEMAP_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
