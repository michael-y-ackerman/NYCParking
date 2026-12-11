// "Use my location": asks the browser for the user's position.
// The position stays in the browser; it's never sent to a server.

export type Bounds = [[number, number], [number, number]];

export interface Position {
  lng: number;
  lat: number;
  /** Rough accuracy in meters, as reported by the device. */
  accuracy: number;
}

/** Thrown with a message that can be shown to the user as-is. */
export class LocateError extends Error {}

// Numeric codes from the GeolocationPositionError spec.
const PERMISSION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;
const TIMEOUT = 3;

/** Plain-English message for a geolocation error code. */
export function locateErrorMessage(code: number): string {
  switch (code) {
    case PERMISSION_DENIED:
      return "Location is blocked. Allow it in your browser settings, or search for an address.";
    case POSITION_UNAVAILABLE:
      return "Couldn't find your location. Try again, or search for an address.";
    case TIMEOUT:
      return "Finding your location took too long. Try again, or search for an address.";
    default:
      return "Couldn't get your location. Search for an address instead.";
  }
}

export function isInside(bounds: Bounds, lng: number, lat: number): boolean {
  const [[west, south], [east, north]] = bounds;
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

/** Resolves with the user's position, or rejects with a LocateError. */
export function locateUser(
  geolocation: Geolocation | null | undefined = globalThis.navigator
    ?.geolocation,
): Promise<Position> {
  return new Promise((resolve, reject) => {
    if (!geolocation) {
      reject(
        new LocateError(
          "This browser can't share your location. Search for an address instead.",
        ),
      );
      return;
    }
    geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lng: pos.coords.longitude,
          lat: pos.coords.latitude,
          accuracy: pos.coords.accuracy,
        }),
      (err) => reject(new LocateError(locateErrorMessage(err.code))),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  });
}
