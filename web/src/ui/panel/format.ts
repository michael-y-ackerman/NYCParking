// Turning numbers into the short, plain words the panel shows.

import { RISK_COLOR_STOPS } from "../../layers/riskLayer";
import {
  HOURS_PER_WEEK,
  type BlockFaceProps,
  type Confidence,
} from "../../risk";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const SIDES: Record<BlockFaceProps["side"], string> = {
  N: "north side",
  S: "south side",
  E: "east side",
  W: "west side",
};

/** A chance (0–1) as a whole percentage. Never shows a flat 0% or 100%. */
export function formatPercent(p: number): string {
  if (!Number.isFinite(p) || p < 0.005) return "<1%";
  if (p > 0.995) return ">99%";
  return `${Math.round(p * 100)}%`;
}

/** A word for how big a stay risk is. Thresholds are a first guess (see notes/W3.md). */
export function riskWord(p: number): string {
  if (p < 0.1) return "Low risk";
  if (p < 0.3) return "Some risk";
  if (p < 0.6) return "High risk";
  return "Very high risk";
}

export function confidenceLabel(conf: Confidence): string {
  return ["Low confidence", "Medium confidence", "High confidence"][conf];
}

/** One plain sentence on what the confidence level means here. */
export function confidenceHint(conf: Confidence): string {
  return [
    "Few tickets on record here, so this is a rough guess.",
    "A fair amount of ticket history here.",
    "Lots of ticket history here.",
  ][conf];
}

/** Normalize the conf property, which may arrive as a string or be missing in tile data. */
export function toConfidence(value: unknown): Confidence {
  const n = Number(value);
  return n === 1 || n === 2 ? n : 0;
}

function wrapHour(hourOfWeek: number): number {
  return (
    ((Math.floor(hourOfWeek) % HOURS_PER_WEEK) + HOURS_PER_WEEK) %
    HOURS_PER_WEEK
  );
}

/** Clock time for an hour-of-week index, e.g. 14 → "2 PM". */
export function formatClock(hourOfWeek: number): string {
  const hour = wrapHour(hourOfWeek) % 24;
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve} ${hour < 12 ? "AM" : "PM"}`;
}

/** Day and time for an hour-of-week index, e.g. 38 → "Tue 2 PM". */
export function formatHourOfWeek(hourOfWeek: number): string {
  return `${DAYS[Math.floor(wrapHour(hourOfWeek) / 24)]} ${formatClock(hourOfWeek)}`;
}

/** A stay length in hours as words, e.g. 0.5 → "30 min", 1 → "1 hour", 2.5 → "2 h 30 min". */
export function formatDuration(hours: number): string {
  const totalMinutes = Math.max(0, Math.round(hours * 60));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return h === 1 ? "1 hour" : `${h} hours`;
  return `${h} h ${m} min`;
}

/** Heading and subheading for a block-face, e.g. "Amsterdam Ave, west side". */
export function describeBlockFace(props: BlockFaceProps): {
  title: string;
  between: string;
} {
  const side = SIDES[props.side];
  return {
    title: side ? `${props.street}, ${side}` : props.street,
    between:
      props.from_street && props.to_street
        ? `Between ${props.from_street} and ${props.to_street}`
        : "",
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The map's risk color for a chance (0–1), matching the risk layer's color scale. */
export function riskColor(p: number): string {
  const stops = RISK_COLOR_STOPS;
  if (!(p > stops[0][0])) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [x1, c1] = stops[i];
    if (p <= x1) {
      const [x0, c0] = stops[i - 1];
      const t = (p - x0) / (x1 - x0);
      const a = hexToRgb(c0);
      const b = hexToRgb(c1);
      const mix = a.map((v, k) => Math.round(v + (b[k] - v) * t));
      return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return stops[stops.length - 1][1];
}
