import { describe, expect, it } from "vitest";
import {
  formatClockTime,
  formatWhen,
  nextRiskyHour,
  riskBetween,
} from "./timing";

// Monday 14 December 2026 is in EST (UTC-5): Monday 8 AM NYC = 13:00 UTC.
const nyc = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, 14 + day, hour + 5, minute));

/** 168 hourly chances, zero except the given hour-of-week indexes. */
function hourly(values: Record<number, number>): number[] {
  return Array.from({ length: 168 }, (_, i) => values[i] ?? 0);
}

describe("riskBetween", () => {
  it("weights partial hours by the time parked in them", () => {
    // Monday 8 AM (hour 8) has a 50% chance; parked 7:30 to 8:30 = half of that hour.
    const risk = riskBetween(hourly({ 8: 0.5 }), nyc(0, 7, 30), nyc(0, 8, 30));
    expect(risk).toBeCloseTo(1 - Math.sqrt(0.5), 6);
  });

  it("adds up whole hours like stayRisk", () => {
    const risk = riskBetween(hourly({ 8: 0.2, 9: 0.2 }), nyc(0, 8), nyc(0, 10));
    expect(risk).toBeCloseTo(1 - 0.8 * 0.8, 6);
  });

  it("is zero for no time parked, or a time before parking", () => {
    expect(riskBetween(hourly({ 8: 0.5 }), nyc(0, 8), nyc(0, 8))).toBe(0);
    expect(riskBetween(hourly({ 8: 0.5 }), nyc(0, 9), nyc(0, 8))).toBe(0);
  });
});

describe("nextRiskyHour", () => {
  it("finds the next hour at or above the threshold", () => {
    expect(nextRiskyHour(hourly({ 8: 0.3 }), nyc(0, 6, 20))).toEqual({
      kind: "at",
      at: nyc(0, 8),
    });
  });

  it("wraps into next week", () => {
    // Sunday 11 PM, risky hour is Monday 8 AM.
    expect(nextRiskyHour(hourly({ 8: 0.3 }), nyc(6, 23))).toEqual({
      kind: "at",
      at: nyc(7, 8),
    });
  });

  it("says 'now' when the current hour is already risky", () => {
    expect(nextRiskyHour(hourly({ 8: 0.3 }), nyc(0, 8, 10))).toEqual({
      kind: "now",
    });
  });

  it("says 'none' when no hour reaches the threshold", () => {
    expect(nextRiskyHour(hourly({ 8: 0.05 }), nyc(0, 6))).toEqual({
      kind: "none",
    });
  });
});

describe("formatting", () => {
  it("shows clock times in NYC time", () => {
    expect(formatClockTime(nyc(0, 9, 5))).toBe("9:05 AM");
    expect(formatClockTime(nyc(0, 20))).toBe("8 PM");
  });

  it("names the day only when it isn't today", () => {
    const now = nyc(0, 6, 20);
    expect(formatWhen(nyc(0, 8), now)).toBe("8 AM");
    expect(formatWhen(nyc(1, 8), now)).toBe("tomorrow 8 AM");
    expect(formatWhen(nyc(2, 8), now)).toBe("Wed 8 AM");
  });
});
