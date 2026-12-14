// "Why this block": ticket history and fines for the spot panel (W28).
// What gets ticketed on this curb, on which days and hours, how it compares with the
// neighborhood, and the expected cost of the stay (chance × typical fine).
// Reads the block-stats tiles (contract in ../../blockstats.ts), a second map source
// drawn invisibly so MapLibre loads the tiles for whatever part of the map is in view.

import type { Map as MapLibreMap } from "maplibre-gl";
import {
  BLOCKSTATS_SOURCE_LAYER,
  ticketTypes,
  type BlockStats,
} from "../../blockstats";
import { formatClock, formatPercent } from "./format";

export const BLOCKSTATS_SOURCE_ID = "blockstats";
const BLOCKSTATS_LAYER_ID = "blockstats-hidden";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** A day counts as one of the busiest if it has at least this share of the top day's tickets. */
const BUSY_DAY_SHARE = 0.75;
/** Length of the "most tickets between ..." window, in hours. */
const WINDOW_HOURS = 3;
/** Rank (0–100) above which a curb gets "more than most", below which "fewer than most". */
const RANK_HIGH = 67;
const RANK_LOW = 33;

// ---------------------------------------------------------------------------
// Map source
// ---------------------------------------------------------------------------

/**
 * Add the block-stats tiles as a map source, with an invisible layer so their tiles load
 * along with the risk tiles. Safe to call before the map's style has loaded.
 */
export function addBlockStats(map: MapLibreMap, url: string): void {
  const add = () => {
    if (map.getSource(BLOCKSTATS_SOURCE_ID)) return;
    map.addSource(BLOCKSTATS_SOURCE_ID, {
      type: "vector",
      url: `pmtiles://${url}`,
      promoteId: "id",
    });
    // A layer that draws nothing: MapLibre only loads a source's tiles for visible layers.
    map.addLayer({
      id: BLOCKSTATS_LAYER_ID,
      type: "line",
      source: BLOCKSTATS_SOURCE_ID,
      "source-layer": BLOCKSTATS_SOURCE_LAYER,
      paint: { "line-opacity": 0 },
    });
  };
  if (map.isStyleLoaded()) add();
  else map.once("load", add);
}

/** The block stats for a block-face from the loaded tiles, or null if not (yet) there. */
export function findBlockStats(
  map: MapLibreMap,
  id: string,
): BlockStats | null {
  if (!map.getSource(BLOCKSTATS_SOURCE_ID)) return null;
  const found = map.querySourceFeatures(BLOCKSTATS_SOURCE_ID, {
    sourceLayer: BLOCKSTATS_SOURCE_LAYER,
    filter: ["==", ["get", "id"], id],
  });
  return found.length ? (found[0].properties as BlockStats) : null;
}

/** True while the block-stats tiles in view may still be loading. */
export function blockStatsLoading(map: MapLibreMap): boolean {
  return (
    map.getSource(BLOCKSTATS_SOURCE_ID) !== undefined &&
    !map.isSourceLoaded(BLOCKSTATS_SOURCE_ID)
  );
}

// ---------------------------------------------------------------------------
// Words and numbers (no DOM, unit-tested)
// ---------------------------------------------------------------------------

/** Fiscal years as plain years: "2016,2026" → "2015–16 and 2025–26". */
export function formatYears(years: string): string {
  const list = String(years ?? "")
    .split(",")
    .map(Number)
    .filter((y) => Number.isInteger(y) && y > 1900)
    .sort((a, b) => a - b);
  const fy = (y: number) => `${y - 1}–${String(y % 100).padStart(2, "0")}`;
  if (list.length === 0) return "";
  if (list.length <= 2) return list.map(fy).join(" and ");
  return `${list.length} years from ${fy(list[0])} to ${fy(list[list.length - 1])}`;
}

/** The busiest weekdays (up to 3, in week order), e.g. ["Tue", "Fri"]; [] if no tickets. */
export function busiestDays(stats: BlockStats): string[] {
  const counts = DAYS.map((_, d) => Number(stats[`dow${d}`]) || 0);
  const max = Math.max(...counts);
  if (max <= 0) return [];
  const busy = counts
    .map((n, d) => ({ n, d }))
    .filter(({ n }) => n >= BUSY_DAY_SHARE * max)
    .sort((a, b) => b.n - a.n)
    .slice(0, 3)
    .sort((a, b) => a.d - b.d);
  return busy.map(({ d }) => DAYS[d]);
}

/**
 * The WINDOW_HOURS-long stretch of the day with the most tickets (wrapping past
 * midnight): its first hour and its share of the curb's tickets. Null if no tickets.
 */
export function busiestWindow(
  stats: BlockStats,
  width = WINDOW_HOURS,
): { start: number; share: number } | null {
  const counts = Array.from(
    { length: 24 },
    (_, h) => Number(stats[`hod${h}`]) || 0,
  );
  const total = counts.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  let best = { start: 0, n: -1 };
  for (let start = 0; start < 24; start++) {
    let n = 0;
    for (let i = 0; i < width; i++) n += counts[(start + i) % 24];
    if (n > best.n) best = { start, n };
  }
  return { start: best.start, share: best.n / total };
}

/**
 * A clock-hour range, e.g. (8, 3) → "8–11 AM", (11, 3) → "11 AM–2 PM".
 * With joiner " and ": "8 and 11 AM", for "between 8 and 11 AM".
 */
export function formatHourRange(
  start: number,
  hours: number,
  joiner = "–",
): string {
  const from = formatClock(start);
  const to = formatClock(start + hours);
  const [fromNum, fromHalf] = from.split(" ");
  const [, toHalf] = to.split(" ");
  return `${fromHalf === toHalf ? fromNum : from}${joiner}${to}`;
}

/** How the curb compares with the curbs around it, in one sentence. */
export function comparisonText(stats: BlockStats): string {
  const rank = Number(stats.rank);
  const avg = formatCount(Number(stats.area_per_year));
  if (rank >= RANK_HIGH)
    return `More than ${Math.round(rank)}% of curbs nearby (the average gets ${avg} a year).`;
  if (rank <= RANK_LOW)
    return `Fewer than ${Math.round(100 - rank)}% of curbs nearby (the average gets ${avg} a year).`;
  return `About average for the neighborhood (${avg} a year).`;
}

/** A yearly ticket count in words: 0.4 → "fewer than 1", 12.3 → "12", 1234 → "1,234". */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1) return "fewer than 1";
  return Math.round(n).toLocaleString("en-US");
}

/** Expected cost of a stay in dollars: chance of a ticket × typical fine. */
export function expectedCost(risk: number, fine: number): number {
  return Math.max(0, risk) * Math.max(0, fine);
}

/** Dollars, rounded: 0.4 → "under $1", 8.2 → "$8". */
export function formatDollars(x: number): string {
  if (!Number.isFinite(x) || x < 1) return "under $1";
  return `$${Math.round(x).toLocaleString("en-US")}`;
}

/** formatDollars with "about" where it reads: "about $8", but just "under $1". */
export function aboutDollars(x: number): string {
  const dollars = formatDollars(x);
  return dollars.startsWith("$") ? `about ${dollars}` : dollars;
}

/** The curb's typical fine, or null if it has none (no curb-parking tickets). */
export function typicalFine(stats: BlockStats): number | null {
  const fine = Number(stats.fine);
  return Number.isFinite(fine) && fine > 0 ? fine : null;
}

// ---------------------------------------------------------------------------
// Panel pieces (DOM)
// ---------------------------------------------------------------------------

/**
 * "Expected cost of this stay: about $8", or null if the curb has no typical fine.
 * The chance is of an agent coming by, so the cost applies only if the car breaks a rule.
 */
export function costLine(stats: BlockStats, risk: number): HTMLElement | null {
  const fine = typicalFine(stats);
  if (fine === null) return null;
  const p = el("p", "spot-cost");
  p.append(
    el(
      "strong",
      "",
      `Expected cost: ${aboutDollars(expectedCost(risk, fine))}`,
    ),
    document.createTextNode(
      ` if you're parked against the rules (${formatPercent(risk)} × $${fine}, the typical fine here).`,
    ),
  );
  return p;
}

/** The "Ticket history here" section. */
export function historySection(stats: BlockStats): HTMLElement {
  const section = el("section", "spot-history");
  section.append(el("h3", "spot-history-title", "Ticket history here"));
  const years = formatYears(stats.years);
  const n = Number(stats.n) || 0;

  if (n === 0) {
    section.append(
      el(
        "p",
        "",
        `No tickets recorded on this curb${years ? ` in ${years}` : ""}.`,
      ),
    );
    return section;
  }

  section.append(
    el(
      "p",
      "spot-history-count",
      `About ${formatCount(Number(stats.per_year))} tickets a year` +
        (years ? ` (city data, ${years}). ` : ". ") +
        comparisonText(stats),
    ),
  );

  const types = ticketTypes(stats);
  if (types.length) {
    const list = el("ul", "spot-types");
    for (const t of types) {
      const item = el("li");
      item.append(
        el("span", "spot-type-name", t.name),
        el("span", "spot-type-share", formatShare(t.count / n)),
        el("span", "spot-type-fine", t.fine === null ? "" : `$${t.fine}`),
      );
      list.append(item);
    }
    section.append(
      el("p", "spot-history-label", "What gets ticketed (share, fine):"),
      list,
    );
  }

  const days = busiestDays(stats);
  const window = busiestWindow(stats);
  if (days.length && window) {
    section.append(
      el(
        "p",
        "spot-history-when",
        `Most tickets on ${joinWords(days)}. ${formatShare(window.share)} of them ` +
          `between ${formatHourRange(window.start, WINDOW_HOURS, " and ")}.`,
      ),
    );
  }
  return section;
}

function formatShare(x: number): string {
  return x < 0.01 ? "<1%" : `${Math.round(x * 100)}%`;
}

function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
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
