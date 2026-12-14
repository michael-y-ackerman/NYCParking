// Planning ahead in the spot panel (W30): "move your car by ...", the best times to park
// here, and a grid of the whole week. Tapping a time sets the time bar.
//
// The risk model knows how often agents have written tickets, not the posted rules, so the
// wording says when ticketing usually picks up, never that street cleaning starts.

import {
  dateOfHour,
  formatDate,
  type Holidays,
  type Suspension,
} from "../../holidays";
import {
  bestStart,
  HOURS_PER_WEEK,
  hourlyRisk,
  riskRise,
  wrapHour,
  type BlockFaceProps,
  type StartWindow,
} from "../../risk";
import { requestStart } from "../time/request";
import {
  formatClock,
  formatDuration,
  formatHourOfWeek,
  formatPercent,
  riskColor,
} from "./format";

/** How long before ticketing picks up we suggest moving the car, in minutes. */
const HEADS_UP_MIN = 30;

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * "Move your car by Tue 7:30 AM" and why, or null if the risk doesn't climb during the
 * stay.
 *
 * @param nowMinute minutes past the hour if the stay starts now, else null
 * @param holidayAt the holiday, if any, on the day `after` hours past the start: the
 *   climb may be street cleaning, so then it doesn't tell the driver to move (W20)
 */
export function moveByText(
  props: BlockFaceProps,
  startHour: number,
  durationHours: number,
  nowMinute: number | null,
  holidayAt: (after: number) => string | undefined = () => undefined,
): { move: string; why: string } | null {
  const offset = (nowMinute ?? 0) / 60;
  const after = riskRise(props, startHour, durationHours, offset);
  if (after === null) return null;
  const rise = wrapHour(startHour + after);
  const holiday = holidayAt(after);
  if (holiday !== undefined) {
    return {
      move: `Ticketing may not pick up at ${formatClock(rise)}`,
      why: `It usually does, but street cleaning is suspended that day (${holiday}). Other rules still apply.`,
    };
  }
  // "Tue 7 AM" → "Tue 7:30 AM".
  const before = formatHourOfWeek(rise - 1).replace(
    / (AM|PM)$/,
    `:${60 - HEADS_UP_MIN} $1`,
  );
  // Too late for the heads-up if the climb is already less than that away.
  const late =
    nowMinute !== null && after === 1 && nowMinute >= 60 - HEADS_UP_MIN;
  return {
    move: late
      ? `Move your car before ${formatHourOfWeek(rise)}`
      : `Move your car by ${before}`,
    why: `Ticketing usually picks up at ${formatClock(rise)}.`,
  };
}

/** "now", "7 PM" (later the same day as `nowHour`) or "Wed 5 AM". */
function when(hour: number, nowHour: number): string {
  if (hour === nowHour) return "now";
  const sameDay = Math.floor(hour / 24) === Math.floor(nowHour / 24);
  // An earlier hour of today's weekday is next week: keep the day name.
  return sameDay && hour > nowHour ? formatClock(hour) : formatHourOfWeek(hour);
}

/** "Arrive now", "Arrive between 7 PM and Wed 5 AM". */
export function windowText(window: StartWindow, nowHour: number): string {
  const first = when(window.first, nowHour);
  return window.first === window.last
    ? `Arrive ${first}`
    : `Arrive between ${first} and ${when(window.last, nowHour)}`;
}

export interface BestLine {
  label: string;
  text: string;
  /** The arrival time to set when tapped; null when there's nothing to pick. */
  start: number | "now" | null;
}

/** The "next 24 hours" and "this week" lines. */
export function bestLines(
  props: BlockFaceProps,
  nowHour: number,
  durationHours: number,
): BestLine[] {
  const day = bestStart(props, nowHour, 24, durationHours);
  const week = bestStart(props, nowHour, HOURS_PER_WEEK, durationHours);
  const line = (
    label: string,
    { window, flat }: ReturnType<typeof bestStart>,
  ): BestLine =>
    flat
      ? {
          label,
          text: `Any time is about the same: ${formatPercent(window.risk)}`,
          start: null,
        }
      : {
          label,
          text: `${windowText(window, nowHour)}: ${formatPercent(window.risk)}`,
          start: window.first === nowHour ? "now" : window.first,
        };
  // Only point to a later day if it's noticeably better than the next 24 hours.
  const better =
    week.window.risk < day.window.risk - 0.01 &&
    formatPercent(week.window.risk) !== formatPercent(day.window.risk);
  return [
    line("Next 24 hours", day),
    better
      ? line("This week", week)
      : {
          label: "This week",
          text: "No clearly better time later this week",
          start: null,
        },
  ];
}

export function moveByLine(
  now: Date,
  props: BlockFaceProps,
  startHour: number,
  durationHours: number,
  nowMinute: number | null,
  holidays: Holidays,
): HTMLElement | null {
  const text = moveByText(
    props,
    startHour,
    durationHours,
    nowMinute,
    (after) => holidays[dateOfHour(now, startHour, after)]?.name,
  );
  if (!text) return null;
  const line = node("p", "spot-moveby");
  line.append(node("strong", "", text.move), ` ${text.why}`);
  return line;
}

export function bestTimesSection(
  props: BlockFaceProps,
  nowHour: number,
  durationHours: number,
  suspensions: Suspension[],
): HTMLElement {
  const section = node("section", "spot-best");
  section.append(
    node(
      "h3",
      "spot-plan-title",
      `Best times to park here for ${formatDuration(durationHours)}`,
    ),
  );
  bestLines(props, nowHour, durationHours).forEach((line, i) => {
    const row = node("p", "spot-best-row");
    row.append(node("span", "spot-best-label", line.label));
    row.append(
      line.start === null
        ? node("span", "", line.text)
        : pickButton("spot-best-pick", line.start, line.text, `best${i}`),
    );
    section.append(row);
  });
  if (suspensions.length) {
    const days = suspensions
      .map((s) => `${formatDate(s.date)} (${s.name})`)
      .join("; ");
    section.append(
      node(
        "p",
        "spot-best-holiday",
        `These don't count holidays. Street cleaning is suspended ${days}.`,
      ),
    );
  }
  return section;
}

/**
 * The week as 7 rows (days, starting today) of 24 hourly cells, colored like the map. The
 * stay is outlined. One cell is in the tab order; arrow keys move between cells.
 */
export function weekSection(
  props: BlockFaceProps,
  nowHour: number,
  startHour: number,
  durationHours: number,
): HTMLElement {
  const section = node("section", "spot-week");
  section.append(node("h3", "spot-plan-title", "The week here, hour by hour"));

  const grid = node("div", "spot-week-grid");
  grid.setAttribute("role", "group");
  grid.setAttribute(
    "aria-label",
    "Chance of a ticket for each hour of the week. Pick an hour to plan from it.",
  );
  grid.append(node("span", ""));
  for (let h = 0; h < 24; h += 6) {
    grid.append(node("span", "spot-week-hour", formatClock(h)));
  }

  const today = Math.floor(nowHour / 24);
  const stayCells = Math.ceil(Math.min(durationHours, HOURS_PER_WEEK));
  const cells: HTMLButtonElement[] = [];
  for (let row = 0; row < 7; row++) {
    const day = (today + row) % 7;
    grid.append(node("span", "spot-week-day", DAYS[day]));
    for (let h = 0; h < 24; h++) {
      const hour = day * 24 + h;
      const p = hourlyRisk(props, hour);
      const label = `${formatHourOfWeek(hour)}: ${formatPercent(p)}`;
      const cell = pickButton(
        "spot-week-cell",
        hour === nowHour ? "now" : hour,
        "",
        `h${hour}`,
      );
      cell.style.backgroundColor = riskColor(p);
      cell.title = label;
      cell.setAttribute("aria-label", label);
      cell.tabIndex = hour === startHour ? 0 : -1;
      if (wrapHour(hour - startHour) < stayCells) {
        cell.classList.add("spot-week-stay");
      }
      if (hour === startHour) cell.setAttribute("aria-current", "time");
      cells.push(cell);
      grid.append(cell);
    }
  }

  // Left/right move an hour, up/down a day.
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -24,
    ArrowDown: 24,
  };
  grid.addEventListener("keydown", (e) => {
    const from = cells.indexOf(e.target as HTMLButtonElement);
    const step = steps[e.key];
    if (from < 0 || step === undefined) return;
    e.preventDefault();
    const to = cells[wrapHour(from + step)];
    cells[from].tabIndex = -1;
    to.tabIndex = 0;
    to.focus();
  });

  section.append(
    grid,
    node("p", "spot-week-note", "Tap an hour to plan from then."),
  );
  return section;
}

/** A button that sets the time bar. `key` lets the panel restore focus after a redraw. */
function pickButton(
  className: string,
  start: number | "now",
  text: string,
  key: string,
): HTMLButtonElement {
  const button = node("button", className, text);
  button.type = "button";
  button.dataset.pick = key;
  button.addEventListener("click", () => requestStart(start));
  return button;
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
