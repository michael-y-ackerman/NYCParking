---
name: web-smoke-test
description: Run the web app's Playwright browser smoke test, or take screenshots of the app at phone (390x844) and desktop size. Use when asked to smoke-test, check the app in a real browser, or screenshot the map, panel, time bar or About dialog.
---

# Web smoke test and screenshots

Everything runs from `web/`. Playwright starts the Vite dev server on port 5199 itself and
stops it when the run ends, so don't start `npm run dev` first and never leave a server
running. It uses the Chrome installed on this machine (`channel: "chrome"`), headless, so
there is no browser download.

## First time in a worktree

```
npm install
```

That's all: no `npx playwright install` (we don't use Playwright's own browsers).
The basemap comes from `data/tiles/nyc-basemap.pmtiles` in the main checkout (shared with
worktrees). Without it the map is blank but the tests still run.

## Run the smoke test

```
npm run e2e                                   # all smoke tests, desktop + phone
npx playwright test --project=phone            # one project
npx playwright test -g "About"                 # tests whose title matches
```

- About 40 seconds. Tests live in `web/e2e/smoke.spec.ts`, config in `web/playwright.config.ts`.
- Two projects: `desktop` (1280x720) and `phone` (390x844, touch).
- NYC GeoSearch is mocked with `page.route` (`e2e/helpers.ts`), so search results are fixed
  and need no network. The map's fonts and icons still load from protomaps.github.io, so
  run with internet access.
- The clock is fixed to Tuesday 10 AM NYC time (`FIXED_NOW` in `e2e/helpers.ts`).
- Any console error or uncaught exception fails the test.
- A known bug can be marked `test.fail(...)`; an `x` next to it in the output is expected. If
  Playwright says it "unexpectedly passed", the bug is fixed: remove the `test.fail` line.
- If another worktree or session may be testing too, pick your own port
  (`E2E_PORT=5231 npm run e2e`), or the tests can run against the other one's server.
- `data/tiles/` is shared: rebuilding the tiles during a run fails it with a PMTiles error.
- On failure, look in `web/e2e/test-results/<test>/`: `test-failed-1.png`, `error-context.md`
  (the page's accessibility tree), and `trace.zip` (`npx playwright show-trace <path>`).

## Take screenshots

```
npm run e2e:screenshots
```

Saves PNGs to `web/e2e/screenshots/` (gitignored) for both projects:
`<project>-1-start`, `-2-search-panel`, `-3-later`, `-4-later-panel`, `-5-about`.
Open them with the Read tool to look at them. To capture another state, add steps to
`web/e2e/screenshots.spec.ts` (it's tagged `@screenshots`, so `npm run e2e` skips it).

## WebGL in headless Chrome

The map is WebGL. Headless Chrome has no GPU, so the config passes
`--use-angle=swiftshader --enable-unsafe-swiftshader` (Chrome's software renderer). If the
map ever draws blank gray in screenshots, check those flags first. "GPU stall due to
ReadPixels" console warnings are harmless (only errors fail tests).

## Tapping the map

The map object isn't exposed on `window`. `startViewPixel()` in `e2e/helpers.ts` converts a
longitude/latitude to a screen pixel on the starting view (center and zoom copied from
`main.ts`; keep them in sync). Tests assert that *a* panel with *a* percentage opens, not a
specific block-face or number, so they work with both the fake sample and real tiles.
