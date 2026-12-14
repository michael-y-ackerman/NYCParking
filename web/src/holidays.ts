// Parking holidays (W20), mirroring pipeline/nycparking/schema.py (HOLIDAYS_FILE,
// contract 9). Change the contract there first, then here, in the same change.
// Only days DOT announces in advance; snow suspensions can't be known.

import { HOURS_PER_WEEK, hourOfWeek } from "./risk";

export const HOLIDAYS_URL = "/holidays.json";

export interface Holiday {
  name: string;
  /** A major legal holiday: meters are off too, not just street cleaning. */
  meters: boolean;
}

/** Holidays by NYC date, "YYYY-MM-DD". */
export type Holidays = Readonly<Record<string, Holiday>>;

/** A holiday on one date. */
export interface Suspension extends Holiday {
  date: string;
}

let loaded: Holidays = {};
let loading: Promise<Holidays> | null = null;

/** The holidays if loadHolidays() has finished, else none. */
export function getHolidays(): Holidays {
  return loaded;
}

/** Fetch the holiday file once. If it can't be had, there are no holiday messages. */
export function loadHolidays(): Promise<Holidays> {
  loading ??= fetch(HOLIDAYS_URL)
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      loaded = (await response.json()) as Holidays;
      return loaded;
    })
    .catch((error: unknown) => {
      console.warn("No holiday calendar:", error);
      loading = null;
      return loaded;
    });
  return loading;
}

/** The NYC calendar date at a moment, "YYYY-MM-DD". */
export function nycDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
  }).format(at);
}

function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * The date of the hour `after` hours past `startHour` (an hour-of-week). The start is on
 * the first such weekday from today, as the time bar's day menu has it.
 */
export function dateOfHour(now: Date, startHour: number, after = 0): string {
  const today = Math.floor(hourOfWeek(now) / 24);
  const ahead = (Math.floor(startHour / 24) - today + 7) % 7;
  const days = ahead + Math.floor(((startHour % 24) + after) / 24);
  return addDays(nycDate(now), days);
}

/** The holidays on the dates a stay touches, in order. */
export function suspensionsDuring(
  holidays: Holidays,
  now: Date,
  startHour: number,
  hours: number,
): Suspension[] {
  const end = (startHour % 24) + Math.min(Math.max(hours, 0), HOURS_PER_WEEK);
  // A stay ending at midnight doesn't reach the next day.
  const days = Math.max(1, Math.ceil(end / 24));
  const first = dateOfHour(now, startHour);
  return Array.from({ length: days }, (_, i) => addDays(first, i)).flatMap(
    (date) => (holidays[date] ? [{ date, ...holidays[date] }] : []),
  );
}

/** "Fri, Dec 25". */
export function formatDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(`${date}T00:00:00Z`));
}

/** "Street cleaning suspended today (Christmas Day). Meters off." */
export function suspensionText(suspension: Suspension, now: Date): string {
  const today = nycDate(now);
  const { date, name, meters } = suspension;
  const day =
    date === today
      ? "today"
      : date === addDays(today, 1)
        ? "tomorrow"
        : `on ${formatDate(date)}`;
  const off = meters ? " Meters off." : "";
  return `Street cleaning suspended ${day} (${name}).${off}`;
}
