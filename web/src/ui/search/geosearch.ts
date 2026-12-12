// NYC GeoSearch: NYC Planning's free address search (https://geosearch.planninglabs.nyc).
// It only knows NYC addresses, needs no key, and returns GeoJSON points.

// It's a free city service with no uptime guarantee. If it's down, search shows an error and
// "use my location" still works. Decided 2026-12-11: no backup geocoder for the MVP.
export const GEOSEARCH_URL =
  "https://geosearch.planninglabs.nyc/v2/autocomplete";

/** Don't search until the user has typed this many characters. */
export const MIN_QUERY_LENGTH = 3;

export interface SearchResult {
  /** What the user sees, e.g. "200 West 86 Street, Manhattan". */
  label: string;
  lng: number;
  lat: number;
  /** The street the address is on, as GeoSearch spells it ("WEST 86 STREET"), if known. */
  street?: string;
}

interface GeoSearchFeature {
  geometry?: { type?: string; coordinates?: unknown };
  properties?: {
    name?: string;
    borough?: string;
    label?: string;
    street?: string;
  };
}

/**
 * The street of a result: GeoSearch's own `street`, or else the name minus a leading
 * house number ("200 WEST 86 STREET" -> "WEST 86 STREET", "12-34 31 AVE" -> "31 AVE").
 * Undefined for places that aren't addresses (e.g. "CENTRAL PARK").
 */
export function streetOf(props: {
  name?: string;
  street?: string;
}): string | undefined {
  if (props.street?.trim()) return props.street.trim();
  const match = /^\d+[A-Z]?(?:-\d+[A-Z]?)?\s+(.+)$/i.exec(
    props.name?.trim() ?? "",
  );
  return match?.[1];
}

/** "200 WEST 86 STREET" -> "200 West 86 Street". GeoSearch names come in all caps. */
export function titleCase(text: string): string {
  return text.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/** Turns a GeoSearch response into results, skipping anything without a usable point. */
export function parseResults(json: unknown, limit = 6): SearchResult[] {
  const features = (json as { features?: unknown })?.features;
  if (!Array.isArray(features)) return [];

  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const f of features as GeoSearchFeature[]) {
    const coords = f?.geometry?.coordinates;
    if (f?.geometry?.type !== "Point" || !Array.isArray(coords)) continue;
    const [lng, lat] = coords;
    if (typeof lng !== "number" || typeof lat !== "number") continue;

    const props = f.properties ?? {};
    const name = props.name ?? props.label?.split(",")[0];
    if (!name) continue;
    const label = props.borough
      ? `${titleCase(name)}, ${props.borough}`
      : titleCase(name);
    if (seen.has(label)) continue;
    seen.add(label);

    const street = streetOf({ ...props, name });
    results.push(street ? { label, lng, lat, street } : { label, lng, lat });
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * Looks up addresses matching `text`. Pass an AbortSignal so a newer keystroke can
 * cancel an older, slower request. Throws on network or server errors.
 */
export async function searchAddresses(
  text: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<SearchResult[]> {
  const query = text.trim();
  if (query.length < MIN_QUERY_LENGTH) return [];
  const url = `${GEOSEARCH_URL}?text=${encodeURIComponent(query)}`;
  const response = await fetchFn(url, { signal });
  if (!response.ok) {
    throw new Error(`Address search failed (${response.status})`);
  }
  return parseResults(await response.json());
}
