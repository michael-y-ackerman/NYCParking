# NYC Parking Ticket Risk Map

A web map showing how likely you are to get a parking ticket at a given spot and time in New York City. Pick a spot, choose a time, and see your risk as a percentage with a confidence level.

**Status:** early development. The pilot covers the Upper West Side.

> Results are estimates based on past ticketing patterns, not guarantees. Always check posted signs.

## How it works

1. **Offline processing (`pipeline/`, Python + DuckDB).** Downloads NYC parking ticket records, places them on the map, and precomputes risk for every block and hour of the week.
2. **Web map (`web/`, TypeScript + MapLibre).** A static site that loads the precomputed results, so lookups are instant. Hosted on Cloudflare.

## Setup

Requirements: Python 3.13+, Node 20+.

```
# Data pipeline
cd pipeline
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"   # on macOS/Linux: .venv/bin/python

# Web app
cd web
npm install
npm run dev
```

Copy `.env.example` to `.env` to add optional settings, such as an NYC Open Data app token.

## Data sources

- [NYC Open Data](https://opendata.cityofnewyork.us/): Parking Violations Issued (fiscal years 2014–present)
- NYC DOT parking regulations
- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
