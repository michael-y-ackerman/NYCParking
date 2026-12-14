import { describe, expect, it } from "vitest";
import { packHourly, type BlockFaceProps } from "../../risk";
import {
  carFromSpot,
  clearCar,
  loadCar,
  saveCar,
  STORAGE_KEY,
  type CarStorage,
} from "./car";

function memoryStorage(): CarStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const props = {
  id: "bf-1",
  street: "Amsterdam Ave",
  from_street: "W 79th St",
  to_street: "W 80th St",
  side: "W",
  conf: 2,
  h: packHourly(Array.from({ length: 168 }, (_, h) => (h === 8 ? 0.25 : 0))),
} as unknown as BlockFaceProps;

describe("parked car storage", () => {
  const car = carFromSpot(
    props,
    "Amsterdam Ave, west side",
    -73.97541,
    40.78712,
    new Date(Date.UTC(2026, 11, 14, 14)),
  );

  it("keeps all 168 hours, missing ones as 0", () => {
    expect(car.hourly).toHaveLength(168);
    expect(car.hourly[8]).toBe(0.25);
    expect(car.hourly[9]).toBe(0);
  });

  it("round-trips through storage", () => {
    const storage = memoryStorage();
    expect(saveCar(storage, car)).toBe(true);
    expect(loadCar(storage)).toEqual(car);
    clearCar(storage);
    expect(loadCar(storage)).toBeNull();
  });

  it("ignores broken or old saves", () => {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, "not json");
    expect(loadCar(storage)).toBeNull();
    storage.setItem(STORAGE_KEY, JSON.stringify({ ...car, v: 0 }));
    expect(loadCar(storage)).toBeNull();
    storage.setItem(STORAGE_KEY, JSON.stringify({ ...car, hourly: [1, 2] }));
    expect(loadCar(storage)).toBeNull();
  });

  it("copes when the browser blocks storage", () => {
    const blocked: CarStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadCar(blocked)).toBeNull();
    expect(saveCar(blocked, car)).toBe(false);
    expect(saveCar(null, car)).toBe(false);
    expect(() => clearCar(blocked)).not.toThrow();
  });
});
