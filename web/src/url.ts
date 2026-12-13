// The view in the page address (W29), so a link or bookmark reopens the same spot, time and
// stay. Kept free of the DOM so it can be unit-tested.
//
//   ?spot=40.78712,-73.97541&street=Amsterdam+Ave&start=38&stay=2
//
// spot   lat,lng of the picked curb (5 decimals, about 1 m)
// street the curb's street, so the link reopens that street's curb rather than a cross street's
// start  hour-of-week the stay starts (0 = Monday 00:00 NYC time); absent = "now"
// stay   stay length in hours; absent = the default
//
// Other parameters (e.g. ?risk=sample) are kept as they are.

import { HOURS_PER_WEEK } from "./risk";

export interface SpotInUrl {
  lat: number;
  lng: number;
  street?: string;
}

export interface ViewInUrl {
  spot?: SpotInUrl;
  /** Hour-of-week, or "now". */
  start: number | "now";
  /** Stay length in hours, if the address gives one. */
  stay?: number;
}

const KEYS = ["spot", "street", "start", "stay"] as const;

/** Loose box around NYC; a spot outside it is ignored rather than flying the map away. */
const LAT_RANGE = [40.4, 41.0];
const LNG_RANGE = [-74.3, -73.6];

/** Longest stay a link may ask for (one week, the model's range). */
const MAX_STAY_HOURS = HOURS_PER_WEEK;

/** The view a page address asks for. Bad or missing values fall back to "nothing set". */
export function readView(search: string): ViewInUrl {
  const params = new URLSearchParams(search);
  const view: ViewInUrl = { start: "now" };

  const spot = params.get("spot")?.split(",").map(Number);
  if (
    spot?.length === 2 &&
    inRange(spot[0], LAT_RANGE) &&
    inRange(spot[1], LNG_RANGE)
  ) {
    view.spot = { lat: spot[0], lng: spot[1] };
    const street = params.get("street")?.trim();
    if (street) view.spot.street = street.slice(0, 80);
  }

  const start = params.get("start");
  if (start !== null && /^\d{1,3}$/.test(start)) {
    const hour = Number(start);
    if (hour < HOURS_PER_WEEK) view.start = hour;
  }

  const stay = Number(params.get("stay") ?? NaN);
  if (Number.isFinite(stay) && stay > 0 && stay <= MAX_STAY_HOURS) {
    view.stay = stay;
  }
  return view;
}

/**
 * A page address's query string with the view written in, keeping other parameters.
 * Returns "" or "?..." (ready for history.replaceState).
 */
export function writeView(search: string, view: ViewInUrl): string {
  const params = new URLSearchParams(search);
  for (const key of KEYS) params.delete(key);
  if (view.spot) {
    params.set(
      "spot",
      `${view.spot.lat.toFixed(5)},${view.spot.lng.toFixed(5)}`,
    );
    if (view.spot.street) params.set("street", view.spot.street);
  }
  if (view.start !== "now") params.set("start", String(view.start));
  if (view.stay !== undefined) params.set("stay", String(view.stay));
  const text = params.toString();
  return text ? `?${text}` : "";
}

function inRange(n: number, [min, max]: number[]): boolean {
  return Number.isFinite(n) && n >= min && n <= max;
}
