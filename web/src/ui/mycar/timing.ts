// Time math for the parked car (W29), free of the DOM so it can be unit-tested.
// Works on real clock times (Date), converted to hour-of-week (NYC time) per hour.

import { HOURS_PER_WEEK, hourOfWeek } from "../../risk";

const HOUR_MS = 3_600_000;

/**
 * An hour counts as "risky" when its chance of a ticket-writing visit is at least this.
 * First guess, like the panel's risk words (format.ts): about 1 in 10 for that one hour.
 * TODO(follow-up): check against the real tiles which hours this flags (W29 notes).
 */
export const RISKY_HOUR = 0.1;

/** Longest parked time we add up, so a forgotten car never loops for long. */
const MAX_PARKED_MS = 30 * 24 * HOUR_MS;

/** Start of the clock hour containing `t`. NYC's UTC offsets are whole hours, so UTC works. */
export function startOfHour(t: number): number {
  return Math.floor(t / HOUR_MS) * HOUR_MS;
}

/**
 * Chance of at least one ticket-writing visit between two times, from 168 hourly chances
 * (index = hour-of-week). Partial hours count by the fraction stayed, as in stayRisk.
 */
export function riskBetween(
  hourly: readonly number[],
  from: Date,
  to: Date,
): number {
  const end = Math.min(to.getTime(), from.getTime() + MAX_PARKED_MS);
  let safe = 1;
  for (let t = from.getTime(); t < end;) {
    const next = Math.min(end, startOfHour(t) + HOUR_MS);
    const p = hourly[hourOfWeek(new Date(t))] ?? 0;
    safe *= Math.pow(1 - p, (next - t) / HOUR_MS);
    t = next;
  }
  return 1 - safe;
}

export type RiskAhead =
  /** The current hour is already risky. */
  | { kind: "now" }
  /** The next risky hour starts at this time. */
  | { kind: "at"; at: Date }
  /** No risky hour in the coming week. */
  | { kind: "none" };

/** When the risk next reaches RISKY_HOUR, looking up to a week ahead. */
export function nextRiskyHour(
  hourly: readonly number[],
  now: Date,
  threshold = RISKY_HOUR,
): RiskAhead {
  if ((hourly[hourOfWeek(now)] ?? 0) >= threshold) return { kind: "now" };
  const hour = startOfHour(now.getTime());
  for (let i = 1; i <= HOURS_PER_WEEK; i++) {
    const at = new Date(hour + i * HOUR_MS);
    if ((hourly[hourOfWeek(at)] ?? 0) >= threshold) return { kind: "at", at };
  }
  return { kind: "none" };
}

const NYC = "America/New_York";

const dayKey = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: NYC }).format(d);

/** "9:05 AM" in NYC time; "9 AM" on the hour. */
export function formatClockTime(d: Date): string {
  const minutes = new Intl.DateTimeFormat("en-US", {
    timeZone: NYC,
    minute: "numeric",
  }).format(d);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: NYC,
    hour: "numeric",
    minute: Number(minutes) === 0 ? undefined : "2-digit",
  }).format(d);
}

/** "8 AM" today, "tomorrow 8 AM", or "Tue 8 AM", in NYC time. */
export function formatWhen(at: Date, now: Date): string {
  const time = formatClockTime(at);
  if (dayKey(at) === dayKey(now)) return time;
  if (dayKey(at) === dayKey(new Date(now.getTime() + 24 * HOUR_MS))) {
    return `tomorrow ${time}`;
  }
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: NYC,
    weekday: "short",
  }).format(at);
  return `${day} ${time}`;
}
