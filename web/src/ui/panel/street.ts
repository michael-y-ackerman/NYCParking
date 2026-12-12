// Matching a searched address's street to block-face street names, so a corner address
// opens the curb on its own street rather than the cross street's (W14).
//
// Names come from two sources that spell things differently: NYC GeoSearch
// ("WEST 79 STREET", "AMSTERDAM AVENUE") and the block-faces ("W 79th St", "Amsterdam Ave").
// Both are reduced to one short form before comparing.

import { nearestFeature, type LineFeature, type Nearest } from "./nearest";

/** Whole words replaced by their short form. Covers the street types on the UWS and more. */
const SHORT_WORDS: Record<string, string> = {
  WEST: "W",
  EAST: "E",
  NORTH: "N",
  SOUTH: "S",
  STREET: "ST",
  AVENUE: "AVE",
  AV: "AVE",
  PLACE: "PL",
  DRIVE: "DR",
  BOULEVARD: "BLVD",
  PARKWAY: "PKWY",
  ROAD: "RD",
  TERRACE: "TER",
  LANE: "LN",
  SQUARE: "SQ",
  CIRCLE: "CIR",
  PLAZA: "PLZ",
  SAINT: "ST",
};

/** "West 79th Street" and "W 79 ST" both become "W 79 ST". Empty for blank input. */
export function normalizeStreet(name: string): string {
  return name
    .toUpperCase()
    .replace(/[.,']/g, "")
    .replace(/\b(\d+)(ST|ND|RD|TH)\b/g, "$1")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => SHORT_WORDS[word] ?? word)
    .join(" ");
}

/** True if two street names mean the same street. Blank names never match. */
export function sameStreet(a: string, b: string): boolean {
  const na = normalizeStreet(a);
  return na !== "" && na === normalizeStreet(b);
}

/** A block-face feature as the map returns it: geometry plus its street name. */
export interface StreetFeature extends LineFeature {
  properties?: { street?: unknown } | null;
}

/**
 * The block-face to open for a searched place. If `street` is given, the nearest
 * block-face on that street within `streetMaxMeters` wins, even when a cross street's curb
 * is a little closer. Otherwise (or if none is on that street) the nearest within
 * `maxMeters`.
 */
export function nearestPreferringStreet<F extends StreetFeature>(
  features: readonly F[],
  lng: number,
  lat: number,
  street: string | undefined,
  maxMeters: number,
  streetMaxMeters: number,
): Nearest<F> | null {
  if (street) {
    const onStreet = features.filter((f) => {
      const name = f.properties?.street;
      return typeof name === "string" && sameStreet(name, street);
    });
    const best = nearestFeature(onStreet, lng, lat, streetMaxMeters);
    if (best) return best;
  }
  return nearestFeature(features, lng, lat, maxMeters);
}
