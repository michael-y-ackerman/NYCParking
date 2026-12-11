// Risk data contract, mirroring pipeline/nycparking/schema.py (RISK_*).
// Change the contract there first, then here, in the same change.

/** Vector-tile source layer holding block-faces (production PMTiles). */
export const RISK_SOURCE_LAYER = "blockfaces";

/** Fake data in the contract's format, for development (GeoJSON). */
export const RISK_SAMPLE_URL = "/sample/risk-sample.geojson";

export const HOURS_PER_WEEK = 168;

/** 0 = low, 1 = medium, 2 = high. */
export type Confidence = 0 | 1 | 2;

/** Properties of one block-face feature. Also has h0 ... h167 (see hourKey). */
export interface BlockFaceProps {
  id: string;
  street: string;
  from_street: string;
  to_street: string;
  side: "N" | "S" | "E" | "W";
  conf: Confidence;
  [hourly: `h${number}`]: number;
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

export function hourKey(index: number): `h${number}` {
  return `h${((index % HOURS_PER_WEEK) + HOURS_PER_WEEK) % HOURS_PER_WEEK}`;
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
    const p = props[hourKey(i)] ?? 0;
    safe *= Math.pow(1 - p, fraction);
    remaining -= fraction;
  }
  return 1 - safe;
}
