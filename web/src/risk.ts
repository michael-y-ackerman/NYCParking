// Risk data contract, mirroring pipeline/nycparking/schema.py (RISK_*).
// Change the contract there first, then here, in the same change.

/** Vector-tile source layer holding block-faces (production PMTiles). */
export const RISK_SOURCE_LAYER = "blockfaces";

/**
 * The tiles hold block-faces at this zoom only (schema.RISK_TILE_ZOOM): the map stretches
 * them when zoomed in further and draws no curbs when zoomed out past it.
 */
export const RISK_MIN_ZOOM = 14;

/** Fake data in the contract's format, for development (GeoJSON). */
export const RISK_SAMPLE_URL = "/sample/risk-sample.geojson";

export const HOURS_PER_WEEK = 168;

/** 0 = low, 1 = medium, 2 = high. */
export type Confidence = 0 | 1 | 2;

/**
 * One character per hour in `h`: character i stands for the probability
 * (i / RISK_LEVEL_MAX) ** 2. Printable ASCII from "#" to "~" without the backslash
 * (schema.RISK_LEVEL_CHARS). The square scale keeps small values apart.
 */
export const RISK_LEVEL_CHARS = Array.from(
  { length: 0x7e - 0x23 + 1 },
  (_, i) => String.fromCharCode(0x23 + i),
)
  .filter((c) => c !== "\\")
  .join("");
export const RISK_LEVEL_MAX = RISK_LEVEL_CHARS.length - 1; // 90

/** Properties of one block-face feature. */
export interface BlockFaceProps {
  id: string;
  street: string;
  /** Null (or absent in map tiles) at a dead end. */
  from_street: string | null;
  to_street: string | null;
  side: "N" | "S" | "E" | "W";
  conf: Confidence;
  /**
   * 168 characters, one per hour of the week: the chance of at least one ticket-writing
   * agent visit in that hour (agents who write nothing are invisible). Read it with
   * hourlyRisk().
   */
  h: string;
}

/** Hour-of-week index for a NYC local time: 0 = Monday 00:00 ... 167 = Sunday 23:00. */
export function hourOfWeek(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(date);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(
    weekday,
  );
  return day * 24 + hour;
}

/** An hour index wrapped into 0 ... 167 (168 = next Monday 00:00 = 0). */
export function wrapHour(index: number): number {
  return ((index % HOURS_PER_WEEK) + HOURS_PER_WEEK) % HOURS_PER_WEEK;
}

/**
 * The chance (0–1) of an agent visit in hour `index` of the week (wrapped past Sunday
 * night). 0 if the hour is missing or not a risk level.
 */
export function hourlyRisk(
  props: Pick<BlockFaceProps, "h">,
  index: number,
): number {
  const char = String(props.h ?? "").charAt(wrapHour(index));
  const level = char ? RISK_LEVEL_CHARS.indexOf(char) : -1;
  return level < 0 ? 0 : (level / RISK_LEVEL_MAX) ** 2;
}

/** 168 probabilities (0–1) → the packed `h` string (as schema.pack_hourly; for tests). */
export function packHourly(values: readonly number[]): string {
  return Array.from({ length: HOURS_PER_WEEK }, (_, i) => {
    const p = Math.min(Math.max(Number(values[i]) || 0, 0), 1);
    return RISK_LEVEL_CHARS[Math.round(Math.sqrt(p) * RISK_LEVEL_MAX)];
  }).join("");
}

/**
 * Chance of at least one agent visit during a stay, from hourly probabilities.
 * P = 1 - product of (1 - p) over the hours, with partial hours weighted by the
 * fraction of the hour stayed.
 *
 * @param startHour hour-of-week index where the stay begins
 * @param hours length of the stay in hours (may be fractional; capped at one week)
 */
export function stayRisk(
  props: BlockFaceProps,
  startHour: number,
  hours: number,
): number {
  let remaining = Math.min(Math.max(hours, 0), HOURS_PER_WEEK);
  let safe = 1;
  for (let i = startHour; remaining > 0; i++) {
    const fraction = Math.min(remaining, 1);
    const p = hourlyRisk(props, i);
    safe *= Math.pow(1 - p, fraction);
    remaining -= fraction;
  }
  return 1 - safe;
}

/** A run of consecutive arrival hours that all give about the lowest chance. */
export interface StartWindow {
  /** Hour-of-week of the first and last arrival hour in the run (both included). */
  first: number;
  last: number;
  /** The chance for a stay starting at `first`. */
  risk: number;
}

/** Arrival times within this much of the lowest chance count as just as good. */
export const BEST_TOLERANCE = 0.01;

/**
 * The best times to arrive among `count` arrival hours from `from`, for a stay of `hours`.
 * Returns the soonest run of arrival hours within BEST_TOLERANCE of the lowest chance, and
 * whether every hour searched is that good (`flat`: the time hardly matters).
 */
export function bestStart(
  props: BlockFaceProps,
  from: number,
  count: number,
  hours: number,
): { window: StartWindow; flat: boolean } {
  const risks = Array.from({ length: Math.max(1, count) }, (_, i) =>
    stayRisk(props, wrapHour(from + i), hours),
  );
  const limit = Math.min(...risks) + BEST_TOLERANCE;
  const first = risks.findIndex((r) => r <= limit);
  let last = first;
  while (last + 1 < risks.length && risks[last + 1] <= limit) last++;
  return {
    window: {
      first: wrapHour(from + first),
      last: wrapHour(from + last),
      risk: risks[first],
    },
    flat: risks.every((r) => r <= limit),
  };
}

/** An hourly chance at or above this is worth moving the car for (the panel's "Some risk"). */
export const RISE_MIN = 0.1;
/** From an already risky hour, only a chance this high and twice as big counts as a climb. */
export const RISE_HIGH = 0.2;

/**
 * The first hour of a stay where ticketing climbs: from quiet to RISE_MIN or more, or to
 * at least RISE_HIGH and twice anything earlier in the stay. Null if it never does. The
 * arrival hour itself is never a climb (the stay's overall chance already shows it).
 *
 * @param startHour hour-of-week index of the arrival hour
 * @param hours length of the stay
 * @param offset how far into the arrival hour the stay begins (0 to 1), for "now"
 * @returns hours after `startHour` (1 = the next hour), or null
 */
export function riskRise(
  props: Pick<BlockFaceProps, "h">,
  startHour: number,
  hours: number,
  offset = 0,
): number | null {
  const end = offset + Math.min(Math.max(hours, 0), HOURS_PER_WEEK);
  let before = hourlyRisk(props, startHour);
  for (let i = 1; i < end; i++) {
    const p = hourlyRisk(props, startHour + i);
    const fromQuiet = before < RISE_MIN && p >= RISE_MIN;
    if (fromQuiet || (p >= RISE_HIGH && p >= 2 * before)) return i;
    before = Math.max(before, p);
  }
  return null;
}
