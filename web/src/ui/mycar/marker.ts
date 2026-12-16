// The car icon on the map where the user parked (W43). Drawn at every zoom, so the car can
// be found from far out; tapping it goes back to the car.

import { Marker, type Map as MapLibreMap } from "maplibre-gl";
import type { ParkedCar } from "./car";

/** A car seen from the front. Our own drawing. */
const CAR_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
  <path fill="currentColor" fill-rule="evenodd" d="M7.3 4h9.4c.9 0 1.7.6 1.9 1.4L20 10.2c.9.4 1.5 1.3 1.5 2.3V19c0 .6-.4 1-1 1h-1.6c-.6 0-1-.4-1-1v-1.3H6.1V19c0 .6-.4 1-1 1H3.5c-.6 0-1-.4-1-1v-6.500c0-1 .6-1.9 1.5-2.300l1.4-4.800C5.6 4.6 6.4 4 7.3 4Zm.3 2-1.2 4h11.200l-1.2-4H7.600ZM6.3 12.300a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm11.4 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z"/>
</svg>`;

export class CarMarker {
  private readonly map: MapLibreMap;
  private readonly onTap: () => void;
  private marker: Marker | null = null;
  private shown: ParkedCar | null = null;

  constructor(map: MapLibreMap, onTap: () => void) {
    this.map = map;
    this.onTap = onTap;
  }

  /** Put the icon at the car, or take it away with null. */
  show(car: ParkedCar | null): void {
    if (car === this.shown) return;
    this.shown = car;
    this.marker?.remove();
    this.marker = null;
    if (!car) return;
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "mycar-pin";
    pin.setAttribute("aria-label", `Your parked car: ${car.title}`);
    pin.innerHTML = CAR_SVG;
    pin.addEventListener("click", (e) => {
      // Not a tap on the street underneath.
      e.stopPropagation();
      this.onTap();
    });
    this.marker = new Marker({ element: pin, anchor: "bottom" })
      .setLngLat([car.lng, car.lat])
      .addTo(this.map);
  }
}
