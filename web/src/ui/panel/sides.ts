// The two sides of a block (W45). People think "W 79th between Amsterdam and Columbus"
// before they think "south side", so a tap picks the whole block and the panel shows both
// sides' chances together. The sides are never averaged: they often differ a lot (cleaning
// days, meters), and you can only park on one of them.

import type { BlockFaceProps } from "../../risk";
import { nearestFeature, type LineFeature } from "./nearest";

type Side = BlockFaceProps["side"];

const OPPOSITE: Record<Side, Side> = { N: "S", S: "N", E: "W", W: "E" };

/** The order sides are listed in, so the buttons don't swap places between taps. */
const ORDER: readonly Side[] = ["N", "W", "S", "E"];

/**
 * How far apart (in meters) the two sides of one block can be. Street and cross-street names
 * repeat across boroughs, so a name match alone isn't enough.
 */
const MAX_APART_M = 100;

export interface CurbFeature extends LineFeature {
  properties?: Partial<BlockFaceProps> | null;
}

/** The two ends of a block in a fixed order; the two curbs list them the other way round. */
function ends(p: Partial<BlockFaceProps>): string {
  return [p.from_street ?? "", p.to_street ?? ""].sort().join("|");
}

/** The curb facing this one across the street, or null if it isn't in `features`. */
export function findOppositeCurb<F extends CurbFeature>(
  features: readonly F[],
  props: BlockFaceProps,
  lng: number,
  lat: number,
): F | null {
  const facing = features.filter(({ properties: p }) => {
    return (
      !!p &&
      p.street === props.street &&
      p.side === OPPOSITE[props.side] &&
      ends(p) === ends(props)
    );
  });
  return nearestFeature(facing, lng, lat, MAX_APART_M)?.feature ?? null;
}

/** Curbs in the fixed button order: north or west first. */
export function inSideOrder<T extends { props: { side: Side } }>(
  curbs: readonly T[],
): T[] {
  return [...curbs].sort(
    (a, b) => ORDER.indexOf(a.props.side) - ORDER.indexOf(b.props.side),
  );
}
