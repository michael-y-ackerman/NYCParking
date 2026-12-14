import { describe, expect, it } from "vitest";
import { packHourly } from "../../risk";
import { bestLines, moveByText, windowText } from "./week";

const withHours = (hours: Record<number, number>) => ({
  id: "test",
  street: "Test St",
  from_street: null,
  to_street: null,
  side: "N" as const,
  conf: 1 as const,
  h: packHourly(Array.from({ length: 168 }, (_, i) => hours[i] ?? 0)),
});

/** Tuesday 8 AM. */
const TUE_8 = 24 + 8;

describe("moveByText", () => {
  it("suggests leaving half an hour before ticketing picks up", () => {
    expect(moveByText(withHours({ [TUE_8]: 0.5 }), 24 + 6, 4, null)).toEqual({
      move: "Move your car by Tue 7:30 AM",
      why: "Ticketing usually picks up at 8 AM.",
    });
  });

  it("gets the day right across midnight", () => {
    const text = moveByText(withHours({ 24: 0.5 }), 22, 4, null);
    expect(text?.move).toBe("Move your car by Mon 11:30 PM");
  });

  it("says 'before' when the half hour has already passed", () => {
    const text = moveByText(withHours({ [TUE_8]: 0.5 }), TUE_8 - 1, 2, 45);
    expect(text?.move).toBe("Move your car before Tue 8 AM");
  });

  it("doesn't say to move on a day street cleaning is suspended", () => {
    const text = moveByText(
      withHours({ [TUE_8]: 0.5 }),
      24 + 6,
      4,
      null,
      (after) => (after === 2 ? "Christmas Day" : undefined),
    );
    expect(text?.move).toBe("Ticketing may not pick up at 8 AM");
    expect(text?.why).toContain("suspended that day (Christmas Day)");
  });

  it("is silent when the risk doesn't climb", () => {
    expect(moveByText(withHours({}), 0, 24, null)).toBeNull();
  });
});

describe("windowText", () => {
  it("names the day only when it isn't later today", () => {
    expect(windowText({ first: 43, last: 53, risk: 0 }, TUE_8)).toBe(
      "Arrive between 7 PM and Wed 5 AM",
    );
    expect(windowText({ first: TUE_8, last: TUE_8, risk: 0 }, TUE_8)).toBe(
      "Arrive now",
    );
    expect(windowText({ first: 25, last: 25, risk: 0 }, TUE_8)).toBe(
      "Arrive Tue 1 AM",
    );
  });
});

describe("bestLines", () => {
  it("gives a time to tap for the next 24 hours", () => {
    const [day, week] = bestLines(withHours({ [TUE_8]: 0.5 }), TUE_8, 1);
    expect(day).toEqual({
      label: "Next 24 hours",
      text: "Arrive between 9 AM and Wed 7 AM: <1%",
      start: TUE_8 + 1,
    });
    expect(week.start).toBeNull();
  });

  it("points to a later day only when it is better", () => {
    const hours = Object.fromEntries(
      Array.from({ length: 48 }, (_, i) => [TUE_8 + i, 0.3]),
    );
    const [day, week] = bestLines(withHours(hours), TUE_8, 1);
    expect(day.text).toMatch(/^Any time is about the same: \d+%$/);
    expect(week.text).toBe("Arrive between Thu 8 AM and Tue 7 AM: <1%");
    expect(week.start).toBe(TUE_8 + 48);
  });
});
