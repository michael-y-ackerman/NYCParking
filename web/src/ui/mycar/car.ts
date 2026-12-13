// The parked car (W29): which curb, when, and that curb's hourly risk, saved in the
// browser's localStorage. It never leaves the device.

import { HOURS_PER_WEEK, hourKey, type BlockFaceProps } from "../../risk";

export const STORAGE_KEY = "nycparking.car";

export interface ParkedCar {
  /** Format version, so a later change can read or drop old saves. */
  v: 1;
  /** Block-face id. */
  id: string;
  /** The curb's street name, e.g. "Amsterdam Ave" (for reopening it). */
  street: string;
  /** Heading, e.g. "Amsterdam Ave, west side". */
  title: string;
  /** A point on the curb. */
  lng: number;
  lat: number;
  /** When the user tapped "I parked here" (ms since 1970). */
  parkedAt: number;
  /** The curb's 168 hourly chances, so the card works before (or without) the map tiles. */
  hourly: number[];
}

/** What the browser storage offers; a small part of Storage, so tests can fake it. */
export type CarStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function carFromSpot(
  props: BlockFaceProps,
  title: string,
  lng: number,
  lat: number,
  parkedAt: Date,
): ParkedCar {
  return {
    v: 1,
    id: String(props.id),
    street: String(props.street ?? ""),
    title,
    lng,
    lat,
    parkedAt: parkedAt.getTime(),
    hourly: Array.from({ length: HOURS_PER_WEEK }, (_, i) => {
      const p = Number(props[hourKey(i)] ?? 0);
      return Number.isFinite(p) ? p : 0;
    }),
  };
}

/** The saved car, or null if there is none (or the save is unreadable). */
export function loadCar(storage: CarStorage | null): ParkedCar | null {
  try {
    const text = storage?.getItem(STORAGE_KEY);
    if (!text) return null;
    const car = JSON.parse(text) as Partial<ParkedCar>;
    if (
      car.v !== 1 ||
      typeof car.id !== "string" ||
      typeof car.title !== "string" ||
      typeof car.street !== "string" ||
      !Number.isFinite(car.lng) ||
      !Number.isFinite(car.lat) ||
      !Number.isFinite(car.parkedAt) ||
      !Array.isArray(car.hourly) ||
      car.hourly.length !== HOURS_PER_WEEK ||
      !car.hourly.every((p) => typeof p === "number" && Number.isFinite(p))
    ) {
      return null;
    }
    return car as ParkedCar;
  } catch {
    return null;
  }
}

/** Save the car. Returns false if the browser refuses (private mode, storage full). */
export function saveCar(storage: CarStorage | null, car: ParkedCar): boolean {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(car));
    return storage !== null;
  } catch {
    return false;
  }
}

export function clearCar(storage: CarStorage | null): void {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do: there's no save we could remove.
  }
}

/** window.localStorage, or null where the browser blocks it. */
export function browserStorage(): CarStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
