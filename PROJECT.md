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
- **Citywide (C2):** a FY2026 sample of 4 precincts (one per borough, Oct–Dec 2025, 142,624 tickets) matched against citywide block-faces: 94.8%. Bronx 96.1%, Brooklyn 98.3%, Queens 93.8%, Staten Island 89.5% (most of its misses are ferry-terminal tickets, which have no curb). A ticket's borough comes from its precinct, or its county when the precinct is missing; the two disagree on ~70 of 142K tickets, and those match best under the precinct's borough. Queens numbers are read as LION stores them (`37-12` → 37012); hyphen-less Queens numbers (`3712`) are tried both ways. Queens hyphenated numbers match 98%.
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
- **Ordinary days only (M4).** Official holidays (DOT's alternate-side calendar, hardcoded in `holidays.py`), detected snow suspensions (weekdays with almost no street-cleaning tickets) and data-gap days are left out, so each number means "an ordinary day with the rules in force". Holiday lists cover 2013–2027 (FY2014–FY2027, from DOT's calendars; checked against citywide street-cleaning counts in C2). The model warns for any other year.
- **Side-less street-cleaning tickets (M4)** go to the curb whose own cleaning tickets fall in the same hour of the week (≥ 80% of ≥ 5 votes): 98% right in a hide-the-side check. 1,841 of 2,705 placed, which brings out Riverside Dr's cleaning windows (e.g. W side 101st–102nd, Tue 11am: 6% → 46%).
- **Held-out check** (fit on FY2016 + Jul–Dec 2025, predict Jan–Jun 2026): 16% better than the area-wide pattern and 10% better than the street pattern alone (log-loss). The percentages are honest: hours predicted 1–5% saw visits 2.5% of the time, 10–20% saw 13.7%, 40%+ saw 50%.
- **It looks right.** Street-cleaning windows show up (W 84th St south side: Tue 8am 50%, Fri 8am 45%, matching its cleaning tickets). W 72nd St is busiest at about 40% per weekday daytime hour; Broadway 80th–84th runs 7–17% per hour; nights are near 0% and Sunday daytime about 1%.

### Parking rules from DOT signs (R1, 2026-12-13)

`python -m nycparking.rules` (about 2 s after the first download) turns DOT's sign (`nfid-uabd`) and meter (`693u-uax6`) datasets into contract 6 in `data/processed/rules/`: the rules per curb, the same rules by hour of the week, and a 0–2 rule confidence.

- **Coverage (1,160 UWS curbs):** 1,034 (89%) have sign rules; 774 have a cleaning sign, 300 a meter sign. 121 have no rules, mostly Riverside Dr, Riverside Blvd and a few Broadway curbs. 51 get cleaning windows from tickets instead.
- **Tickets agree with the signs** (FY2026, signed curbs): 96.9% of cleaning tickets fall inside the cleaning windows, 98.4% of meter tickets (codes 37, 38) inside meter hours, 97.6% of commercial-zone tickets (16, 31, 42, 69; code 69 is a commercial meter zone, not a passenger one), 83.9% of no-standing and bus-stop tickets.
- **Rule confidence:** 942 high, 85 medium, 133 low.
- **Gaps:** DOT has no cleaning signs on the park sides of Riverside Dr and Central Park West, though they get cleaning tickets. 68 curbs have 10+ cleaning tickets with under half inside a window. Only 2 of 76k Manhattan signs mention tow-away.
- Matched sign orders are from 2023 (median); 10% are older than 2018.

### Risk model v1 plan: the risk depends on the rule you're under (proposed 2026-12-11, not yet approved)

v0's `h_n` is one number per hour for "an agent who writes tickets comes by". That number is only useful if you're breaking a rule, and v0 doesn't know which rule applies. So a legal spot and a hydrant get the same number. v1 splits the risk into three parts:

**P(ticket in hour n) = P(an agent passes) × [are you breaking a rule in force at hour n?] × P(they ticket you for it)**

1. **Rule calendar per block-face (R1).** This says what's allowed at each hour of the week: street cleaning windows, meter hours and time limits, no standing / no parking, and commercial-only hours. It comes from DOT's parking sign and meter datasets. Signs are filed by street, from-street, to-street and side, the same keys our block-faces use. The tickets check the signs: cleaning tickets should fall inside the cleaning window, and meter tickets inside meter hours. Where they disagree, rule confidence drops.
2. **Patrol (M6, later M7).** This is the chance an agent walks the block that hour. It's estimated from *every* ticket an agent writes there, of any type. FY2026 data shows agents are mostly generalists: a median agent-day is 22 tickets on 13 block-faces, and the most common violation is only ~54% of an agent's day. So a pass by an agent is a shared signal across all rules. **This answers "few tickets, or few people breaking the rule?":** a block with zero hydrant tickets but lots of meter tickets is well patrolled, so parking at its hydrant is risky. M7 also fills in blocks an agent must have walked between two tickets on the same street.
3. **Catch chance per rule.** We can't see the cars that broke a rule and weren't ticketed, so this can't be measured outright. The MVP assumes ≈1 (an agent who passes tickets a car that's breaking the rule) and says so. Relative rates between rules can be estimated later.

**Rule-on vs rule-off checks (FY2026 weekdays, 2026-12-11).**
*Rough numbers:* one-off queries, FY2026 only, holidays and snow days not removed, cleaning hour taken as the busiest whole hour (windows starting at :30 blur it). The scripts weren't kept; E1 redoes these checks properly.
- *Tickets alone pin down cleaning windows.* 493 of 1,162 block-faces have a clear cleaning hour of the week (≥ 20 cleaning tickets in one weekday hour). R1 uses these as a check on the signs, and as a fallback where signs are missing.
- *Patrol rises when a rule is in force.* Non-cleaning tickets on a block run about 25% higher in its cleaning hour than at the same clock hour on other weekdays (5.0 vs 4.0 a year). So patrol should be estimated per *rule state*, not per clock hour. For thin blocks, M6 borrows from blocks in the same state (e.g. "cleaning in force, Mon 11am") instead of the street's average for that hour.
- *"No ticket that week" often means no car to ticket.* A cleaning ticket shows up in a block's window in only ~40% of weeks (median). In 36% of the other weeks, an agent wrote cleaning tickets on another block of the same street in the same hour. So the agent was probably there and found nobody to ticket. Counting only weeks with a ticket understates the risk for a car that stays put. M6 counts those street-level passes as likely passes. It's a rough count, because an agent may cover only part of a street.
- *Timing inside a window is still unknown.* By minute, cleaning tickets spread across the hour, because windows start at :00 or :30. This needs the signs' start times (R1) before we can say whether risk is concentrated at the start of a window.

**What the driver sees.** Hours when you're parked legally count as 0%. "Legal here until Tue 11:00 (street cleaning)" becomes the headline. With a long stay, the risk shows up only in the hours where a rule catches you. This also fixes W21 (long stays turning everything red). Holidays (W20) fold in: a suspended rule is simply not in force. Ticket types that depend on your car rather than the spot (expired inspection or registration, ~6% of tickets) stay out: "assumes your car's paperwork is current". For small mistakes like a car too far from the curb, the panel can show "agents pass about N times a day" as context.

**More considerations (2026-12-11, to triage; my picks for the MVP are marked ★).**
- ★ *Sudden changes on a block:* bike or bus lanes, dining sheds, sign changes, a new agent assigned. A 2-year half-life adjusts too slowly. Find breaks per block (its ticket mix or hours suddenly shift, or tickets stop matching the signs) and use only data from after the break.
- *Agent routes:* `issuer_code` shows each agent's route and timing ("reaches W 84th ~10:40 Tue"). More precise than hourly averages; builds on M7. Needs break detection, because agents get moved.
- *Checkable theories:* end-of-month or end-of-quarter rises, weather, day-of-month. Quick checks; add an effect to the model only if it's real.
- ★ *Expected cost and tow risk:* show chance × fine ("about $8 expected vs a $35 garage") and a tow-away flag (from R1's signs). Some Manhattan fines may be higher below 96th St, which splits the UWS; check DOF's fine schedule.
- ★ *When the street-cleaning risk ends:* using R1's exact start times, show "most tickets here come in the first N minutes of the window". Framed as risk, not advice to break the rule.
- *More ways of parking:* paid but over the time limit, double-parked during street cleaning (the data shows how often that's ticketed), commercial vehicle (codes 20, 16A, 31), waiting in the car (standing vs parking).
- *Real-world check:* a later "I got a ticket / I didn't" button would be the best check. It conflicts with the privacy note's promise that locations never leave the browser.
- *Out of scope, said plainly:* whether a legal space is actually free. We have no data for it.

**Weak spots.** DOT sign data may be stale or incomplete; R1 found signs for 89% of UWS curbs (see above). One block-face can have several rules along its length (a bus stop at the corner, a hydrant, meters in the middle). The MVP uses the main rule for the block-face plus a "watch for hydrants, bus stops and driveways" note. Splitting curbs by sign position comes later. Hydrants aren't signed at all.

## Hosting and automation plan (proposed 2026-12-13, not yet approved)

**Goal (the owner's words):** everything hosted and working online, with no downloads or processing on a personal computer. "I make a change, I see the change." Set up once, then automatic.

**End state.**
- **Site:** every push to `main` runs lint and tests, then deploys to Cloudflare Pages (a few minutes). Every other branch gets its own preview URL. A failed check blocks the deploy, so the live site keeps its last good version.
- **Data:** a processing workflow in GitHub Actions reads raw tickets from R2, runs clean → match → model → tiles, and uploads `risk.pmtiles` to R2. It runs when pipeline code changes on `main`, after a download, and on a weekly schedule (newest tickets of the current year). The live site picks up new tiles with no redeploy.
- **New tickets only (decided 2026-12-13, method changed by C1 the same day).** A finished fiscal year is downloaded and processed once, never again. The city adds tickets in batches about once a month, and every row of a batch has the same `:created_at`. 36–61% of each batch is dated before the newest ticket already published, some 60–90 days before, so a date overlap would miss tickets. Instead the update fetches only batches newer than the newest one stored (`fetch --update`), and drops repeats by `summons_number`. A year whose stored batches no longer match was reloaded by the city (FY2026 was replaced whole on 2026-08-18, 7 weeks after it ended) and is downloaded again. A year counts as still changing until 180 days after June 30 (`fetch --open-years`).
- **Map file names carry a version** (e.g. `risk-v1.pmtiles`), so a data format change and the site code that reads it go live together, and browsers don't keep showing a stale copy.
- **Local:** `npm run dev` reads the map files from R2 (decided 2026-12-13). Local files only for testing, if ever.
- **When something breaks:** GitHub emails the owner about a failed workflow.

**Phases.** Hosting doesn't depend on going citywide, so it comes first. After that, every citywide change goes through the automatic loop.
1. **H1: site online, automatic deploys** (current UWS map). CI workflow (lint, format check, tests, build) for `web/` and `pipeline/`. A deploy workflow with wrangler. A *separate public* R2 bucket for map files only (the data bucket stays private), CORS and Range requests, the `VITE_*` URLs. Dev server falls back to R2. Replaces X1.
2. **H2: pipeline in the cloud** (still UWS). Processing workflow as above; block-faces and LION are built there too. Replaces X2.
3. **H3: citywide.** Found by reading the code. Items marked ✓ are fixed in C2, tested on samples:
   - ✓ `match.py` and `model.py` join streets within the borough (borough from precinct, else county). Citywide, 9,519 borough + street-code pairs share only 7,526 codes.
   - ✓ Queens house numbers are read as LION stores them (`37-12` → 37012).
   - ✓ Low confidence applies only to curbs in a precinct with no tickets in the data. `model.py` writes `risk.geojson` in batches from a disk-backed DuckDB: 183K block-faces in 25 s, 1.8 GB peak on the sample.
   - ✓ `holidays.py` covers 2013–2027 (FY2014–FY2027).
   - **GitHub server limits** (private repo: 2 CPUs, 7 GB memory, 14 GB disk, 6 hours a job). Estimates from UWS file sizes, to confirm with the test run: a citywide year is ~150–250 MB as Parquet, so stored data fits easily. Three steps don't fit as written: `model.py` turning ~17M hourly values into Python objects, `tiles.py` decoding every zoom back into Python to check it (check a sample instead), and `fetch.py` keeping a whole year as CSV pages (~6 GB) until the end (convert page by page). If a step is still too big: split it by borough, or make the repo public (4 CPUs, 16 GB, unlimited minutes).
   - Tiles: every block-face and all 168 hourly values from zoom 11 is fine for 1,162 block-faces, far too heavy for ~100K. Show curbs only when zoomed in and pack the hourly values. Risk contract change.
   - Download: done in C1 (one job per year, open years updated, pages saved as Parquet as they arrive, stopped downloads resume). Measured ~2,600 rows/s on GitHub: FY2026 citywide is 15.7M rows (~1h45m), all years ~16 h of job time (~5–6 h with 3 at once). Bulk export only if it's slower once public.
   - `web/`: the "Upper West Side" text and coverage logic.

**One-time setup by the owner:** a Cloudflare API token with *Cloudflare Pages: Edit* and *Workers R2 Storage: Edit*, saved as the repo secret `CLOUDFLARE_API_TOKEN`. The account ID is already a secret (`R2_ACCOUNT_ID`). With it, workflows create the Pages project, the public bucket, its CORS rules and its URL.

**To decide** (recommendation first):
- **Deploy from GitHub Actions** (tests gate every deploy, all setup in the repo) rather than Cloudflare's own Git connection (set up in the dashboard, deploys even when tests fail).
- **Addresses:** the free `pages.dev` site and `r2.dev` map URL now; a custom domain at launch. `r2.dev` is rate-limited, fine for testing only.
- **Actions minutes: the repo goes public eventually (owner, 2026-12-13).** Public repos get unlimited minutes and bigger servers (4 CPUs, 16 GB). So run the all-years download after it's public. History checked 2026-12-13: no secrets, `.env` or data files were ever committed. Going public does show the owner's Gmail address on every commit; GitHub's no-reply address hides it on future commits only. Still to decide: when to go public.
- **Model years and version:** store every year, model FY2022–FY2027 to start; ship v0 citywide, then v1 (rules).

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
| **"Safer spot nearby" (W27): walking time = straight-line distance × 1.3 ÷ 80 m/min, shown as "about N min"; rank by risk in whole percent, ties to the shorter walk; the walk is measured from where the user tapped or searched** | No routing service needed (static site). Manhattan's grid makes 1.3 a fair, slightly long factor. Whole-percent ranking stops a hair-thin difference from sending people farther. Decided 2026-12-13. |
| **Curbs in a precinct with no tickets in the data get low confidence** (reopened 2026-12-13 for citywide, C2: the old rule was "outside precincts 20/24", which would cap every curb citywide). On the UWS the result is the same: the 59 far-side curbs in precincts 18/22/26/28 stay low. | Some of their tickets are filed under precincts we don't download, so their risk is likely understated. |
| **Parking rules come from DOT's sign and meter datasets, checked against tickets** (R1). Cleaning tickets fill in where a curb has no cleaning sign | Official, keyed to the same streets and sides as our curbs, and tickets agree 97–98% of the time |
| **Fines = today's DOF schedule** (with the Manhattan 96th St split), and **expected cost = stay risk × the curb's typical fine**, worded "if you're parked against the rules" (W28) | What that ticket costs now. v0's risk is the chance an agent comes by, not that you're breaking a rule |
| **Saved car, reminders and share links stay in the browser** (localStorage, `.ics` file, URL); a "risky hour" is one with at least a 10% chance (W29) | No server or account, so the privacy note stays true. 10% is a first guess |
| Risk and block-stats tiles exist at **zoom 14 only**. Below 14 the map shows no curbs, just a zoom-in button. Hourly risk is one 168-character string (`h`, contract 2). | Per-tile weight citywide: the UWS's `risk.pmtiles` went from 1.1 MB (zooms 11–14) to 141 KB (zoom 14). |
| Dataset IDs are looked up **by name in the city catalog** on every run. A full download stops unless at least half its tickets fall inside the fiscal year. | The city reuses dataset IDs (the current-year slot), so a stored ID can point at a different year after a rename. |
| School-day parking rules apply on **every weekday DOE schools are open**, staff-only days included. Summer and recesses count as off. | DOT says rules still apply on staff days. Signs don't say which school a summer session belongs to, so summer is off. Owner to confirm (see Open issues). |
| Tow-away is said **once for the whole city**, not per rule: all of NYC is a designated tow-away zone under the Vehicle and Traffic Law. Rule rows carry no tow flag. | DOT's parking regulations page. This settles the open issue "No tow-away source" (W25). |
| Long-stay colors stay **honest** (no rescaling). The key and the spot panel say that long stays are riskier almost everywhere (8 h and up). | Rescaling would make the same color mean different risks at different stay lengths. Decided 2026-12-14 (W21). |
| Suspended street cleaning is shown **only on days known in advance** (DOT calendar), and the app says so when it applies. Snow suspensions aren't shown. | Snow can't be known ahead of time. Decided 2026-12-14 (W20). |
| Claude may push **task branches** to GitHub. Pushes to main stay with the owner, through VS Code's Sync. | Decided 2026-12-14. Set in `.claude/settings.json`, which is not yet committed. |
| Commits in this repo use GitHub's **no-reply address**. | Keeps the Gmail address off new commits in the public repo. Decided 2026-12-14. |

## Stack

**MVP**

| Area | Tools |
|---|---|
| Data processing (runs offline) | Python 3.13, DuckDB (+ spatial extension), Parquet, NYC Open Data API, LION, NYPD precinct boundaries, tippecanoe 2.79.0 (built locally into the Docker image `nycparking-tippecanoe:2.79.0`; no public image exists; Docker Desktop must be running). No Geosupport: matching by street codes reaches ~97% |
| Web app | TypeScript, Vite, MapLibre GL JS, Protomaps NYC basemap (PMTiles; its fonts and icons self-hosted in `web/public/basemap/`), plain CSS, plain SVG for the risk chart (no uPlot), NYC GeoSearch for address search, browser geolocation |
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

- [x] Connect GitHub: private repo `michael-y-ackerman/NYCParking`, pushed *(you)*.

### Next steps: getting it all online (in order, written 2026-12-13)

Each step says who does it. To start an agent, open a new terminal and run `cd C:\Users\michael\projects\NYCParking`, then the command shown, and tell it *"Do task X from the task board."* When an agent says it's finished, tell the main session *"merge task/x"*. At most 5 agents at once.

1. **You (about 10 minutes):**
   - [x] In Cloudflare, create an API token with *Cloudflare Pages: Edit* and *Workers R2 Storage: Edit*. Save it on GitHub as the repo secret `CLOUDFLARE_API_TOKEN` (repo → Settings → Secrets and variables → Actions), the same way as `SOCRATA_APP_TOKEN`.
   - [x] Decide how merged work reaches GitHub. Claude can't run `git push` (blocked in your settings). Either click **Sync** in VS Code after each merge, or tell Claude to allow pushing. Chose branch pushes, 2026-12-14.
2. **Start 5 agents at once.** None of these needs anything from you, so they can run before step 1 is done:
   - [x] C1, download only new tickets: `claude --worktree task-c1 --model sonnet`
   - [x] C2, pipeline works citywide: `claude --worktree task-c2 --model sonnet`
   - [x] W27, find a safer spot nearby (merged 2026-12-13): `claude --worktree task-w27 --model sonnet`
   - [x] W28, why this block is risky (merged 2026-12-13)
   - [x] W29, my car, sharing and reminders (merged 2026-12-13)
   - [x] R1, parking rules from DOT signs (merged 2026-12-13)
   - [ ] Next, as each finishes: H1 (site online, needs step 1's token), W30 (plan your parking), then W31 (design pass) once W30 is merged. All `--model sonnet` except W31: `--model opus`.
3. **Main session:** merge each one as it finishes. After H1 is merged and pushed, the site is live, and every push updates it.
4. **Start 2 agents:**
   - [ ] H2, processing on GitHub: `claude --worktree task-h2 --model sonnet`
   - [x] C3, lighter map files (merged 2026-12-14).
5. **You, before going public:**
   - [x] Optional: switch to GitHub's no-reply commit email (GitHub → Settings → Emails → "Keep my email addresses private", then `git config user.email` with the no-reply address). Your Gmail address is on all past commits and stays visible either way. Done 2026-12-14.
   - [x] Make the repo public (repo → Settings → General → Danger Zone → Change visibility). This gives unlimited free Actions minutes and bigger servers. Done 2026-12-14.
6. **Main session:** run the all-years download, free once the repo is public.
7. **Start 1 agent:**
   - [ ] C4, site shows all of NYC: `claude --worktree task-c4 --model sonnet`

### Task board

Each task is sized for one agent. **Ready** tasks can run at the same time. They touch different folders and build against the contracts.

**Priority:** P1 = on the critical path, do first. P2 = needed, but nothing waits on it. P3 = later.
**Scope:** MVP = needed before the Upper West Side launch. Nice = nice to have, the launch can go without it.
**Done** tasks move to HISTORY.md, so this board lists only open work. A ✓ in *Depends on* means that task is done.

**Running agents**
1. For each task, open a terminal and run:
   `cd C:\Users\michael\projects\NYCParking`, then `claude --worktree task-d1` (use the task's ID).
   If `--worktree` isn't available, just run `claude`; the agent will make its own worktree.
2. Tell it: *"Do task D1 from the task board."* It already knows the rules from CLAUDE.md.
3. When it finishes, it reports a branch name. In a main session (plain `claude` in the project folder), say *"merge task/d1"*. Merge one at a time. The main session reviews, merges, updates this board, and suggests what's next.

**Suggested first wave:** D1, G1, W1, W4. All four are done. After that, start Ready tasks by priority, P1 first.

**Stopped 2026-12-11 (usage limit hit):** two read-only reviews (pipeline and web: real defects, not style) stopped before reporting and still need running. The D2 download has stopped too (see its row; log: `data/d2-fetch.log`).

| ID | Task | Priority | Scope | Status | Depends on | Touches |
|---|---|---|---|---|---|---|
| D2 | **Download all UWS years** (E1 needs them for seasons and trends) FY2014–FY2027 with `fetch.py` (about an hour without an app token). | P1 | MVP | Waiting: the all-years download runs on GitHub (C1) once the repo is public (Next steps, step 6) | – | `data/raw/` only |
| X1 | **Deploy:** Cloudflare Pages for the site, R2 for map files (`nyc-basemap.pmtiles`, `risk.pmtiles`). R2 must serve them with Range requests and CORS for the site's origin; set `VITE_BASEMAP_URL` and `VITE_RISK_TILES_URL` in the Pages build settings (see `.env.example`). | P1 | MVP | Blocked: needs your Cloudflare account | GitHub | config only |
| X2 | **Data in the cloud:** store raw and processed Parquet in R2 (DuckDB reads it from there directly) and run the pipeline on a schedule in GitHub Actions, so no data has to live on a PC. Citywide, all years is roughly 3 GB. | P3 | Nice | Blocked: needs GitHub + Cloudflare | X1 | `pipeline/` config, `.github/workflows/` |
| W13 | **Trust text review:** review the About and notice wording in `web/src/ui/about/content.ts` (copy is in git history: `notes/W5.md`), click every credit link (the LION link is the likeliest to be broken), decide on a "not legal advice / not responsible for tickets" line, and whether to say the risk counts only agent visits that wrote a ticket (an agent checking your meter may come more often; M1). *(you, or an agent with your answers)* | P2 | MVP | Ready | W5 ✓ | `web/src/ui/about/content.ts` |
| M3 | **Model validation command:** `python -m nycparking.model --validate CUTOFF` fits on data before a date and reports log-loss and calibration after it, against simple baselines. Retune `K_CELL` and `HALF_LIFE_YEARS` once D2 has all years, and check whether a shorter half-life or a seasonal term helps. | P2 | MVP | Waiting | M1 ✓, D2 | `pipeline/nycparking/model.py`, tests |
| W18 | **Startup speed check:** after deploy (X1), rerun the slow-4G measurement (Lighthouse, mobile, on the live site), and decide on font preloads in `index.html`. Also consider cutting the weights the basemap loads (Regular, Medium, Italic: ~180 KB, ~1.1 s of first load). | P3 | Nice | Waiting | X1 | `web/index.html` |
| W20 | **"Rules suspended today":** generate `web/public/holidays.json` from `pipeline/nycparking/holidays.py` (new contract; format proposed in git history, `notes/M4.md`) and show "Street cleaning suspended today (holiday)" / "Meters off" in the spot panel and time bar for the chosen day. Risk numbers stay: hydrant, no-standing and double-parking rules are still enforced (ticketing on cleaning-only holidays runs at the usual rate; on major holidays at ~1/8). | P2 | MVP | Ready (decided 2026-12-14: yes, only for days known in advance; tell the user when a suspension applies) | M4 ✓ | `pipeline/nycparking/holidays.py` (export), `web/src/ui/` |
| M5 | **Separate street cleaning from other enforcement** in the risk output (e.g. `c_n` = street-cleaning share of `h_n`), so the app can lower risk on holidays and snow days. Risk contract change. *Likely replaced by M6 (v1 plan), which splits risk by rule.* | P3 | Nice | Waiting | M4 ✓, W20 | `pipeline/nycparking/model.py`, `schema.py`, `web/src/risk.ts` |
| M6 | **Risk model v1: patrol × rules** (v1 plan, step 2). Replace `h_n` with `p_n`, the chance an agent passes in hour n (from all of an agent's tickets, as now). Ship the block-face's rule calendar with it in compact form (a few time ranges per rule, not 168 numbers per rule, to keep tiles light). Risk contract change in `schema.py` and `risk.ts`. Rule confidence and patrol confidence combine into `conf`. Estimate patrol per rule state and pool thin blocks with blocks in the same state. Count an agent writing tickets for the same rule on the same street in the same hour as a likely pass (see "Rule-on vs rule-off checks"). | P1 | MVP | Waiting (model work paused until E1 reports) | R1 ✓, E1 | `pipeline/nycparking/model.py`, `schema.py`, `web/src/risk.ts` |
| W24 | **"How are you parking?" in the app** (v1 plan, step 3). `stayRisk` counts only the hours where you'd break a rule in force. The panel says "Legal here until Tue 11:00 (street cleaning)". A meter choice: I'll pay / I won't pay. The map's default assumption is set by the open issue below. Folds in W20 (suspended days) and most of W21. | P1 | MVP | Proposed | M6 | `web/src/risk.ts`, `web/src/ui/panel/`, `web/src/layers/` |
| M7 | **Patrol fill-in from agent routes.** Fill in passes on block-faces an agent must have walked between two tickets close together on the same street. Then blocks where nobody breaks a rule stop looking unpatrolled. Check with M3's held-out test. | P2 | Nice | Proposed | M6, M3 | `pipeline/nycparking/model.py`, tests |
| E1 | **Pattern exploration before more model work.** Find which factors best predict an agent being on a block in a given hour (from any ticket type; raw ticket counts mix agents and illegally parked cars). Candidates: hour, weekday, month, day of month, days around holidays, weather (NOAA Central Park), whether each rule is in force (R1), avenue vs side street, how commercial the block is (PLUTO land use), meters, schools, year trend, agent. Rank them by how much they improve predictions on a later period the fit didn't see, using a throwaway prediction model; not by raw correlation. Also check: end of month or quarter, sudden changes per block (and how often they happen), how regular agent routes are, how often double parking is ticketed during street cleaning, and when in a cleaning window tickets come. Output: a findings section for PROJECT.md (numbers plus a recommendation for M6), with the analysis script kept in `pipeline/`. | P1 | MVP | Waiting | D2 (years), R1 ✓ (rule state) | new `pipeline/nycparking/explore.py`, tests for anything reused |
| W26 | **"I got a ticket here" / "I see an agent here" buttons.** Needs a server (Cloudflare Workers + D1), which reopens the static-only decision, plus spam protection and a privacy-note update. Useless until there are users. Live agent sightings report a city worker's location in real time; decide on that deliberately. | P3 | Nice | Proposed (after launch) | X1 | new backend, `web/src/ui/`, `web/src/ui/about/content.ts` |
| W21 | **Colors for long stays:** with an 8–24 h stay most block-faces turn orange to dark red, so the map stops helping you choose between blocks. Look at 8/12/24 h on the real tiles with the user and decide: keep it (honest), add a legend note, or a color scale that depends on stay length. | P3 | Nice | Ready (decided 2026-12-14: keep the real colors; add a note to the key and to the spot panel when the stay is 8 h or longer) | W12 ✓ | `web/src/layers/`, `web/src/ui/legend/` |
| H1 | **Site online, automatic deploys** (see "Hosting and automation plan", phase H1). CI workflow on every push: lint, format check, tests and build for `web/` and `pipeline/`. Deploy workflow (wrangler, secret `CLOUDFLARE_API_TOKEN`, account ID in `R2_ACCOUNT_ID`): `main` → live site, other branches → preview URL, only after CI passes. Create the Pages project and a *separate public* R2 bucket for map files only (the data bucket stays private), with CORS for the site's origins and Range requests. Map files get versioned names. Build the basemap in a workflow (`pmtiles extract`, see CLAUDE.md), and upload the current UWS `risk.pmtiles` once (H2 replaces it). Upload `blockstats.pmtiles` (W28) too. Set `VITE_BASEMAP_URL` / `VITE_RISK_TILES_URL` / `VITE_BLOCKSTATS_URL`, and make `npm run dev` read from R2 by default. Replaces X1. | P1 | MVP | Ready (token saved 2026-12-14) | – | `.github/workflows/` (new files), `web/vite.config.ts`, `web/src/main.ts`, `.env.example` |
| H2 | **Processing on GitHub** (plan, phase H2). Workflow: read raw tickets from R2, build block-faces (LION) and run clean → match → model → tiles, upload `risk.pmtiles` and `blockstats.pmtiles` (W28, `nycparking.blockstats`) to the public bucket. Keep processed years in R2, so a finished year is processed once. Runs on pipeline changes to `main`, after a download, and weekly. Starts with the UWS; switching to citywide is C4. Replaces X2. | P1 | MVP | Waiting | H1, C1 ✓ | `.github/workflows/` (new file), small R2 helpers in `pipeline/` |
| C4 | **Site shows all of NYC.** Switch H2's processing to citywide. Replace "Upper West Side" in the About text and the no-data panel, and the start view. Check the coverage outline (W15). | P1 | MVP | Waiting | C2 ✓, C3 ✓, H2, all-years download | `web/src/`, `.github/workflows/` |
| W31 | **Design pass: make it look like a product.** Once W27–W30 are in: a name and visual identity, the color legend (W6), a short first-visit intro ("pick a spot, see your chance of a ticket"), dark mode, a desktop layout that uses the space, and consistent panels and controls. Screenshots before and after (`npm run e2e:screenshots`). | P2 | MVP | Ready | W27 ✓, W28 ✓, W29 ✓, W30 ✓ | `web/src/style.css`, `web/src/ui/**` CSS, `web/index.html` |
| W32 | **Citywide overview when zoomed out.** Below zoom 14 the map shows no curbs (C3), only a zoom-in button. Give zooms 11–13 something light to show, e.g. one color per street or neighborhood for the chosen hour, from a small separate file. Also check the walking circle on phones (it can reach past the screen). | P3 | Nice | Waiting | C4 | `pipeline/nycparking/tiles.py`, `web/src/layers/` |
| W34 | **Smoke test for the week view (W30):** open a spot, tap a grid cell and a best time, check the time bar and panel follow. | P3 | Nice | Ready | W30 ✓ | `web/e2e/` |
| W35 | **Divided streets' curbs at the real edges:** LION's center line for a divided street (Broadway, parts of Riverside Dr) has no width, so `blockfaces.py` uses 30 ft and draws both curbs beside the median. Take the outer width from the roadbed records (`RB_Layer` R). Also fixes the 2 remaining curb crossings. | P2 | MVP | Ready | W23 ✓ | `pipeline/nycparking/blockfaces.py`, tests |
| R3 | **Match signs independently of the map trim:** `rules.py` places signs along the trimmed curb line, so signs near corners and over ~90 ft from it drop out (W23 lost 14, about 13 curb rules, mostly Cathedral Pkwy to W 109th). Extend the line back to the block's corners before matching. Do after W35, which moves Broadway's curbs. | P3 | Nice | Waiting | W35 | `pipeline/nycparking/rules.py`, tests |
| W36 | **Map credits clip the "Got it" button:** above 640 px wide, on narrow windows (e.g. 640x360, 667x375), the open credits strip (bottom-right) draws over the bottom of the first-use notice and its button. The button can still be tapped. Predates W33. Raising the notice as on phones needs care: on short screens it could then cover the searched pin. | P3 | MVP | Ready | W33 ✓ | `web/src/ui/about/` |

**Things only you can do:** `gh auth login` (GitHub), NYC Open Data app token in `.env` (speeds up D2), Cloudflare account (X1).

### Open issues

Deferred questions and checks to come back to. Each one says why it matters and what would settle it. Once resolved, an item moves to HISTORY.md.

- [ ] **First weekly download, once the repo is public, downloads FY2026 and FY2027 citywide in full** (neither is in R2 yet). About 21M rows, ~2.5 h of job time. Expected. Before that, check the workflow by running it by hand (Actions → "Download parking tickets (citywide)" → Run workflow) with one small finished year. (C1)
- [ ] **`SETTLE_DAYS = 180` in `fetch.py` rests on one reload** (FY2026, 7 weeks after it ended). *Revisit around Sept 2027:* did FY2027 get reloaded, when, and did the rows change? If reloads come later than ~6 months after year end, raise it. (C1)
- [ ] **Raw files now have a `socrata_created_at` column** (the batch time; not a contract). Older raw files without it, like the UWS ones in `data/raw/`, get one full re-download the first time `fetch --update` runs on them. Harmless. (C1)
- [ ] **H1 and H2 workflows: use `actions/checkout@v5` and `actions/setup-python@v6`** (Node 20 is deprecated; C1 updated the download workflow). (C1)

- [ ] **Plain `npx vitest run` fails in `web/`.** It also picks up the Playwright files in `web/e2e/` and errors ("Playwright Test did not expect test.describe() to be called here"). `npm test` (which runs `vitest run --dir src`) passes, so nothing else is blocked. *Why it matters:* anyone or any agent who runs the bare command thinks the tests broke. *To settle:* exclude `e2e/` in the Vitest config (or make `npm test` the documented command); a one-line fix in `web/vite.config.ts` or `vitest.config`.
- [ ] **Hosting and automation plan awaits approval** (section above, 2026-12-13). Nothing in it is built yet. *To settle:* the owner approves it and adds `CLOUDFLARE_API_TOKEN`; then H1 starts.
- [ ] **Claude can't push to GitHub:** `git push` is blocked in this project's auto-mode settings, and every automatic step starts with a push. *To settle:* the owner pushes after each finished step, or allows Claude to push to `main` (or to branches only, with the owner merging).
- [ ] **v1 risk plan: direction agreed 2026-12-11.** Model work (M6) is paused until the pattern exploration (E1) reports. The M1 Decisions row ("risk = chance of an agent visit") gets replaced when M6 lands; *reason:* that number ignores whether the driver is parked legally.
- [ ] **What the map assumes by default (W24).** Recommended: you obey the posted rules you *can* obey (you pay meters up to the time limit and don't park in no-standing zones), and the color shows the risk from rules your stay runs into, e.g. street cleaning starting at hour 5 of an 8-hour stay. The alternative is "you don't pay the meter", which turns every metered block red in the daytime. *To settle:* your choice, before W24.
- [ ] **"More considerations" (v1 plan): agreed 2026-12-11.** Change detection, agent routes and the enforcement checks went into E1. Fine, tow and curb features went into W25. More ways of parking go into W24. Report buttons went into W26 (after launch). Still to decide: whether W24 shows "when the cleaning risk ends" (wait for E1's numbers).
- [ ] **Catch chance assumed ≈1** (v1 plan, part 3): an agent who passes tickets a car that's breaking the rule. That can't be measured from ticket data. *Revisit* after M6: compare tickets per pass across rules, and say in the About text (W13) that it's an assumption.

- [ ] **Rerun the pipeline once D2 finishes** (`clean`, `match`, `model`, `tiles`). The files in `data/processed/` were built before D3, so they still lack the late-June tickets. A year's last days of June are complete only when the next year is downloaded and cleaned too. Do it before M3 retunes the model.
- [ ] **A few real early tickets are still dropped:** ~60 in FY2026 are dated 32–41 days before July 1, past the 31-day window (`EARLY_DAYS` in `clean.py`). Too few to matter; widen it only if M3 shows a reason.
- [ ] **Even house numbers between LION's odd-only ranges next to parks** (~300 tickets a year, Riverside Dr). Currently unmatched. Small; fix if Riverside Dr results look thin. (`TODO(follow-up)` in `match.py`.)
- [ ] **Park paths show up as cross streets** on Central Park West ("Central Park Great Hill" at W 103rd, "Central Park Entrance W 106 St"), so the spot panel can name a footpath. Cosmetic. *To settle:* leave foot paths out of cross-street labels in `blockfaces.py`.
- [ ] **Block-face IDs may change with a new LION release** (they're built from LION segment IDs). Before switching `LION_RELEASE`, compare old and new IDs. (`TODO(follow-up)` in `schema.py`.)
- [ ] **The smoke test needs `data/tiles/risk.pmtiles`.** On a fresh clone or in CI the risk tiles 404 and the "no console errors" check fails. Fine on this PC. *To settle* when CI exists (X2): point the tests at `/?risk=sample` or build tiles first.
- [ ] **Not yet checked in a real browser:** the time bar recoloring the map, the spot panel (tap, search → panel), the About dialog, and "No data here yet" (search "Times Square": message + button; a spot in Central Park: "No street with data right here"). W10's smoke test now covers search → panel, tapping a block-face, Later, and About in a real (headless) Chrome; still worth one look by eye. W17 added tests for "No data here yet" (both messages) and "use my location".
- [ ] **Part-hour starts (contract change in `risk.ts`).** `startHour` is a whole hour, so at 2:45 PM with a 30-min stay `stayRisk` counts 2:00–2:30, and "now" at 2:40 counts the whole 2 PM hour. Matters only for short stays late in an hour. *To settle:* let `stayRisk` take a fractional start (e.g. `14.75`); propose with M1 or after.
- [ ] **Risk words and confidence wording in the panel are guesses** (<10% low, <30% some, <60% high, else very high; `web/src/ui/panel/format.ts`). Real numbers are on the map now (W7): at midday most UWS blocks are green, with a few orange and red. *Revisit* when looking at the app by eye.
- [ ] **Sessions sharing the main checkout can break each other's smoke test.** Rebuilding `data/tiles/risk.pmtiles` during a run gives "Wrong magic number for PMTiles archive", and two runs share `web/e2e/test-results/`. Seen once each on 2026-12-11 (the second cause is a guess); both runs passed afterwards. *To settle:* if it recurs, have `tiles.py` write to a temp file and rename it.
- [ ] **Street matching for searched addresses is by name** (`web/src/ui/panel/street.ts`). A spelling it doesn't cover ("Avenue of the Americas" vs "6 Ave") silently falls back to the nearest curb of any street. *Revisit* when going citywide; a street code from GeoSearch would be sturdier.
- [ ] **"Today" + an hour that has already passed** shows that weekday's hour (in effect next week). Harmless for a weekly model, but could confuse. *Revisit* if users find it odd.
- [ ] **Keep the privacy note true.** It says "no cookies, no analytics" and that locations never leave the browser. Update `PRIVACY` in `web/src/ui/about/content.ts` if Cloudflare Web Analytics, Sentry, or anything that sends a picked spot to a server is added. A test guards only `locate.ts`.
- [ ] **The covered area's name is written in two places:** `DISCLAIMER` in `web/src/ui/about/content.ts` and `COVERAGE_NAME` in `web/src/ui/panel/nodata.ts`. Update both when coverage grows beyond the Upper West Side.
- [ ] **Far-side curbs are undercounted** (precincts 18/22/26/28 file some of their tickets; we only download 20/24). They're marked low confidence. *To settle:* download those precincts' tickets for the boundary streets only, if the far sides matter.
- [ ] **Stay risk treats each hour as independent** (`stayRisk` in `risk.ts`). One agent often covers a block at the same time each week, so the true chance over a long stay may be a bit lower than shown. Fine for v0; *revisit* with M3's validation.
- [ ] **Snow suspensions can't be known in advance,** so the app overstates street-cleaning risk on snow days. *To settle:* a disclaimer line pointing to 311 / @NYCASP (W13), or M5.
- [ ] **Some street-cleaning tickets still can't be placed:** ~1,800/yr (odd street names, house numbers outside LION's ranges), ~200/yr at 200 and 220 Riverside Blvd (no known cleaning tickets to learn from), and side-less non-cleaning tickets (~100–340/yr). Small.

- [ ] **"Safer spot nearby" can suggest a curb where parking isn't allowed** (W27). v0 risk ignores the rules, so the list may point at a hydrant, bus stop or no-standing curb; it tells users to check the signs. *To settle:* R1's parking rules are now in (contract 6, not yet shipped to the web): leave those curbs out in `rankNearby` (`web/src/ui/nearby/rank.ts`, `TODO(follow-up)` there) and soften the note.
- [ ] **Low-confidence curbs can top the "safer spot" list** (W27). A "2%" with little history may just be unknown; the list only tags it "rough guess". *To settle:* look at how often conf-0 curbs come first on real data; if often, rank them lower or hide them.
- [ ] **On phones the "safer spot" list leaves a small map** (W27): the bottom sheet takes 60% of the screen, so the numbered pins share the top 40% with the search box and time bar. *For W31:* shrink the spot details while the list is shown, or let the sheet collapse.
- [ ] **"Safer spot" re-ranks from loaded tiles only** (W27). Changing the time re-ranks without moving the map; if the user panned far away, some nearby curbs may be missing until they pick a walk time again (which refits the map). Minor. *To settle:* refit on re-rank if anyone notices.
- [ ] **"Safer spot" pin placement and walking factor are approximate** (W27). Pins are nudged toward the curb by a fixed screen offset (N up, E right), and the walk uses a 1.3 grid factor, which is off near parks and the river. *Revisit* when going citywide or if users complain; a routed walk would fix the second.

- [ ] **Full citywide year not run yet (C2).** Only a 3-month, 4-precinct sample went through `match` and `model`. *Why it matters:* a full year is 10M+ tickets, so time and memory are estimates. *To settle:* run one full year on the GitHub runner (H2 / C4). If memory runs short, set `memory_limit` on the model's DuckDB connection; it can then spill to disk.
- [ ] **The city publishes tickets about 6 weeks late.** On 2026-12-13, FY2027 had almost no street-cleaning tickets after 2026-10-29. *Why it matters:* C1's overlap has to cover the lag, and the model's newest days look like a gap until they fill in (`drop_days` leaves them out). *To settle:* check C1's overlap against this once the weekly run has a few weeks of history.
- [ ] **Add 2028 holidays to `holidays.py`** when DOT publishes its 2028 calendar (late 2027, nyc.gov/html/dot/downloads/pdf/asp-calendar-2028.pdf). Until then the model warns for 2028 days.
- [ ] **`drop_days` can't tell empty months from gaps in a partial download** (when more than half of a weekday's days are missing, the median is zero). Only affects test samples; full and current years are fine.
- [ ] **Small unmatched groups.** Brooklyn's Fiske Pl and Polhemus Pl (their street codes aren't among the block-faces; check LION's feature type), and ~2% of precinct 46 (Bronx) tickets have no street code. *To settle:* only if the numbers matter for the map.
- [ ] **`blockfaces.py` builds the citywide GeoJSON in memory.** It ran in 191 s; peak memory wasn't measured. *To settle:* stream it like `model.py` if the GitHub runner struggles.

- [ ] **Signs and tickets disagree on some curbs** (R1): 68 curbs, mostly park sides with no cleaning sign in DOT's data. The ticket fallback only runs where a curb has no cleaning sign at all. *To settle:* M6 decides whether tickets outrank signs when `cleaning_in_window` is low.
- [ ] **Rule coverage along a curb is approximate** (R1): read from sign arrows, so two zones with the same text can be measured as one long one. "Meters are not in effect above times" riders aren't modeled either (no one may park then anyway). *Revisit* if curbs get split by sign position.
- [ ] **DOT sign data changes often** (R1). *To settle:* H2's processing workflow runs `python -m nycparking.rules --refresh` monthly.
- [ ] **Rules not yet checked outside the UWS** (R1): downloads are per borough and signs match by street name and side. *To settle:* check match rates on a sample from each borough before C4.
- [ ] **Publish the ticket-history tiles** (W28): upload `blockstats.pmtiles` and set `VITE_BLOCKSTATS_URL` (H1/H2). Until then a live build shows no history section. The smoke test also needs the local file.
- [ ] **Expected cost ignores the time of day** (W28): it uses the curb's average fine. *Revisit* with the v1 model.
- [ ] **Recheck DOF fines once a year** (dataset `ncbg-6agr`, `fines.py`).
- [ ] **Try "My car" on a real phone** (W29): install to home screen, the calendar download on iPhone, the share sheet. Headless Chrome can't test these. *(you, once the site is live)*
- [ ] **The 10% "risky hour" is a guess** (W29, `web/src/ui/mycar/timing.ts`). *To settle:* check a few real curbs against cleaning and meter hours. The card could also say until when the risk stays up.
- [ ] **For the design pass (W31):** the car card takes about a fifth of a phone screen, and the app icon is a placeholder.
- [ ] **Service worker keeps every old file** until `VERSION` in `web/public/sw.js` is bumped (W29). Fine at today's size.

**Map look (after the risk layer exists)**
- [ ] **Selected-street outline ignores the curb shift.** The blue outline for a tapped street (`web/src/ui/panel/highlight.ts`) needs `"line-offset": RISK_LINE_OFFSET` (exported from `riskLayer.ts`), or it sits about 1 px off around zoom 14.5. Outside W11's folders, so not done. *To settle:* a yes to making the one-line change.
- [ ] Hide areas outside NYC (mostly New Jersey) with a mask that fades everything outside the city border. **P3 · Nice**
- [ ] **C3's risk format (contract 2) is merged but nobody has reviewed it.** `schema.py` packs the 168 hours into one string `h` (`schema.pack_hourly`), and the risk tiles stop at zoom 14. *Why it matters:* M6 and W30 build on this format. *To settle:* the owner reads the C3 Decisions row and says whether to keep it, and whether M6 should pack `p_n` the same way (C3 recommends it).
- [ ] **C3 edited files outside its folders** (needed for the zoom-14 change): `web/src/ui/panel/chart.ts`, `web/src/ui/mycar/car.ts`, `web/src/ui/nearby/nearby.ts`, `web/src/ui/panel/panel.ts`, `web/src/main.ts`, and the browser smoke test. *To settle:* say if any should be reverted; otherwise nothing to do.
- [ ] **The production-build check uses a fixed port (5299).** Parallel worktrees can collide on it (seen in W22). *To settle:* read the port from an env var (or pick a free one) in `web/playwright.config.ts`.
- [ ] **Check the dataset catalog in Sept 2027 (C5).** Did FY2027 move to a new dataset, and did FY2028 appear under the same name pattern? If the catalog is briefly missing a year, only that year's job fails (C6), and nothing is lost: the next good run catches up. *Revisit* Sept 2027, together with `SETTLE_DAYS` (above).
- [ ] **School-day rules need the app to apply the school calendar (R2, with W24).** The rules data marks school-zone rules as in force on every school weekday, so until W24 uses `school_calendar.school_day`, the app shows school zones as banned all summer. *To settle:* part of W24.
- [ ] **Confirm the school-day decision (R2).** School-day rules apply on DOE staff-only days; summer counts as off. Sept 8–9, 2026 are assumed to be staff days, since the 2026-27 calendar doesn't list them. *To settle:* the owner checks the Decisions row for school-day rules.
- [ ] **The school calendar ends in August 2027 (R2).** Add the 2027–28 calendar to `school_calendar.py` by August 2027; after 2027-08-31 every weekday counts again (safe, but wrong on breaks). Older school years (before July 2025) aren't covered; add them if E1 or M6 needs them. Private-school signs and summer programs aren't modeled.
- [ ] **The map key sits under the phone spot panel (W6).** While the bottom sheet is open it covers the key; the panel shows the percentage and a word, so it's acceptable for now. The browser smoke test doesn't check the key. *Revisit* in W31 (design pass).
- [ ] **Now → Later can clip the pin on very short phones (W22).** Switching to Later with the spot panel open adds a row to the time bar, which on a phone of about 320×568 may cover the pin. The map isn't re-panned on purpose, so a time change never moves a map the user has arranged. *Revisit* if it bothers anyone.
- [ ] **Publish `curb.pmtiles` and set `VITE_CURB_TILES_URL` (W25, with H1/H2).** H2's workflow must run `rules` then `curb`. Without the file, a live build shows no curb section, and the smoke test needs it too.
- [ ] **Rerun `python -m nycparking.curb` after block-faces are rebuilt** (W23 moved the curb lines). Check the local `curb.pmtiles` is newer than the last block-face rebuild.
- [ ] **Hydrants and bus stops more than 60 ft from every curb aren't assigned** (they're still drawn, W25). Some may be real on wide drives like Riverside Dr. *To settle:* check by eye there; widen the snap distance if so.
- [ ] **Expected cost uses the same stay chance for every rule** (W25), including hours outside the rule (e.g. a meter at night). *To settle:* revisit with W24 / M6, which know when each rule is in force.
- [ ] **"Move your car by" thresholds are guesses** (W30, `riskRise` in `risk.ts`, and the 30-minute head start in `week.ts`). *To settle:* try them on real curbs, along with the risk words.
- [ ] **"Move your car by" ignores holidays and suspensions** (W30). *To settle:* W20 should hide or reword it on suspended days, along with the best times.
- [ ] **With "now", the big percentage counts the current hour as a whole hour** and ignores the minutes already gone (W30). "Move your car by" does count them, so late in an hour it can name a climb just past the hours the percentage covers. *Revisit* if users notice.
- [ ] **Long stays can be bad at every arrival time** (W30; e.g. 85% is the "best" 24-hour stay on W 79th St). The numbers are right, but the panel could say "no good time" above some level. *To settle:* W31's design pass.
- [ ] **The spot panel is getting long** (chart, best times, week grid, history; W30). The 12-hour chart partly repeats the grid, and the week-grid cells are small on phones (about 13 × 20 px), so a tap can land an hour off. *To settle:* W31 decides the order and what folds away.
- [ ] **Parks and big open areas say "No data here yet"** (W15). Anywhere over 60 m from a curb with data is outside, including the inside of Riverside Park. *To settle:* C4's wording for that message should read well inside a big park.
- [ ] **The citywide coverage outline is unmeasured** (W15). Build time, file size and the 20-ha hole threshold (airports, rail yards) were only tried on the UWS. *To settle:* check on the first citywide build; raise `OUTLINE_SIMPLIFY_FT` if the file is large.
- [ ] **`COVERAGE_RADIUS_M` (`schema.py`) repeats `PICK_RADIUS_M` (`panel.ts`)** (W15). Change them together, or share one constant.
- [ ] **"Safer spot" (W27) still ignores rules** (W25). The curb tiles now carry the rules, so `rankNearby` could use them. *To settle:* a later task.
- [ ] **Curb badges are dense on desktop at zoom 16.5–17** (W25). *To settle:* W31's design pass: a later zoom, or signposts only from 17.5.
- [ ] **Before citywide (C4): `curbs.geojson` is built in memory, and sign and meter matching is unchecked outside the UWS** (W25, same as R1).
- [ ] **Browser test can fail if tiles are rebuilt during a run** (W33): the shared `data/tiles/` file gets rewritten mid-run ("Wrong magic number for PMTiles archive"). Rerun to confirm; see the open issue about sessions sharing a checkout.
