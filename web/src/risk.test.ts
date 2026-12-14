import { describe, expect, it } from "vitest";
import {
  bestStart,
  type BlockFaceProps,
  hourlyRisk,
  hourOfWeek,
  packHourly,
  RISK_LEVEL_CHARS,
  riskRise,
  stayRisk,
  wrapHour,
} from "./risk";

function props(hourly: (h: number) => number): BlockFaceProps {
  const p = {
    id: "x",
    street: "Test St",
    from_street: "A",
    to_street: "B",
    side: "N",
    conf: 2,
    h: packHourly(Array.from({ length: 168 }, (_, h) => hourly(h))),
  } as BlockFaceProps;
  return p;
}

describe("hourOfWeek", () => {
  it("uses NYC time with Monday = 0", () => {
    // Monday 2026-12-07 09:30 in New York (UTC-5)
    expect(hourOfWeek(new Date("2026-12-07T14:30:00Z"))).toBe(9);
    // Sunday 2026-12-13 23:10 in New York
    expect(hourOfWeek(new Date("2026-12-14T04:10:00Z"))).toBe(167);
  });
});

describe("wrapHour", () => {
  it("wraps around the week", () => {
    expect(wrapHour(168)).toBe(0);
    expect(wrapHour(-1)).toBe(167);
  });
});

describe("packed hourly values", () => {
  const values = [0, 0.001, 0.01, 0.05, 0.3, 0.8, 1, ...Array(161).fill(0.25)];

  it("packs like the pipeline (schema.pack_hourly)", () => {
    // The same values give this string in pipeline/tests/test_tiles.py.
    expect(packHourly(values).slice(0, 8)).toBe("#&,7Tt~P");
    expect(RISK_LEVEL_CHARS).toHaveLength(91);
    expect(RISK_LEVEL_CHARS).not.toContain("\\");
  });

  it("reads back close to the original values", () => {
    const p = { h: packHourly(values) };
    values.forEach((v, i) =>
      expect(Math.abs(hourlyRisk(p, i) - v)).toBeLessThanOrEqual(
        Math.max(0.0006, 0.12 * v),
      ),
    );
    expect(hourlyRisk(p, 0)).toBe(0);
    expect(hourlyRisk(p, 6)).toBe(1);
    expect(hourlyRisk(p, 7)).toBe(0.25);
  });

  it("wraps the hour and reads missing or bad characters as 0", () => {
    const p = { h: packHourly(values) };
    expect(hourlyRisk(p, 168 + 6)).toBe(1);
    expect(hourlyRisk({ h: "" }, 5)).toBe(0);
    expect(hourlyRisk({ h: "  " }, 1)).toBe(0);
    expect(hourlyRisk({} as { h: string }, 1)).toBe(0);
  });
});

describe("stayRisk", () => {
  it("is 0 for a zero-length stay", () => {
    expect(
      stayRisk(
        props(() => 0.5),
        0,
        0,
      ),
    ).toBe(0);
  });

  it("matches the hourly value for one hour", () => {
    expect(
      stayRisk(
        props(() => 0.3),
        10,
        1,
      ),
    ).toBeCloseTo(0.3);
  });

  it("combines hours: two hours at 25% gives 43.75%", () => {
    expect(
      stayRisk(
        props(() => 0.25),
        10,
        2,
      ),
    ).toBeCloseTo(0.4375);
  });

  it("rises with longer stays", () => {
    const p = props(() => 0.2);
    expect(stayRisk(p, 0, 3)).toBeGreaterThan(stayRisk(p, 0, 1));
  });

  it("wraps from Sunday night into Monday", () => {
    const p = props((h) => (h === 0 ? 1 : 0));
    expect(stayRisk(p, 167, 2)).toBeCloseTo(1);
  });
});

/** A block-face with the given chance in the listed hours of the week, and 0 elsewhere. */
const withHours = (hours: Record<number, number>) => ({
  id: "test",
  street: "Test St",
  from_street: null,
  to_street: null,
  side: "N" as const,
  conf: 1 as const,
  h: packHourly(Array.from({ length: 168 }, (_, i) => hours[i] ?? 0)),
});

describe("bestStart", () => {
  it("finds the soonest run of arrival hours that avoid the busy hour", () => {
    const props = withHours({ 10: 0.5, 13: 0.5 });
    const best = bestStart(props, 10, 24, 1);
    expect(best.window).toEqual({ first: 11, last: 12, risk: 0 });
    expect(best.flat).toBe(false);
  });

  it("keeps a long stay clear of the busy hour, wrapping past Sunday", () => {
    const best = bestStart(withHours({ 1: 0.5 }), 167, 24, 3);
    // Arriving Sunday 11 PM to Monday 1 AM would cover Monday 1 AM.
    expect(best.window.first).toBe(2);
  });

  it("says when every time is as good as any other", () => {
    expect(bestStart(withHours({}), 40, 24, 2)).toEqual({
      window: { first: 40, last: 63, risk: 0 },
      flat: true,
    });
  });
});

describe("riskRise", () => {
  it("finds the hour ticketing climbs from quiet", () => {
    expect(riskRise(withHours({ 32: 0.4 }), 30, 4)).toBe(2);
  });

  it("ignores the arrival hour and hours after the stay", () => {
    expect(riskRise(withHours({ 30: 0.4 }), 30, 4)).toBeNull();
    expect(riskRise(withHours({ 32: 0.4 }), 30, 2)).toBeNull();
  });

  it("counts the minutes already into the arrival hour", () => {
    const props = withHours({ 31: 0.4 });
    expect(riskRise(props, 30, 0.5)).toBeNull();
    expect(riskRise(props, 30, 0.5, 0.75)).toBe(1);
  });

  it("needs a big jump when the stay is already risky", () => {
    expect(riskRise(withHours({ 30: 0.2, 31: 0.3 }), 30, 3)).toBeNull();
    expect(riskRise(withHours({ 30: 0.2, 31: 0.6 }), 30, 3)).toBe(1);
  });
});
