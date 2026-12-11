# NYC Parking Ticket Risk Map: Project

## Vision

A web app that tells NYC drivers how likely they are to get a parking ticket at a specific spot and time. It covers every ticket type: expired meters, no standing, double parking, street cleaning, hydrants, and more.

A user picks a spot on the map (or uses their location), chooses "right now" or a time window, and sees their ticket risk and how it changes over time.

**Priorities**
- **Speed.** Picking a spot and seeing results must feel instant.
- **Simple answers.** A percentage plus a confidence level, and a heatmap. The algorithm can be sophisticated, but the user should never have to interpret statistics.
- **Start small.** Prove the idea on the Upper West Side before going citywide.

## The data

- **Parking tickets.** NYC Open Data publishes every ticket issued, one dataset per fiscal year (July–June) back to FY2014, roughly 150M+ tickets in all. Each ticket has a date, time, violation type, street address, and issuing agency.
- **Parking signs.** NYC DOT publishes sign and regulation locations, which can tell us what rules apply at a spot.
- **Locations.** Tickets have addresses, not coordinates, so they must be geocoded (turned into map locations).

**Known pitfalls**
- The data shows tickets issued, not every car parked illegally. We see enforcement, not the people who got away with it.
- Few tickets doesn't mean safe. It could be a quiet block, a rule change, or a gap in the data.
- Enforcement changes over time, so recent data should count more.
- Addresses are messy, so geocoding will be imperfect.
- Some spots and times have very little data, so estimates there are shaky. This is what the confidence level is for.
- Columns and formats differ between years.
- 2020–21 data is distorted by COVID.
- Results are estimates, and users need a clear disclaimer.

### What the data actually looks like (UWS sample, FY2016 and FY2026)

Rerun with `python -m nycparking.profile`. All dataset IDs are in `pipeline/nycparking/config.py`.

- **Size.** Citywide: 10.6M tickets (FY2016), 15.7M (FY2026). UWS (precincts 20 and 24): about 330K a year. The full UWS year downloaded in about 4.5 minutes without an app token. Citywide will need the token or NYC Open Data's bulk file download.
- **Locations are good.** 99% of tickets have a house number, but about 15% of those are really a compass letter (`N`/`S`/`E`/`W`, the side of the street). These are flagged `front_or_opposite = 'I'`. They're located from an intersection ("20ft E/of Broadway" in `intersecting_street`) and usually have only the main street's code, so G2 must place them separately. 98% have the DOF street code for the street, and 85% also have the codes for the two cross streets, which identifies the block directly. Only 16–24K distinct addresses per UWS year, so geocoding is cheap.
- **Street names are inconsistent.** e.g. "West End Ave" vs "WEST END AVE", and "CPW" vs "Central Park West". The street codes avoid most of this. `clean.py` normalizes the common variants (e.g. "W 86th St" → "W 86 ST"), but street codes stay the reliable key.
- **Times** are `HHMM` + `A`/`P` (e.g. `0914A`). A few dozen per year lack the A/P or are malformed (`013.P`, `25P`).
- **About 2% of dates fall outside their fiscal year,** some impossible (1973, 2028). These need filtering.
- **Violation codes** are numbers, but the description carries sub-types (e.g. 46A non-commercial vs 46B commercial double parking). Descriptions are missing for 1–10% of rows.
- **Columns renamed between years.** `violation_in_front_of_or_opposite` → `violation_in_front_of_or`, `no_standing_or_stopping_violation` → `no_standing_or_stopping`. FY2026 adds `fiscal_year`.
- **Agents are identified.** `issuer_code` is present on 98%+ of tickets (742 distinct UWS agents in FY2026), so multiple tickets from one pass of one agent can be grouped into a single "visit".
- **Enforcement shifts are real.** Street-cleaning tickets nearly doubled from FY2016 to FY2026 (46K → 87K), and Sanitation (agency `S`) went from 1.5K to 13.8K tickets. Recent data must count more.
- **Camera tickets have no precinct.** 43% of all FY2026 tickets (6.7M) have no precinct, so a precinct filter skips them. Nearly all are camera tickets: agency `V` (school-zone speed, red light, bus lane: driving violations, not parking) and agency `M` (MTA bus-mounted cameras catching cars in bus stops and bus lanes, located like "SB 10th Ave @ W 204t"). None on the main UWS avenues were found without a precinct. Decision for the MVP: model only tickets written by agents. Bus-camera tickets are a possible later addition for bus-route blocks.
- **Mostly traffic agents.** Agency `T` (Traffic Enforcement) writes about 90–95% of UWS tickets.
- **Vehicle columns are dropped at download** (plate, make, color, etc.). Plate *type* (passenger vs commercial) and registration state are kept, because commercial vehicles face different rules.

### Street map and block-faces (LION 26d, Nov 2026)

Rebuild with `python -m nycparking.blockfaces` (about 10 seconds). Sources: NYC Planning's LION (release set by `LION_RELEASE` in `blockfaces.py`) and NYPD precinct boundaries (NYC Open Data `y76i-bdw7`), both downloaded once into `data/raw/`.

- **Ticket street codes are in LION.** LION's `StreetCode` is the borough digit plus the 5-digit DOF code on tickets (`113610` = ticket `13610`, Broadway). This links tickets to streets without Geosupport.
- **Tickets line up well.** Against the UWS block-faces: FY2026, 99.0% of tickets have a known street code, 94.7% match a block-face on street + both cross-street codes, and 97.7% have a house number inside a block-face's range on their street (FY2016: 97.5%, 92.6%, 95.2%).
- **LION's own block-face IDs aren't usable.** They are tax-block faces, not intersection to intersection (the park side of Central Park West is one "block-face" from 59th to 110th), and many are blank. We chain same-street segments between real intersections instead.
- **About 4% of LION segments are curves** that DuckDB can't read. `blockfaces.py` decodes them itself.
- **Roadway type matters.** Paths, step streets and driveways are dropped. Highways, ramps and Central Park drives split blocks but get no block-faces (no curb parking).
- **UWS result:** 1,162 block-faces on 65 streets. Precinct lines run down the middle of streets, so the pilot keeps both sides of any block with one side in precinct 20 or 24: DOF files tickets on the far side of Central Park West, W 59th St and W 110th St under 20/24. On those far sides the block-face's `precinct` column (the precinct the curb is in) can be 18, 22, 26 or 28. About 110 block-faces have no house numbers (mostly park sides), so matching there relies on cross streets.

### Ticket matching (G2)

Rerun with `python -m nycparking.match` (about 2 seconds, every cleaned year) → `data/processed/matches/fy=YYYY/matches.parquet` (contract 4 in `schema.py`).

- **Match rate:** FY2026 96.7% (house number 82.2%, intersection 14.2%, cross streets 0.2%), FY2016 94.3%. **Geosupport isn't needed** for the pilot.
- **Checks:** house-number matches agree with the ticket's own cross-street codes 96.4% of the time (most of the rest are corner addresses). 95.7% of intersection-placed tickets land on block-faces that also get address tickets. Median 190 tickets per block-face in FY2026; about 20 get none.
- **'O' (opposite) tickets** are on the other side of the street from the address, so they're moved to the facing block-face.
- **Next to parks, LION numbers only one side, with odd numbers,** but real buildings there use both (50 and 55 Riverside Dr). Where the other side has no numbers, odd/even isn't used to pick the side.
- **Intersection tickets** ("25ft N/of W 60th St") cut the cross street to 10 characters and use sides loosely ("W side" of Riverside Dr where it bends east-west), so the matcher compares angles, not compass letters.
- **FY2016 has ~6,700 tickets labelled precinct 20/24 on streets outside the area** (W 58th, W 112th–120th, Madison Ave). They're correctly left unmatched.

### Risk model v0 (M1)

Rerun with `python -m nycparking.model` (under a second; every year with clean tickets and matches) → `data/processed/risk/risk.geojson`, in the risk contract format (same shape as the fake sample). Built on FY2016 + FY2026 so far.

- **What a number means.** `h_n` is the chance that at least one *ticket-writing* agent visit happens on that block-face in that hour of the week. Agents who walk by without writing a ticket are invisible to us.
- **Visits.** Tickets by the same agent on the same block-face less than 30 minutes apart count as one visit (622K tickets → 448K visits).
- **Recent data counts more:** each day is weighted `0.5 ** (age / 2 years)`, so FY2016 counts about 3% as much as FY2026.
- **Thin data** is blended with the street's hourly pattern (itself pulled toward the whole area's), scaled by how busy the block-face is versus its street. The blend counts as 12 extra weeks of data.
- **Confidence** comes from visited hours per year: high ≥ 60, medium ≥ 15, else low. Result (after M4): 885 high, 143 medium, 134 low.
- **Ordinary days only (M4).** Official holidays (DOT's alternate-side calendar, hardcoded in `holidays.py`), detected snow suspensions (weekdays with almost no street-cleaning tickets) and data-gap days are left out, so each number means "an ordinary day with the rules in force". Holiday lists exist only for FY2016 and FY2026 so far; the model warns for other years.
- **Side-less street-cleaning tickets (M4)** go to the curb whose own cleaning tickets fall in the same hour of the week (≥ 80% of ≥ 5 votes): 98% right in a hide-the-side check. 1,841 of 2,705 placed, which brings out Riverside Dr's cleaning windows (e.g. W side 101st–102nd, Tue 11am: 6% → 46%).
- **Held-out check** (fit on FY2016 + Jul–Dec 2025, predict Jan–Jun 2026): 16% better than the area-wide pattern and 10% better than the street pattern alone (log-loss). The percentages are honest: hours predicted 1–5% saw visits 2.5% of the time, 10–20% saw 13.7%, 40%+ saw 50%.
- **It looks right.** Street-cleaning windows show up (W 84th St south side: Tue 8am 50%, Fri 8am 45%, matching its cleaning tickets). W 72nd St is busiest at about 40% per weekday daytime hour; Broadway 80th–84th runs 7–17% per hour; nights are near 0% and Sunday daytime about 1%.

## Decisions

| Decision | Why |
|---|---|
| Users see a **% chance + confidence level**, plus a **heatmap** | Easy to understand at a glance. The math stays behind the scenes, and caveats go in a short disclaimer. |
| **Precompute everything heavy offline.** The live site serves static files only, with no backend server | Taps are instant, there's nothing to keep running, and hosting is cheap. |
| **Cloudflare Pages** (site) + **Cloudflare R2** (data files) | Free or cheap, fast worldwide, deploys on `git push`, and no bandwidth fees on map data. Custom domain supported, chosen at launch. |
| **Python + DuckDB + Parquet** for data processing | DuckDB is a database that runs inside a Python script, with no server. It's built for crunching huge tables and reads Parquet files directly. Postgres needs a server and is slow at scanning everything; pandas struggles at this size. |
| **MapLibre GL JS** with an **NYC-only OpenStreetMap map** (Protomaps extract) | MapLibre is the drawing engine; OpenStreetMap supplies very detailed NYC streets and buildings. Not static images, because they can't recolor per hour or let users tap a block. Not Google or Mapbox, because they charge per view. |
| **Plain TypeScript**, no UI framework yet | The app is a map plus a small panel. Add React or Svelte only if the interface grows. |
| **Pilot: Upper West Side** = NYPD precincts 20 and 24 | Small enough to iterate fast, and it's easy to filter by precinct when downloading. |
| **Block-face = one curb side between two intersections**, built from LION center lines. ID = LION segment ID + side of its first segment | The unit drivers think in. LION's own block-face IDs span whole tax blocks (see the data notes). |
| **Address search covers all of NYC**, via NYC GeoSearch, with no backup geocoder | Users can look anywhere; places without data get a "No data here yet" message (W8). If GeoSearch is down, search shows an error and "use my location" still works. |
| **Playwright** allowed as a web dev dependency for browser smoke tests (W10) | Unit tests can't catch a blank map or a broken search box. |
| **Risk colors: green → orange → dark red** (for now) | Intuitive, and it darkens as risk rises, so it partly works for red-green color blindness. Yellow → purple is the fully color-blind-safe fallback if users struggle. Decided 2026-12-11. |
| **Drop license plate and vehicle fields** at download | Not needed, and keeping them is a privacy liability. |
| **Risk = chance of a ticket-writing agent visit per block-face per hour of the week** (M1) | It's what we can observe, and it's what matters to a driver parked against the rules. |
| **Risk = an ordinary day with the rules in force** (M4). Holidays, detected snow suspensions and data gaps are left out of the model | Mixing them in quietly lowers every street-cleaning hour by ~10%. Holidays can get their own message in the app (W20). |
| **Side-less street-cleaning tickets go to the curb whose cleaning schedule matches**; other side-less tickets stay out (M4) | 98% right in a check. Other violations have no schedule to learn the side from. Written to a new contract 5, `matches/fy=YYYY/block_only.parquet`. |
| **Tickets from every agency count** (traffic, sanitation, police) | Any agent's ticket costs the same. Camera tickets were already excluded. |
| **Curbs outside precincts 20/24 get low confidence** (59 block-faces: far sides of W 59th, W 110th, CPW park side) | Some of their tickets are filed under precincts we don't download, so their risk is likely understated. |

## Stack

**MVP**

| Area | Tools |
|---|---|
| Data processing (runs offline) | Python 3.13, DuckDB (+ spatial extension), Parquet, NYC Open Data API, LION, NYPD precinct boundaries, tippecanoe 2.79.0 (built locally into the Docker image `nycparking-tippecanoe:2.79.0`; no public image exists; Docker Desktop must be running). No Geosupport: matching by street codes reaches ~97% |
| Web app | TypeScript, Vite, MapLibre GL JS, Protomaps NYC basemap (PMTiles), plain CSS, plain SVG for the risk chart (no uPlot), NYC GeoSearch for address search, browser geolocation |
| Hosting | Cloudflare Pages, Cloudflare R2, private GitHub repo |
| Code quality | Ruff (Python), ESLint + Prettier (TypeScript), pytest, Vitest, Playwright (browser smoke test, W10) |
| Launch must-haves | Estimate disclaimer, OpenStreetMap + NYC Open Data credits, short privacy note (all built in W5, `web/src/ui/about/content.ts`; wording needs your review, W13) |

**Later (nice to have):** custom domain, scheduled data refresh (GitHub Actions), DOT sign rules ("legal here until 11am"), Cloudflare Web Analytics, Sentry error tracking, React or Svelte, installable phone app (PWA), Cloudflare Workers and D1 (only if we need server logic or user accounts), notifications, citywide coverage, SEO, accessibility audit, translations.

**Not planned:** payments, a traditional server or database.

## Glossary

- **Socrata:** the platform behind NYC Open Data's download API. An optional free *app token* raises download limits; it goes in `.env`.
- **Geosupport:** NYC Planning's free geocoder (Windows desktop install). Turns addresses into map locations.
- **LION:** NYC's official street map data, used to define block-faces.
- **Block-face:** one side of one block, the unit we calculate risk for.
- **Parquet:** a compact file format for large tables.
- **PMTiles:** a single file containing map data, loaded piece by piece as you pan and zoom.
- **tippecanoe:** a tool that converts our results into map files.

## Roadmap

**Foundation (done)**
- [x] Set up the codebase (docs, Python and web skeletons)
- [x] Show the NYC-only basemap in the browser
- [x] Find the ticket dataset IDs (all fiscal years 2014–2027, in `config.py`)
- [x] Download a UWS sample (FY2016 and FY2026) and profile it (findings above)
- [x] Set up for parallel agents: data contracts (`schema.py`, `risk.ts`), fake risk sample, agent rules in CLAUDE.md, command permissions (`.claude/settings.json`)
- [ ] Connect GitHub: run `gh auth login`, add or create the private repo, push *(you)*. **P1 · MVP** (X1 and X2 wait on it)

### Task board

Each task is sized for one agent. **Ready** tasks can run at the same time. They touch different folders and build against the contracts.

**Priority:** P1 = on the critical path, do first. P2 = needed, but nothing waits on it. P3 = later.
**Scope:** MVP = needed before the Upper West Side launch. Nice = nice to have, the launch can go without it.

**Running agents**
1. For each task, open a terminal and run:
   `cd C:\Users\michael\projects\NYCParking`, then `claude --worktree task-d1` (use the task's ID).
   If `--worktree` isn't available, just run `claude`; the agent will make its own worktree.
2. Tell it: *"Do task D1 from the task board."* It already knows the rules from CLAUDE.md.
3. When it finishes, it reports a branch name. In a main session (plain `claude` in the project folder), say *"merge task/d1"*. Merge one at a time. The main session reviews, merges, updates this board, and suggests what's next.

**Suggested first wave:** D1, G1, W1, W4. All four are done. After that, start Ready tasks by priority, P1 first.

**Paused 2026-12-11 (usage limit hit, resets 3:10 PM):** W14, W17, G3, W11, W19 and D3 stopped mid-task. Their unfinished work is kept in their worktrees under `.claude/worktrees/agent-*` (W14 was about to commit; W19 was measuring glyph ranges). Two read-only reviews (pipeline and web: real defects, not style) also stopped before reporting. **To resume:** in a main session say *"resume the paused agents"*. The main session sends each paused agent a message to continue. If that's no longer possible, it starts the task fresh, telling it to reuse the worktree's uncommitted work (check `git -C <worktree> status`). Merge as usual. The D2 download isn't an agent and keeps running (log: `data/d2-fetch.log`). The browser smoke test (`npm run e2e`) hasn't been rerun since W7 and W12 merged (the port was busy); rerun it first.

| ID | Task | Priority | Scope | Status | Depends on | Touches |
|---|---|---|---|---|---|---|
| D1 | **Clean tickets:** turn raw downloads into the clean-ticket format in `schema.py` (merge renamed columns, parse times like `0914A`, drop bad dates, normalize county and street names). Test on FY2016 and FY2026. | P1 | MVP | **Done** (run `python -m nycparking.clean`; drops about 1.9% of rows, nearly all outside the fiscal year) | – | `pipeline/nycparking/clean.py`, tests |
| D2 | **Download all UWS years** FY2014–FY2027 with `fetch.py` (about an hour without an app token). | P1 | MVP | **In progress** (download started 2026-12-11; log in `data/d2-fetch.log`) | – | `data/raw/` only |
| G1 | **Block-faces from LION:** download NYC's LION street map, build UWS block-face lines (ID, street, cross streets, side, address ranges, street codes). Uses the DuckDB spatial extension. | P1 | MVP | **Done** (contract 3 in `schema.py`) | – | `pipeline/nycparking/blockfaces.py`, tests |
| G2 | **Match tickets to block-faces:** by DOF street codes + house-number ranges (LION has both; G1 measured ~95% on codes alone, so Geosupport is likely unnecessary, fallback only). About 15% of tickets have `front_or_opposite = 'I'`: no house number, only N/S/E/W and an offset from a cross street in `intersecting_street` ("20ft E/of Broadway"). Place these separately. Also check the short dead-end block-faces at Broadway forks (see Open issues). Report the match rate. | P1 | MVP | **Done** (96.7% of FY2026 tickets matched; contract 4 in `schema.py`) | D1 ✓, G1 ✓ | `pipeline/nycparking/match.py`, tests |
| M1 | **Risk model v0:** group tickets into agent visits, estimate hourly visit chance per block-face (recent data weighted more, thin data pulled toward street/area averages), set confidence. Output in the risk contract format. Join clean tickets to `matches.parquet` on `summons_number`. Decide whether the ~3,000 tickets/yr matched only to a block (no side; free-text locations, mostly Riverside Dr street cleaning) count. More years from D2 help, but the model can start on FY2016 and FY2026. | P1 | MVP | **Done** (`python -m nycparking.model` → `data/processed/risk/risk.geojson`; see Risk model v0 above) | G2 ✓ | `pipeline/nycparking/model.py`, tests |
| M2 | **Risk map tiles:** convert risk output to PMTiles with tippecanoe in Docker (source layer `blockfaces`). Can be built now against the fake sample. | P1 | MVP | **Done** (`python -m nycparking.tiles` → `data/tiles/risk.pmtiles`, 1.05 MB for the UWS, zooms 11–14, every block-face checked at every zoom; `--sample` for the fake data) | – | `pipeline/nycparking/tiles.py` |
| W1 | **Risk layer:** draw block-faces on the map colored by risk for the selected hour, from the fake sample. | P1 | MVP | **Done** (`web/src/layers/riskLayer.ts`; `setRiskHour()` recolors it) | – | `web/src/layers/`, small wiring in `main.ts` |
| W2 | **Time controls:** "right now" vs. a chosen day and time, plus how long you're staying. | P1 | MVP | **Done** (`web/src/ui/time/`; bottom-left bar "[Now \| Later] for [1 hr]", NYC time; `time.getSelection()` / `time.onChange()`) | – | `web/src/ui/time/`, small wiring in `main.ts` |
| W3 | **Spot panel:** tap a block-face to see % chance + confidence, and a chart of how it changes over the next hours. Listen for clicks on the layer `RISK_LAYER_ID` from `web/src/layers/riskLayer.ts`. Also open the panel for the nearest block-face when a search result or location is picked: pass `onPick` to `SearchControl` (TODO in `web/src/main.ts`). | P1 | MVP | **Done** (`web/src/ui/panel/`; follows the time bar; search opens the nearest block-face within 60 m) | – | `web/src/ui/panel/` |
| W4 | **Search and location:** address search box (NYC GeoSearch) and "use my location". | P2 | MVP | **Done** (`web/src/ui/search/`; searches all of NYC) | – | `web/src/ui/search/` |
| W5 | **Trust text:** disclaimer, data and map credits, short privacy note. The privacy note must say that typed searches go to NYC GeoSearch and the user's location never leaves the browser. | P2 | MVP | **Done** (`web/src/ui/about/`: About button top-right, one-line notice bottom-left; privacy claims checked against the code) | – | `web/src/ui/about/` |
| X1 | **Deploy:** Cloudflare Pages for the site, R2 for map files (`nyc-basemap.pmtiles`, `risk.pmtiles`). R2 must serve them with Range requests and CORS for the site's origin; set `VITE_BASEMAP_URL` and `VITE_RISK_TILES_URL` in the Pages build settings (see `.env.example`). | P1 | MVP | Blocked: needs your Cloudflare account | GitHub | config only |
| X2 | **Data in the cloud:** store raw and processed Parquet in R2 (DuckDB reads it from there directly) and run the pipeline on a schedule in GitHub Actions, so no data has to live on a PC. Citywide, all years is roughly 3 GB. | P3 | Nice | Blocked: needs GitHub + Cloudflare | X1 | `pipeline/` config, `.github/workflows/` |
| W6 | **Risk legend:** a small key explaining the risk colors (use `RISK_COLOR_STOPS` from `web/src/layers/riskLayer.ts`) and that fainter lines mean less confidence. Without it the colors mean nothing to a user. Since W12 the colors are the chance of a ticket *during your stay*, not per hour; say so. | P2 | MVP | Ready (colors decided: green → red) | W1 ✓ | `web/src/ui/legend/`, small wiring in `main.ts` |
| W7 | **Real risk tiles on the map:** switch the risk layer from the fake GeoJSON sample to the PMTiles from M2 (vector source, source layer `blockfaces`; dev serves `data/tiles` at `/tiles/*`, production uses R2). A few lines in `addRiskLayer`. Set `promoteId: "id"` on the vector source (tiles have no numeric feature IDs). Check that the tiles declare the data's real `bounds`: W8's "No data here yet" reads them (`web/src/layers/coverage.ts`), and with world bounds users would never see that message. The fake sample already uses the real LION block-face lines (G1), so the IDs and geometry match the tiles; only the risk numbers are fake. | P1 | MVP | **Done** (map draws `risk.pmtiles` from `VITE_RISK_TILES_URL`, default `/tiles/risk.pmtiles`; the fake sample is still at `/?risk=sample`) | W1 ✓, M1 ✓, M2 ✓ | `web/src/layers/` |
| X3 | **Line endings:** add a `.gitattributes` with `* text=auto eol=lf` and renormalize. On Windows, Git checks files out with CRLF while Prettier wants LF, so `npm run format:check` fails on untouched files (e.g. `vite.config.ts`) for every agent. Small enough for the main session to do directly. | P1 | MVP | **Done** (`.gitattributes`) | – | `.gitattributes` |
| W8 | **"No data here yet":** when a searched or located spot is outside the area with risk data, say so plainly instead of showing an empty map. Hook: `SpotPanel.openNearest()` returns `false` when no block-face is within 60 m (`TODO(follow-up)` in `web/src/ui/panel/panel.ts`). | P2 | MVP | **Done** (`web/src/layers/coverage.ts`, `web/src/ui/panel/nodata.ts`: "No data here yet" with a button back to the UWS, or "No street with data right here" inside the area; coverage is a rectangle around the loaded risk data) | W1 ✓, W4 ✓ | `web/src/ui/search/`, `web/src/layers/` |
| W9 | **First-load speed:** measure first load on a phone connection and split the >500 KB main bundle (mostly MapLibre) if it's slow. Also switch `__dirname` to `import.meta.dirname` in `web/vite.config.ts` to clear a Vite warning. | P2 | MVP | **Done** (splitting doesn't help: MapLibre is ~96% of the JS. Slow-4G phone: map ready ~5.4 s, of which JS ~2 s, fonts ~1.1 s. Libraries now in their own `vendor` file, so returning visitors re-download ~10 KB after a deploy; `npm run preview` now serves `/tiles/*`) | – | `web/vite.config.ts`, `web/src/main.ts` |
| W10 | **Browser smoke test:** Playwright test in `web/e2e/`, headless installed Chrome (channel `chrome`): search an address, check for a pin, the spot panel opening, the About dialog opening and closing, and no console errors. Also capture the run recipe as a project skill. | P2 | Nice | **Done** (`npm run e2e`: 14 tests on desktop and phone sizes, GeoSearch mocked, map draws headless via SwiftShader; `npm run e2e:screenshots`; recipe in `.claude/skills/web-smoke-test/`) | W1 ✓, W3 ✓ | `web/e2e/`, `web/package.json` |
| W11 | **Map polish:** make the risk lines and basemap look finished. Muted basemap (fewer, grayer place icons; parks not green, so they don't compete with "low risk"); risk lines shortened so they stop short of corners instead of joining into boxes; a thin light outline so lines read on gray; solid colors instead of see-through faint lines for low confidence (e.g. dashed or thinner). At the default zoom (14.5) the two curb lines of a street overlap, so only one side's color shows and a tap picks whichever is a pixel closer: separate them at mid zooms (thinner lines or a zoom-dependent `line-offset`; positive pushes toward the curb; `TODO(follow-up)` in `riskLayer.ts`). Show the user 2–3 options as screenshots before picking. Folds in the basemap-style item under Open issues. | P2 | MVP | **Paused** (`task/W11`: options + screenshots for you to pick) | W1 ✓ | `web/src/layers/`, basemap style in `main.ts` |
| W12 | **Map shows whole-stay risk:** color block-faces by the chance of a ticket over the chosen stay (time bar's `startHour` + `stayHours`), not just the start hour. For an 8-hour overnight stay, a block can look green at the start and still be risky later. | P3 | Nice | **Done** (`setRiskStay()` in `riskLayer.ts`, same math as `stayRisk()`, checked to 12 decimals; a 1-hour stay looks exactly as before) | W2 ✓, M1 | `web/src/layers/` |
| W13 | **Trust text review:** review the About and notice wording in `web/src/ui/about/content.ts` (copy is in git history: `notes/W5.md`), click every credit link (the LION link is the likeliest to be broken), decide on a "not legal advice / not responsible for tickets" line, and whether to say the risk counts only agent visits that wrote a ticket (an agent checking your meter may come more often; M1). *(you, or an agent with your answers)* | P2 | MVP | Ready | W5 ✓ | `web/src/ui/about/content.ts` |
| W14 | **Phone layout fixes:** found by W10's screenshots on a 390×844 phone. (1) The About button covers the "use my location" button at the right end of the search box. (2) The open spot panel covers the time bar, so you can't change Now/Later or the stay with a spot open. Options: time bar at the top on phones, a compact time summary inside the panel, or a lower-starting sheet. (3) Bottom quarter is crowded until the notice is dismissed. Both bugs are `test.fail` tests in `web/e2e/smoke.spec.ts`; remove those lines once fixed. Also make search prefer the curb on the searched street (a corner address can open the cross street's block-face). | P1 | MVP | **Paused** (`task/W14`) | W10 ✓ | `web/src/ui/about/`, `web/src/ui/search/`, `web/src/ui/panel/`, `web/src/ui/time/`, `web/e2e/smoke.spec.ts` |
| M3 | **Model validation command:** `python -m nycparking.model --validate CUTOFF` fits on data before a date and reports log-loss and calibration after it, against simple baselines. Retune `K_CELL` and `HALF_LIFE_YEARS` once D2 has all years, and check whether a shorter half-life or a seasonal term helps. | P2 | MVP | Waiting | M1 ✓, D2 | `pipeline/nycparking/model.py`, tests |
| M4 | **Holidays and block-only tickets:** drop NYC parking holidays from the model (today they count as normal days, so holidays show risk when rules are suspended), and work out which side Riverside Dr's side-less street-cleaning tickets belong to. `TODO(follow-up)` in `model.py`. | P3 | Nice | **Done** (holidays, snow and gap days out of the model; 1,841 side-less cleaning tickets placed; also fixed an M1 bug where same-minute tickets made run-to-run-random giant "visits") | M1 ✓ | `pipeline/nycparking/model.py`, `match.py` |
| G3 | **Drop bike-path block-faces:** exclude "Bike Path" (e.g. `0309262L/R`, 3 m long near W 79th St) and any other non-parking street names that got past the path filter in `blockfaces.py`, then rebuild block-faces, matches, risk and tiles. | P3 | MVP | **Paused** (`task/G3`; code only, data rebuilt after M4) | – | `pipeline/nycparking/blockfaces.py`, tests |
| W15 | **Exact coverage outline:** ship a small outline of the covered area with the tiles (GeoJSON or PMTiles metadata, from `tiles.py`) and use it in `riskCoverage` instead of the rectangle. Today the rectangle includes slivers of Central Park, the river and blocks just past W 59th and W 110th, which say "No street with data right here" instead of "No data here yet". Needed before going citywide. | P3 | Nice | Waiting | W7 | `pipeline/nycparking/tiles.py`, `web/src/layers/coverage.ts` |
| W17 | **More smoke tests:** "No data here yet" for a search outside the UWS (W8), "use my location" with Playwright's faked geolocation, and the production build (`vite preview`, which doesn't serve `/tiles/*` today). | P3 | Nice | **Paused** (`task/W17`) | W10 ✓, W8 ✓ | `web/e2e/` |
| W18 | **Startup speed check:** after font self-hosting and deploy (X1), rerun the slow-4G measurement (Lighthouse, mobile, on the live site), and decide on font preloads in `index.html`. When self-hosting fonts, also cut the weights the basemap loads (Regular, Medium, Italic: ~180 KB, ~1.1 s of first load). | P3 | Nice | Waiting | X1, font self-hosting | `web/index.html` |
| W19 | **Self-host map fonts and icons:** the basemap loads glyphs and sprites from `protomaps.github.io` (`ASSETS` in `web/src/main.ts`). Serve them from our own site instead, keeping only the font stacks and ranges the style actually uses. Also makes `npm run e2e` work offline. | P2 | MVP | **Paused** (`task/W19`) | – | `web/public/`, `ASSETS` in `web/src/main.ts`, `web/vite.config.ts` |
| W20 | **"Rules suspended today":** generate `web/public/holidays.json` from `pipeline/nycparking/holidays.py` (new contract; format proposed in git history, `notes/M4.md`) and show "Street cleaning suspended today (holiday)" / "Meters off" in the spot panel and time bar for the chosen day. Risk numbers stay: hydrant, no-standing and double-parking rules are still enforced (ticketing on cleaning-only holidays runs at the usual rate; on major holidays at ~1/8). | P2 | MVP | Ready (your call: recommended) | M4 ✓ | `pipeline/nycparking/holidays.py` (export), `web/src/ui/` |
| M5 | **Separate street cleaning from other enforcement** in the risk output (e.g. `c_n` = street-cleaning share of `h_n`), so the app can lower risk on holidays and snow days. Risk contract change. | P3 | Nice | Waiting | M4 ✓, W20 | `pipeline/nycparking/model.py`, `schema.py`, `web/src/risk.ts` |
| W21 | **Colors for long stays:** with an 8–24 h stay most block-faces turn orange to dark red, so the map stops helping you choose between blocks. Look at 8/12/24 h on the real tiles with the user and decide: keep it (honest), add a legend note, or a color scale that depends on stay length. | P3 | Nice | Ready (needs your eye) | W12 ✓ | `web/src/layers/`, `web/src/ui/legend/` |
| D3 | **Keep late-June tickets:** clean tickets dated before their file's fiscal year under their real date (up to ~31 days early), and remove duplicates across years by `summons_number`. Contract change to the clean-ticket contract (its fiscal-year rule) agreed in Open issues. Then check that the model's last-week-of-June "gap days" disappear once the next year's file is cleaned (model.py must read a June day's tickets from both files). | P2 | MVP | **Paused** (`task/D3`) | D1 ✓ | `pipeline/nycparking/clean.py`, `schema.py`, `model.py` (gap-day logic), tests |

**Things only you can do:** `gh auth login` (GitHub), NYC Open Data app token in `.env` (speeds up D2), Cloudflare account (X1).

### Open issues

Deferred questions and checks to come back to. Each one says why it matters and what would settle it.

- [x] **Tickets dated just before their fiscal year: settled 2026-12-11, they must be kept (D3).** Each yearly file holds ~5,000–6,000 UWS tickets dated in June *before* the year starts. Checked FY2026 vs FY2025 and FY2027 vs FY2026: **none** of them are in the previous year's file, and that file has only 1,000–2,000 tickets in its own last week (a normal week is ~6,000). So late-June tickets are filed in the next year's file, `clean.py` drops them, and the model sees the end of every June as nearly empty (M4 flagged FY2026's last days as a "data gap" for this reason).
- [ ] **Even house numbers between LION's odd-only ranges next to parks** (~300 tickets a year, Riverside Dr). Currently unmatched. Small; fix if Riverside Dr results look thin. (`TODO(follow-up)` in `match.py`.)
- [ ] **Block-face IDs may change with a new LION release** (they're built from LION segment IDs). Before switching `LION_RELEASE`, compare old and new IDs. (`TODO(follow-up)` in `schema.py`.)
- [ ] **The smoke test needs `data/tiles/risk.pmtiles`.** On a fresh clone or in CI the risk tiles 404 and the "no console errors" check fails. Fine on this PC. *To settle* when CI exists (X2): point the tests at `/?risk=sample` or build tiles first.
- [ ] **Not yet checked in a real browser:** the time bar recoloring the map, the spot panel (tap, search → panel), the About dialog, and "No data here yet" (search "Times Square": message + button; a spot in Central Park: "No street with data right here"). W10's smoke test now covers search → panel, tapping a block-face, Later, and About in a real (headless) Chrome; still worth one look by eye, and "No data here yet" is untested (W17).
- [ ] **Part-hour starts (contract change in `risk.ts`).** `startHour` is a whole hour, so at 2:45 PM with a 30-min stay `stayRisk` counts 2:00–2:30, and "now" at 2:40 counts the whole 2 PM hour. Matters only for short stays late in an hour. *To settle:* let `stayRisk` take a fractional start (e.g. `14.75`); propose with M1 or after.
- [ ] **Risk words and confidence wording in the panel are guesses** (<10% low, <30% some, <60% high, else very high; `web/src/ui/panel/format.ts`). Real numbers are on the map now (W7): at midday most UWS blocks are green, with a few orange and red. *Revisit* when looking at the app by eye.
- [ ] **An open panel on "now" doesn't tick over the hour** by itself; it re-reads the clock when it re-renders. The time bar rechecks every 30 s and fires `onChange` when the hour changes, which likely covers it. *Check* during W14.
- [ ] **"Today" + an hour that has already passed** shows that weekday's hour (in effect next week). Harmless for a weekly model, but could confuse. *Revisit* if users find it odd.
- [ ] **Keep the privacy note true.** It says "no cookies, no analytics" and that locations never leave the browser. Update `PRIVACY` in `web/src/ui/about/content.ts` if Cloudflare Web Analytics, Sentry, or anything that sends a picked spot to a server is added. A test guards only `locate.ts`.
- [ ] **The covered area's name is written in two places:** `DISCLAIMER` in `web/src/ui/about/content.ts` and `COVERAGE_NAME` in `web/src/ui/panel/nodata.ts`. Update both when coverage grows beyond the Upper West Side.
- [ ] **Far-side curbs are undercounted** (precincts 18/22/26/28 file some of their tickets; we only download 20/24). They're marked low confidence. *To settle:* download those precincts' tickets for the boundary streets only, if the far sides matter.
- [ ] **Stay risk treats each hour as independent** (`stayRisk` in `risk.ts`). One agent often covers a block at the same time each week, so the true chance over a long stay may be a bit lower than shown. Fine for v0; *revisit* with M3's validation.
- [ ] **Risk tile weight on phones.** Opening the map loads up to ~4 zoom-14 risk tiles of ~120 KB each (231 KB zoomed out); almost all of it is the 168 hourly numbers. *To settle:* compare with W9's first-load numbers; if too slow, store hourly values as whole percents (a contract change in `schema.py` and `risk.ts`).
- [ ] **Holiday lists only cover FY2016 and FY2026** (`holidays.py`). Every year D2 adds needs DOT's calendar for it, or its holidays count as normal days (the model warns; `TODO(follow-up)` in `model.py`). FY2027 is missing too. Jan–Jun 2016 dates come from a DNAinfo article (DOT's PDF is gone); checked against the tickets. *Do* with M3.
- [ ] **Snow suspensions can't be known in advance,** so the app overstates street-cleaning risk on snow days. *To settle:* a disclaimer line pointing to 311 / @NYCASP (W13), or M5.
- [ ] **Some street-cleaning tickets still can't be placed:** ~1,800/yr (odd street names, house numbers outside LION's ranges), ~200/yr at 200 and 220 Riverside Blvd (no known cleaning tickets to learn from), and side-less non-cleaning tickets (~100–340/yr). Small.

**Map look (after the risk layer exists)**
- [ ] Customize the basemap style: likely a muted theme (grayscale or soft light) with fewer place icons, so the risk colors stand out. The default style's green parks also compete with the green "low risk" lines. Colors, labels, icons and fonts are all adjustable, and Maputnik is a visual editor for this. **P2 · Nice**
- [ ] Hide areas outside NYC (mostly New Jersey) with a mask that fades everything outside the city border. **P3 · Nice**
