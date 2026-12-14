// "Zoom in to see the risk": shown in the middle of the map while it's zoomed out past
// RISK_MIN_ZOOM, where the risk tiles have no curbs (C3: citywide, lower zooms would carry
// thousands of curbs per tile). Tapping it zooms in just far enough.

import type { Map as MapLibreMap } from "maplibre-gl";
import { RISK_MIN_ZOOM } from "../risk";
import "./zoomHint.css";

/** Where the button takes the map: a little past the first zoom with curbs. */
export const ZOOM_HINT_TARGET = RISK_MIN_ZOOM + 0.5;

/** True when the map is too far out to draw any curbs. */
export function needsZoomHint(zoom: number): boolean {
  return zoom < RISK_MIN_ZOOM;
}

/** Add the hint to a map; it shows and hides itself as the map zooms. */
export function addZoomHint(map: MapLibreMap): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "zoom-hint";
  button.textContent = "Zoom in to see the risk on each curb";
  button.addEventListener("click", () => {
    map.easeTo({ zoom: ZOOM_HINT_TARGET, essential: true });
  });
  const update = () => {
    button.hidden = !needsZoomHint(map.getZoom());
  };
  map.on("zoom", update);
  update();
  map.getContainer().append(button);
  return button;
}
