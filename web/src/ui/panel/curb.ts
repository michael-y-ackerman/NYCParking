// "On this curb" (W25): the curb's rules, hydrants and bus stops in plain words, each with
// its fine and the expected cost of the stay (chance × fine).
// Reads the curb tiles (contract in ../../curb.ts, loaded by ../../layers/curbLayer.ts).

import type { Map as MapLibreMap } from "maplibre-gl";
import {
  CURB_LINES_LAYER,
  CURB_POINT_KINDS,
  parseCurb,
  type CurbInfo,
  type CurbItem,
} from "../../curb";
import { badgeSvg, CURB_BADGES, CURB_SOURCE_ID } from "../../layers/curbLayer";
import { formatDuration, formatPercent } from "./format";
import { expectedCost, formatDollars } from "./history";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const MINUTES_PER_DAY = 24 * 60;
/** A rule covering less than this share of the curb is marked "part of the block". */
const WHOLE_CURB = 0.9;

/** The curb's info from the loaded tiles, or null if not (yet) there. */
export function findCurb(map: MapLibreMap, id: string): CurbInfo | null {
  if (!map.getSource(CURB_SOURCE_ID)) return null;
  const found = map.querySourceFeatures(CURB_SOURCE_ID, {
    sourceLayer: CURB_LINES_LAYER,
    filter: ["==", ["get", "id"], id],
  });
  return found.length ? parseCurb(found[0].properties) : null;
}

/** True while the curb tiles in view may still be loading. */
export function curbLoading(map: MapLibreMap): boolean {
  return (
    map.getSource(CURB_SOURCE_ID) !== undefined &&
    !map.isSourceLoaded(CURB_SOURCE_ID)
  );
}

// ---------------------------------------------------------------------------
// Words (no DOM, unit-tested)
// ---------------------------------------------------------------------------

/** Minutes from midnight as a clock time: 510 → "8:30 AM", 720 → "noon". */
export function formatMinute(minute: number): string {
  const m = ((minute % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (m === 0) return "midnight";
  if (m === 720) return "noon";
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const hour = h % 12 === 0 ? 12 : h % 12;
  const minutes = mm ? `:${String(mm).padStart(2, "0")}` : "";
  return `${hour}${minutes} ${h < 12 ? "AM" : "PM"}`;
}

/** Weekdays (0 = Monday) as words: [0,1,2,3,4] → "Mon–Fri", [0,3] → "Mon & Thu". */
export function formatDays(days: number[]): string {
  const list = [...new Set(days)].sort((a, b) => a - b);
  if (list.length === 7) return "every day";
  const runs: number[][] = [];
  for (const d of list) {
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1] === d - 1) run.push(d);
    else runs.push([d]);
  }
  const words = runs.flatMap((run) =>
    run.length > 2
      ? [`${DAYS[run[0]]}–${DAYS[run[run.length - 1]]}`]
      : run.map((d) => DAYS[d]),
  );
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} & ${words[words.length - 1]}`;
}

/**
 * Weekly windows in words, days with the same hours together:
 * "Mon & Thu, 9–10:30 AM; Sat, 8 AM–noon". All week, all day is "at all times".
 */
export function formatWindows(windows: [number, number, number][]): string {
  const hours = new Map<number, string[]>();
  for (const [day, start, end] of windows) {
    const range =
      start === 0 && end >= MINUTES_PER_DAY
        ? "all day"
        : formatRange(start, end);
    hours.set(day, [...(hours.get(day) ?? []), range]);
  }
  const byHours = new Map<string, number[]>();
  for (const [day, ranges] of hours) {
    const key = ranges.join(" and ");
    byHours.set(key, [...(byHours.get(key) ?? []), day]);
  }
  const parts = [...byHours].map(([range, days]) => {
    if (range === "all day" && days.length === 7) return "at all times";
    return `${formatDays(days)}, ${range}`;
  });
  return parts.join("; ");
}

function formatRange(start: number, end: number): string {
  const from = formatMinute(start);
  const to = formatMinute(end);
  const [fromNumber, fromHalf] = from.split(" ");
  const sameHalf = fromHalf !== undefined && to.endsWith(` ${fromHalf}`);
  return `${sameHalf ? fromNumber : from}–${to}`;
}

/** What the item is and what it means for a driver. */
export function itemTitle(item: CurbItem): string {
  const limit = item.l ? formatDuration(item.l / 60) : "";
  switch (item.k) {
    case "hydrant": {
      const count =
        item.n && item.n > 1 ? `${item.n} fire hydrants` : "Fire hydrant";
      return `${count}: no parking within 15 ft`;
    }
    case "bus_stop":
      return item.n && item.n > 1 ? `${item.n} bus stops` : "Bus stop";
    case "no_stopping":
      return "No stopping";
    case "no_standing":
      return "No standing";
    case "no_parking":
      return "No parking";
    case "cleaning":
      return "Street cleaning, no parking";
    case "reserved":
      return "Reserved for certain vehicles";
    case "commercial":
      return "Commercial vehicles only";
    case "meter":
      return limit ? `Metered, pay up to ${limit}` : "Metered";
    case "time_limit":
      return limit ? `Parking limit ${limit}` : "Time limit";
    default:
      return "Parking rule";
  }
}

/** When and where on the curb the item applies ("" if there's nothing to say). */
export function itemDetail(item: CurbItem): string {
  const parts: string[] = [];
  if (item.w?.length) parts.push(formatWindows(item.w));
  if (item.m?.length) {
    parts.push(
      `${MONTHS[item.m[0] - 1]}–${MONTHS[item.m[item.m.length - 1] - 1]} only`,
    );
  }
  if (item.s) parts.push("school days only");
  if (item.w && (item.c ?? 1) < WHOLE_CURB) parts.push("part of the block");
  if (item.t) parts.push("guessed from past tickets");
  const text = parts.join(" · ");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

/** "$65 fine · about $26 expected" ("" if the item has no fine). */
export function itemCost(item: CurbItem, risk: number): string {
  if (!item.f) return "";
  return `$${item.f} fine · ${formatDollars(expectedCost(risk, item.f))} expected`;
}

// ---------------------------------------------------------------------------
// Panel piece (DOM)
// ---------------------------------------------------------------------------

export const TOW_AWAY_TEXT =
  "All of New York City is a tow-away zone: a car parked against a rule can be towed as well as ticketed.";

/** The "On this curb" section for a stay with ticket chance `risk`. */
export function curbSection(curb: CurbInfo, risk: number): HTMLElement {
  const section = el("section", "spot-curb");
  section.append(el("h3", "spot-history-title", "On this curb"));

  if (curb.items.length) {
    const list = el("ul", "spot-rules");
    for (const item of curb.items) {
      const row = el("li");
      row.append(el("strong", "", itemTitle(item)));
      for (const [className, text] of [
        ["spot-rule-when", itemDetail(item)],
        ["spot-rule-cost", itemCost(item, risk)],
      ]) {
        if (text) row.append(el("span", className, text));
      }
      list.append(row);
    }
    section.append(list);
    section.append(
      el(
        "p",
        "spot-curb-note",
        `Expected = the ${formatPercent(risk)} chance for your stay × the fine, if you're breaking that rule.`,
      ),
    );
  } else {
    section.append(el("p", "", "No rules for this curb in the city's data."));
  }

  section.append(el("p", "spot-tow", TOW_AWAY_TEXT));
  section.append(
    el(
      "p",
      "spot-curb-note",
      curb.conf === 0
        ? "City sign data may be missing or out of date here. Check the posted signs."
        : "The posted signs win: check them.",
    ),
  );
  section.append(mapKey());
  return section;
}

/** What the badges on the zoomed-in map mean. */
function mapKey(): HTMLElement {
  const key = el("p", "spot-curb-key", "Zoom in to see them on the map:");
  for (const kind of CURB_POINT_KINDS) {
    const item = el("span", "spot-curb-key-item");
    const icon = el("span", "spot-curb-badge");
    // The same drawing as on the map; the SVG is built from our own constants, not user data.
    icon.innerHTML = badgeSvg(kind);
    icon.setAttribute("aria-hidden", "true");
    item.append(icon, document.createTextNode(CURB_BADGES[kind].name));
    key.append(item);
  }
  return key;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
