import { describe, expect, it } from "vitest";
import { parseCurb, type CurbItem } from "../../curb";
import {
  formatDays,
  formatMinute,
  formatWindows,
  itemCost,
  itemDetail,
  itemTitle,
} from "./curb";
import { aboutDollars } from "./history";

describe("parseCurb", () => {
  it("reads the items from their JSON string", () => {
    const items = '[{"k":"hydrant","f":115,"n":2}]';
    expect(parseCurb({ id: "a", conf: 2, items })).toEqual({
      id: "a",
      conf: 2,
      items: [{ k: "hydrant", f: 115, n: 2 }],
    });
  });

  it("shows no items for a missing or damaged string", () => {
    expect(parseCurb({ id: "a" }).items).toEqual([]);
    expect(parseCurb({ id: "a", items: "[{" }).items).toEqual([]);
  });
});

describe("times and days", () => {
  it("formats minutes", () => {
    expect([0, 510, 720, 1140, 1440].map(formatMinute)).toEqual([
      "midnight",
      "8:30 AM",
      "noon",
      "7 PM",
      "midnight",
    ]);
  });

  it("joins days", () => {
    expect(formatDays([0, 1, 2, 3, 4])).toBe("Mon–Fri");
    expect(formatDays([3, 0])).toBe("Mon & Thu");
    expect(formatDays([0, 1, 2, 3, 4, 5, 6])).toBe("every day");
    expect(formatDays([0, 1, 4])).toBe("Mon, Tue & Fri");
  });

  it("groups days with the same hours", () => {
    expect(
      formatWindows([
        [0, 540, 630],
        [3, 540, 630],
        [5, 480, 720],
      ]),
    ).toBe("Mon & Thu, 9–10:30 AM; Sat, 8 AM–noon");
    expect(formatWindows([0, 1, 2, 3, 4, 5, 6].map((d) => [d, 0, 1440]))).toBe(
      "at all times",
    );
  });
});

describe("items", () => {
  const meter: CurbItem = {
    k: "meter",
    f: 65,
    w: [[0, 510, 1140]],
    c: 0.47,
    l: 120,
  };

  it("names the rule and says when it applies", () => {
    expect(itemTitle(meter)).toBe("Metered, pay up to 2 hours");
    expect(itemDetail(meter)).toBe("Mon, 8:30 AM–7 PM · part of the block");
  });

  it("says when a rule is seasonal, school-only or guessed", () => {
    const item: CurbItem = {
      k: "cleaning",
      f: 65,
      w: [[1, 480, 570]],
      c: 1,
      m: [5, 6, 7],
      s: 1,
      t: 1,
    };
    expect(itemDetail(item)).toBe(
      "Tue, 8–9:30 AM · May–Jul only · school days only · guessed from past tickets",
    );
  });

  it("counts hydrants and bus stops", () => {
    expect(itemTitle({ k: "hydrant", f: 115, n: 1 })).toBe(
      "Fire hydrant: no parking within 15 ft",
    );
    expect(itemTitle({ k: "bus_stop", f: 115, n: 2 })).toBe("2 bus stops");
    expect(itemDetail({ k: "hydrant", f: 115, n: 1 })).toBe("");
  });

  it("gives the fine and the expected cost", () => {
    expect(itemCost(meter, 0.4)).toBe("$65 fine · $26 expected");
    expect(itemCost(meter, 0.001)).toBe("$65 fine · under $1 expected");
    expect(itemCost({ k: "meter", f: null }, 0.4)).toBe("");
  });
});

describe("aboutDollars", () => {
  it('says "about" only before an amount', () => {
    expect(aboutDollars(8.2)).toBe("about $8");
    expect(aboutDollars(0.4)).toBe("under $1");
  });
});
