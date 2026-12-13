// Time-selection logic for the time controls, kept free of the DOM so it can be unit-tested.
// Times are hour-of-week indexes in NYC time (0 = Monday 00:00 ... 167 = Sunday 23:00), the
// convention from ../../risk.ts.

import { HOURS_PER_WEEK, hourOfWeek } from "../../risk";

/** "now" follows the clock; "later" is a day and hour the user picked. */
export type TimeMode = "now" | "later";

/** What the user is asking about. This is the API the spot panel (W3) reads. */
export interface TimeSelection {
  mode: TimeMode;
  /** Hour-of-week (NYC time) the stay starts in. Always a whole number 0–167. */
  startHour: number;
  /** Length of the stay in hours (may be fractional, e.g. 0.5). */
  stayHours: number;
}

/** Stay lengths offered, in hours. The model is hourly, so shorter than 15 min isn't useful. */
export const STAY_OPTIONS: readonly number[] = [
  0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 24,
];

export const DEFAULT_STAY_HOURS = 1;

/** The offered stay length closest to `hours` (the shorter one on a tie). */
export function nearestStay(hours: number): number {
  let best = STAY_OPTIONS[0];
  for (const option of STAY_OPTIONS) {
    if (Math.abs(option - hours) < Math.abs(best - hours)) best = option;
  }
  return best;
}

const DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const wrap = (hour: number): number =>
  ((hour % HOURS_PER_WEEK) + HOURS_PER_WEEK) % HOURS_PER_WEEK;

/** "12 AM", "9 AM", "12 PM", "5 PM" for an hour of the day (0–23). */
export function formatHourOfDay(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve} ${h < 12 ? "AM" : "PM"}`;
}

/** "Thu 2 PM" for an hour-of-week. */
export function formatHourOfWeek(hour: number): string {
  const h = wrap(hour);
  const day = DAY_NAMES[Math.floor(h / 24)].slice(0, 3);
  return `${day} ${formatHourOfDay(h % 24)}`;
}

/** "15 min", "30 min", "1 hr", "2 hrs", "1 day". */
export function formatStay(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours === 24) return "1 day";
  return hours === 1 ? "1 hr" : `${hours} hrs`;
}

export interface DayOption {
  /** 0 = Monday ... 6 = Sunday. */
  day: number;
  /** "Today", "Tomorrow", then weekday names. */
  label: string;
}

/** The next seven days starting with NYC "today", for the day picker. */
export function dayOptions(nowHour: number): DayOption[] {
  const today = Math.floor(wrap(nowHour) / 24);
  return Array.from({ length: 7 }, (_, i) => {
    const day = (today + i) % 7;
    const label = i === 0 ? "Today" : i === 1 ? "Tomorrow" : DAY_NAMES[day];
    return { day, label };
  });
}

/**
 * Holds the user's choices and turns them into a TimeSelection. The clock is passed in, so
 * tests can fix the time. "Right now" always means NYC time, whatever the device's timezone.
 */
export class TimeState {
  mode: TimeMode = "now";
  /** Picked day (0 = Monday) and hour of day, used in "later" mode. */
  laterDay: number;
  laterHour: number;
  stayHours = DEFAULT_STAY_HOURS;

  private readonly clock: () => Date;

  constructor(clock: () => Date = () => new Date()) {
    this.clock = clock;
    // Until the user picks, "later" means the start of the next hour.
    const next = wrap(this.nowHour() + 1);
    this.laterDay = Math.floor(next / 24);
    this.laterHour = next % 24;
  }

  /** The current NYC hour-of-week. */
  nowHour(): number {
    return hourOfWeek(this.clock());
  }

  selection(): TimeSelection {
    const startHour =
      this.mode === "now"
        ? this.nowHour()
        : wrap(this.laterDay * 24 + this.laterHour);
    return { mode: this.mode, startHour, stayHours: this.stayHours };
  }
}

/** True if two selections would show different results. */
export function selectionChanged(a: TimeSelection, b: TimeSelection): boolean {
  return (
    a.mode !== b.mode ||
    a.startHour !== b.startHour ||
    a.stayHours !== b.stayHours
  );
}
