// Curb data contract (W25), mirroring pipeline/nycparking/schema.py (CURB_*, contract 8).
// Change the contract there first, then here, in the same change.
// A map-tiles file with what's on each curb (rules and fines, hydrants, bus stops) and
// points for hydrants, bus stops, signposts and meters.

/** Vector-tile source layer with one line per block-face. */
export const CURB_LINES_LAYER = "curbs";
/** Vector-tile source layer with the map points. */
export const CURB_POINTS_LAYER = "curbpoints";

export const CURB_POINT_KINDS = [
  "sign",
  "meter",
  "hydrant",
  "bus_stop",
] as const;
export type CurbPointKind = (typeof CURB_POINT_KINDS)[number];

export type CurbItemKind =
  | "hydrant"
  | "bus_stop"
  | "no_stopping"
  | "no_standing"
  | "no_parking"
  | "cleaning"
  | "reserved"
  | "commercial"
  | "meter"
  | "time_limit";

/** A rule on a curb, or its hydrants or bus stops. */
export interface CurbItem {
  k: CurbItemKind;
  /** Today's fine in dollars for breaking it. */
  f: number | null;
  /** When in force: [weekday (0 = Monday), start minute, end minute]. */
  w?: [number, number, number][];
  /** Share of the curb's length the rule covers, 0–1. */
  c?: number;
  /** Time limit in minutes. */
  l?: number;
  /** Months 1–12, if seasonal. */
  m?: number[];
  /** 1 = school days only. */
  s?: 1;
  /** 1 = inferred from past tickets, not from a sign. */
  t?: 1;
  /** How many hydrants or bus stops. */
  n?: number;
}

export interface CurbInfo {
  id: string;
  /** How well the city's sign data matches the tickets here: 0 low, 1 medium, 2 high. */
  conf: number;
  items: CurbItem[];
}

/** A tile feature's properties as CurbInfo. Items arrive as one JSON string. */
export function parseCurb(props: Record<string, unknown>): CurbInfo {
  let items: unknown = [];
  try {
    items = JSON.parse(String(props.items ?? "[]"));
  } catch {
    // A damaged string shows as no items rather than breaking the panel.
  }
  return {
    id: String(props.id ?? ""),
    conf: Number(props.conf) || 0,
    items: Array.isArray(items) ? (items as CurbItem[]) : [],
  };
}
