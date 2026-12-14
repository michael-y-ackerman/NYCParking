# web/

Vite + TypeScript + MapLibre app, deployed to Cloudflare Pages. `src/risk.ts` holds the risk contract types and the stay-risk calculation. `public/sample/risk-sample.geojson` is FAKE risk data (`/?risk=sample`). `public/basemap/` holds the basemap's fonts and icons (committed; `scripts/basemap-assets.mjs` downloads them). The dev server serves `data/tiles/*.pmtiles` at `/tiles/*` (plugin in `vite.config.ts`).

Run from `web/`. The user starts and stops the dev server; don't leave one running.

```
npm install
npm run build            # type-check + production build
npm run lint && npm run format
npm test                 # Vitest, src/ only (bare `npx vitest run` also picks up e2e/ and fails)
npm run e2e              # Playwright, desktop + phone, several minutes; own server on port 5199
npm run e2e:screenshots  # to e2e/screenshots/
```

Pipe long output (`e2e`, `build`) through `tail -40` or grep for failures; the full log costs a lot of context.

NYC basemap (run from the repo root, when fresher OpenStreetMap data is wanted). Pick a build from https://build-metadata.protomaps.dev/builds.json whose version matches the `@protomaps/basemaps` major (v4 tiles):

```
tools/pmtiles/pmtiles.exe extract https://build.protomaps.com/YYYYMMDD.pmtiles data/tiles/nyc-basemap.pmtiles --bbox=-74.2591,40.4774,-73.7004,40.9176
```

Gotchas:

- TypeScript is pinned to `~6.0` because typescript-eslint doesn't support 7 yet. Unpin once it does.
- MapLibre's worker must be set with `setWorkerUrl(... ?url import)` in `src/main.ts`; Vite's bundling breaks the default lookup and leaves a blank gray map.
