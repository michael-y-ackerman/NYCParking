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
| **Drop license plate and vehicle fields** at download | Not needed, and keeping them is a privacy liability. |

## Stack

**MVP**

| Area | Tools |
|---|---|
| Data processing (runs offline) | Python 3.13, DuckDB, Parquet, NYC Open Data API, Geosupport, LION, tippecanoe (via Docker) |
| Web app | TypeScript, Vite, MapLibre GL JS, Protomaps NYC basemap (PMTiles), plain CSS, uPlot or SVG for the risk chart, NYC GeoSearch for address search, browser geolocation |
| Hosting | Cloudflare Pages, Cloudflare R2, private GitHub repo |
| Code quality | Ruff (Python), ESLint + Prettier (TypeScript), pytest, Vitest |
| Launch must-haves | Estimate disclaimer, OpenStreetMap + NYC Open Data credits, short privacy note |

**Later:** custom domain, scheduled data refresh (GitHub Actions), DOT sign rules ("legal here until 11am"), Cloudflare Web Analytics, Sentry error tracking, React or Svelte, installable phone app (PWA), Cloudflare Workers and D1 (only if we need server logic or user accounts), notifications, citywide coverage, SEO, accessibility audit, translations.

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

- [x] Set up the codebase (docs, Python and web skeletons)
- [ ] Connect GitHub: run `gh auth login`, add or create the private repo, push
- [x] Show the NYC-only basemap in the browser
- [ ] Find the ticket dataset IDs through the NYC Open Data catalog
- [ ] Download a UWS sample (precincts 20 and 24, one recent and one older year) to Parquet
- [ ] Profile the data and record findings here
- [ ] Next: install Geosupport, geocoding, block-faces, risk model, map tiles, deploy

**Map look (after the risk layer exists / post-MVP)**
- [ ] Customize the basemap style: likely a muted theme (grayscale or soft light) with fewer place icons, so the risk colors stand out. Colors, labels, icons and fonts are all adjustable, and Maputnik is a visual editor for this.
- [ ] Hide areas outside NYC (mostly New Jersey) with a mask that fades everything outside the city border.
- [ ] Self-host the map fonts and icons (currently loaded from Protomaps' public site).
