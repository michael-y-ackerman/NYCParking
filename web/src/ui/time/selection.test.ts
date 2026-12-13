import { describe, expect, it } from "vitest";
import {
  dayOptions,
  DEFAULT_STAY_HOURS,
  formatHourOfDay,
  formatHourOfWeek,
  formatStay,
  nearestStay,
  selectionChanged,
  TimeState,
} from "./selection";

// Thursday 2026-12-10 14:37 in New York (UTC-5) = hour-of-week 3*24 + 14 = 86.
const THU_2PM = new Date("2026-12-10T19:37:00Z");
// Sunday 2026-12-13 23:20 in New York = hour-of-week 167.
const SUN_11PM = new Date("2026-12-14T04:20:00Z");

describe("formatting", () => {
  it("formats hours of the day", () => {
    expect(formatHourOfDay(0)).toBe("12 AM");
    expect(formatHourOfDay(9)).toBe("9 AM");
    expect(formatHourOfDay(12)).toBe("12 PM");
    expect(formatHourOfDay(23)).toBe("11 PM");
  });

  it("formats hours of the week, wrapping around", () => {
    expect(formatHourOfWeek(0)).toBe("Mon 12 AM");
    expect(formatHourOfWeek(86)).toBe("Thu 2 PM");
    expect(formatHourOfWeek(168 + 86)).toBe("Thu 2 PM");
    expect(formatHourOfWeek(-1)).toBe("Sun 11 PM");
  });

  it("formats stay lengths", () => {
    expect(formatStay(0.25)).toBe("15 min");
    expect(formatStay(0.5)).toBe("30 min");
    expect(formatStay(1)).toBe("1 hr");
    expect(formatStay(3)).toBe("3 hrs");
    expect(formatStay(24)).toBe("1 day");
  });
});

describe("dayOptions", () => {
  it("starts at today and covers a week", () => {
    const days = dayOptions(86);
    expect(days.map((d) => d.label)).toEqual([
      "Today",
      "Tomorrow",
      "Saturday",
      "Sunday",
      "Monday",
      "Tuesday",
      "Wednesday",
    ]);
    expect(days.map((d) => d.day)).toEqual([3, 4, 5, 6, 0, 1, 2]);
  });
});

describe("TimeState", () => {
  it("'now' uses NYC time whatever the device timezone", () => {
    // Vitest runs in the machine's timezone; hourOfWeek must not depend on it.
    const state = new TimeState(() => THU_2PM);
    expect(state.selection()).toEqual({
      mode: "now",
      startHour: 86,
      stayHours: DEFAULT_STAY_HOURS,
    });
  });

  it("'now' follows the clock", () => {
    let clock = THU_2PM;
    const state = new TimeState(() => clock);
    clock = new Date(THU_2PM.getTime() + 60 * 60 * 1000);
    expect(state.selection().startHour).toBe(87);
  });

  it("'later' defaults to the next hour", () => {
    const state = new TimeState(() => THU_2PM);
    state.mode = "later";
    expect(state.selection().startHour).toBe(87);
  });

  it("'later' default wraps from Sunday night to Monday", () => {
    const state = new TimeState(() => SUN_11PM);
    expect([state.laterDay, state.laterHour]).toEqual([0, 0]);
  });

  it("'later' turns a day and hour into an hour-of-week", () => {
    const state = new TimeState(() => THU_2PM);
    state.mode = "later";
    state.laterDay = 5; // Saturday
    state.laterHour = 9;
    state.stayHours = 2;
    expect(state.selection()).toEqual({
      mode: "later",
      startHour: 5 * 24 + 9,
      stayHours: 2,
    });
  });

  it("'later' doesn't move with the clock", () => {
    let clock = THU_2PM;
    const state = new TimeState(() => clock);
    state.mode = "later";
    const before = state.selection();
    clock = new Date(THU_2PM.getTime() + 3 * 60 * 60 * 1000);
    expect(state.selection()).toEqual(before);
  });
});

describe("selectionChanged", () => {
  const base = { mode: "now", startHour: 86, stayHours: 1 } as const;
  it("detects any difference", () => {
    expect(selectionChanged(base, { ...base })).toBe(false);
    expect(selectionChanged(base, { ...base, startHour: 87 })).toBe(true);
    expect(selectionChanged(base, { ...base, stayHours: 2 })).toBe(true);
    expect(selectionChanged(base, { ...base, mode: "later" })).toBe(true);
  });
});

describe("nearestStay", () => {
  it("keeps offered lengths and snaps others to the closest", () => {
    expect(nearestStay(2)).toBe(2);
    expect(nearestStay(0.5)).toBe(0.5);
    expect(nearestStay(5)).toBe(4);
    expect(nearestStay(10)).toBe(8);
    expect(nearestStay(100)).toBe(24);
    expect(nearestStay(0.01)).toBe(0.25);
  });
});
