import { describe, expect, it } from "vitest";
import { escapeText, fold, icsTime, reminderIcs } from "./ics";

describe("reminderIcs", () => {
  const text = reminderIcs({
    // Monday 14 Dec 2026, 8 AM NYC = 13:00 UTC.
    riskRisesAt: new Date(Date.UTC(2026, 11, 14, 13)),
    minutesBefore: 15,
    location: "Amsterdam Ave, west side",
    url: "https://example.com/?spot=40.78712%2C-73.97541&street=Amsterdam+Ave",
    now: new Date(Date.UTC(2026, 11, 14, 2, 30)),
  });
  const lines = text.split("\r\n");

  it("is one event that ends when the risk rises", () => {
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(lines).toContain("DTSTART:20261214T124500Z");
    expect(lines).toContain("DTEND:20261214T130000Z");
    expect(lines).toContain("SUMMARY:Move your car");
    expect(lines).toContain("LOCATION:Amsterdam Ave\\, west side");
    expect(text).toContain("TRIGGER:PT0M");
  });

  it("uses CRLF line ends and lines of at most 75 bytes", () => {
    expect(text.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });

  it("says when the risk rises, in NYC time", () => {
    expect(text.replace(/\r\n /g, "")).toContain("goes up at 8:00 AM");
  });
});

describe("helpers", () => {
  it("formats UTC times", () => {
    expect(icsTime(new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 678)))).toBe(
      "20260102T030405Z",
    );
  });

  it("escapes special characters", () => {
    expect(escapeText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
  });

  it("folds long lines and keeps short ones", () => {
    expect(fold("short")).toBe("short");
    const long = "X".repeat(160);
    const parts = fold(long).split("\r\n");
    expect(parts[0]).toHaveLength(75);
    expect(parts[1]).toBe(` ${"X".repeat(74)}`);
    expect(parts.map((p, i) => (i ? p.slice(1) : p)).join("")).toBe(long);
  });
});
