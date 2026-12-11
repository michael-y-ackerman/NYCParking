import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { RISK_SAMPLE_URL } from "../risk";
import {
  addRiskLayer,
  RISK_LAYER_ID,
  RISK_SOURCE_ID,
  riskColorExpression,
  setRiskHour,
} from "./riskLayer";

function fakeMap(layers: { id: string; type: string }[]) {
  return {
    getStyle: () => ({ layers }),
    addSource: vi.fn(),
    addLayer: vi.fn(),
    setPaintProperty: vi.fn(),
  };
}

describe("riskColorExpression", () => {
  it("reads the property for the given hour", () => {
    expect(JSON.stringify(riskColorExpression(9))).toContain('["get","h9"]');
  });

  it("wraps hours past the end of the week", () => {
    expect(JSON.stringify(riskColorExpression(170))).toContain('["get","h2"]');
  });

  it("has color stops in increasing order", () => {
    const stops = riskColorExpression(0).slice(3);
    const inputs = stops.filter((_, i) => i % 2 === 0) as number[];
    expect(inputs).toEqual([...inputs].sort((a, b) => a - b));
  });
});

describe("addRiskLayer", () => {
  it("adds the sample source and puts the layer under the first label layer", () => {
    const map = fakeMap([
      { id: "water", type: "fill" },
      { id: "roads", type: "line" },
      { id: "road-labels", type: "symbol" },
      { id: "places", type: "symbol" },
    ]);
    addRiskLayer(map as unknown as MapLibreMap, 5);

    expect(map.addSource).toHaveBeenCalledWith(RISK_SOURCE_ID, {
      type: "geojson",
      data: RISK_SAMPLE_URL,
    });
    const [layer, beforeId] = map.addLayer.mock.calls[0];
    expect(layer.id).toBe(RISK_LAYER_ID);
    expect(layer.source).toBe(RISK_SOURCE_ID);
    expect(beforeId).toBe("road-labels");
  });

  it("adds the layer on top when the style has no labels", () => {
    const map = fakeMap([{ id: "water", type: "fill" }]);
    addRiskLayer(map as unknown as MapLibreMap, 0);
    expect(map.addLayer.mock.calls[0][1]).toBeUndefined();
  });
});

describe("setRiskHour", () => {
  it("recolors the layer for the new hour", () => {
    const map = fakeMap([]);
    setRiskHour(map as unknown as MapLibreMap, 30);
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      RISK_LAYER_ID,
      "line-color",
      riskColorExpression(30),
    );
  });
});
