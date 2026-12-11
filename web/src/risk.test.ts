import { describe, expect, it } from "vitest";
import { type BlockFaceProps, hourKey, hourOfWeek, stayRisk } from "./risk";

function props(hourly: (h: number) => number): BlockFaceProps {
  const p = {
    id: "x",
    street: "Test St",
    from_street: "A",
    to_street: "B",
    side: "N",
    conf: 2,
  } as BlockFaceProps;
  for (let h = 0; h < 168; h++) p[`h${h}`] = hourly(h);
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

describe("hourKey", () => {
  it("wraps around the week", () => {
    expect(hourKey(168)).toBe("h0");
    expect(hourKey(-1)).toBe("h167");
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

  it("combines hours: two hours at 50% gives 75%", () => {
    expect(
      stayRisk(
        props(() => 0.5),
        10,
        2,
      ),
    ).toBeCloseTo(0.75);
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
