import { describe, expect, it } from "vitest";
import {
  dateOfHour,
  nycDate,
  suspensionsDuring,
  suspensionText,
  type Holidays,
} from "./holidays";

const holidays: Holidays = {
  "2026-12-25": { name: "Christmas Day", meters: true },
  "2027-01-06": { name: "Three Kings' Day", meters: false },
};

// Hours of the week: 0 = Monday 00:00.
const THU = 3 * 24;
const FRI = 4 * 24;

// Thursday 2026-12-24, 9 PM in New York (already Friday in UTC).
const christmasEve = new Date("2026-12-25T02:00:00Z");

describe("dates", () => {
  it("uses the New York date", () => {
    expect(nycDate(christmasEve)).toBe("2026-12-24");
  });

  it("finds the day a picked hour falls on, within the next week", () => {
    expect(dateOfHour(christmasEve, THU + 21)).toBe("2026-12-24");
    expect(dateOfHour(christmasEve, FRI + 9)).toBe("2026-12-25");
    // Wednesday is next week.
    expect(dateOfHour(christmasEve, 2 * 24)).toBe("2026-12-30");
    expect(dateOfHour(christmasEve, THU + 23, 1)).toBe("2026-12-25");
  });

  it("crosses the year end", () => {
    const newYearsEve = new Date("2026-12-31T17:00:00Z");
    expect(dateOfHour(newYearsEve, FRI)).toBe("2027-01-01");
  });
});

describe("suspensionsDuring", () => {
  const during = (start: number, hours: number) =>
    suspensionsDuring(holidays, christmasEve, start, hours).map((s) => s.date);

  it("is empty for a stay on ordinary days", () => {
    expect(during(THU + 21, 1)).toEqual([]);
  });

  it("includes a holiday the stay runs into", () => {
    expect(during(THU + 21, 4)).toEqual(["2026-12-25"]);
    expect(during(FRI + 9, 0.25)).toEqual(["2026-12-25"]);
  });

  it("stops at midnight", () => {
    expect(during(THU + 21, 3)).toEqual([]);
  });
});

describe("suspensionText", () => {
  const christmas = { date: "2026-12-25", ...holidays["2026-12-25"] };

  it("says today, tomorrow or the date", () => {
    expect(suspensionText(christmas, new Date("2026-12-25T15:00:00Z"))).toBe(
      "Street cleaning suspended today (Christmas Day). Meters off.",
    );
    expect(suspensionText(christmas, christmasEve)).toContain("tomorrow");
    const kings = { date: "2027-01-06", ...holidays["2027-01-06"] };
    expect(suspensionText(kings, christmasEve)).toBe(
      "Street cleaning suspended on Wed, Jan 6 (Three Kings' Day).",
    );
  });
});
