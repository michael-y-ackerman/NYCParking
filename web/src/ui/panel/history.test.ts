import { describe, expect, it } from "vitest";
import { ticketTypes, type BlockStats } from "../../blockstats";
import {
  busiestDays,
  busiestWindow,
  comparisonText,
  expectedCost,
  formatCount,
  formatDollars,
  formatHourRange,
  formatYears,
  typicalFine,
} from "./history";

function stats(extra: Record<string, unknown> = {}): BlockStats {
  const p: Record<string, unknown> = {
    id: "x",
    years: "2016,2026",
    n: 100,
    per_year: 50,
    area_per_year: 30,
    rank: 80,
    zone: "M96",
    fine: 70,
  };
  for (let d = 0; d < 7; d++) p[`dow${d}`] = 0;
  for (let h = 0; h < 24; h++) p[`hod${h}`] = 0;
  return { ...p, ...extra } as unknown as BlockStats;
}

describe("ticketTypes", () => {
  it("lists types in order and stops at the first missing one", () => {
    const s = stats({
      type1: "Street cleaning",
      type1_n: 60,
      type1_fine: 65,
      type2: "Other",
      type2_n: 5,
      // type2_fine missing: no fine (null in the data, absent in tiles)
      type4: "Fire hydrant", // after a gap: ignored
    });
    expect(ticketTypes(s)).toEqual([
      { name: "Street cleaning", count: 60, fine: 65 },
      { name: "Other", count: 5, fine: null },
    ]);
  });
});

describe("formatYears", () => {
  it("turns fiscal years into plain years", () => {
    expect(formatYears("2016,2026")).toBe("2015–16 and 2025–26");
    expect(formatYears("2026")).toBe("2025–26");
    expect(formatYears("2024,2016,2025")).toBe(
      "3 years from 2015–16 to 2024–25",
    );
    expect(formatYears("")).toBe("");
  });
});

describe("busiestDays", () => {
  it("picks days close to the top one, in week order", () => {
    expect(busiestDays(stats({ dow4: 10, dow1: 9, dow2: 3 }))).toEqual([
      "Tue",
      "Fri",
    ]);
  });

  it("keeps at most three", () => {
    expect(
      busiestDays(stats({ dow0: 10, dow1: 10, dow2: 10, dow3: 9 })),
    ).toHaveLength(3);
  });

  it("is empty with no tickets", () => {
    expect(busiestDays(stats())).toEqual([]);
  });
});

describe("busiestWindow", () => {
  it("finds the busiest three hours and their share", () => {
    const w = busiestWindow(stats({ hod8: 4, hod9: 3, hod10: 1, hod15: 2 }));
    expect(w).toEqual({ start: 8, share: 0.8 });
  });

  it("wraps past midnight", () => {
    expect(busiestWindow(stats({ hod23: 5, hod0: 5 }))?.start).toBe(22);
  });

  it("is null with no tickets", () => {
    expect(busiestWindow(stats())).toBeNull();
  });
});

describe("formatHourRange", () => {
  it("shares AM/PM when both ends have it", () => {
    expect(formatHourRange(8, 3)).toBe("8–11 AM");
    expect(formatHourRange(8, 3, " and ")).toBe("8 and 11 AM");
  });

  it("spells out both halves across noon or midnight", () => {
    expect(formatHourRange(11, 3)).toBe("11 AM–2 PM");
    expect(formatHourRange(22, 3)).toBe("10 PM–1 AM");
  });
});

describe("comparisonText", () => {
  it("says more, fewer or about average", () => {
    expect(comparisonText(stats({ rank: 84 }))).toBe(
      "More than 84% of curbs nearby (the average gets 30 a year).",
    );
    expect(comparisonText(stats({ rank: 10 }))).toBe(
      "Fewer than 90% of curbs nearby (the average gets 30 a year).",
    );
    expect(comparisonText(stats({ rank: 50 }))).toBe(
      "About average for the neighborhood (30 a year).",
    );
  });
});

describe("numbers", () => {
  it("formats counts", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(0.4)).toBe("fewer than 1");
    expect(formatCount(1234.4)).toBe("1,234");
  });

  it("computes and formats the expected cost", () => {
    expect(expectedCost(0.25, 65)).toBeCloseTo(16.25);
    expect(formatDollars(16.25)).toBe("$16");
    expect(formatDollars(0.3)).toBe("under $1");
  });

  it("reads the typical fine, missing when the curb has none", () => {
    expect(typicalFine(stats())).toBe(70);
    expect(typicalFine(stats({ fine: undefined }))).toBeNull();
  });
});
