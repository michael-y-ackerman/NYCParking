import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { RISK_SAMPLE_URL, RISK_SOURCE_LAYER } from "../risk";
import {
  addRiskLayer,
  chooseRiskData,
  RISK_LAYER_ID,
  RISK_SOURCE_ID,
  riskColorExpression,
  setRiskHour,
  type RiskData,
} from "./riskLayer";

const TILES: RiskData = {
  kind: "tiles",
  url: "http://localhost:5173/tiles/risk.pmtiles",
};
const SAMPLE: RiskData = { kind: "sample", url: RISK_SAMPLE_URL };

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

describe("chooseRiskData", () => {
  it("uses the real tiles by default", () => {
    expect(chooseRiskData("", TILES.url)).toEqual(TILES);
    expect(chooseRiskData("?risk=tiles&x=1", TILES.url)).toEqual(TILES);
  });

  it("uses the fake sample with ?risk=sample", () => {
    expect(chooseRiskData("?x=1&risk=sample", TILES.url)).toEqual(SAMPLE);
  });
});

describe("addRiskLayer", () => {
  it("adds the PMTiles source and puts the layer under the first label layer", () => {
    const map = fakeMap([
      { id: "water", type: "fill" },
      { id: "roads", type: "line" },
      { id: "road-labels", type: "symbol" },
      { id: "places", type: "symbol" },
    ]);
    addRiskLayer(map as unknown as MapLibreMap, 5, TILES);

    expect(map.addSource).toHaveBeenCalledWith(
      RISK_SOURCE_ID,
      expect.objectContaining({
        type: "vector",
        url: `pmtiles://${TILES.url}`,
        promoteId: "id",
      }),
    );
    const [layer, beforeId] = map.addLayer.mock.calls[0];
    expect(layer.id).toBe(RISK_LAYER_ID);
    expect(layer.source).toBe(RISK_SOURCE_ID);
    expect(layer["source-layer"]).toBe(RISK_SOURCE_LAYER);
    expect(beforeId).toBe("road-labels");
  });

  it("adds the GeoJSON sample without a source layer", () => {
    const map = fakeMap([]);
    addRiskLayer(map as unknown as MapLibreMap, 5, SAMPLE);

    expect(map.addSource).toHaveBeenCalledWith(RISK_SOURCE_ID, {
      type: "geojson",
      data: RISK_SAMPLE_URL,
    });
    expect(map.addLayer.mock.calls[0][0]).not.toHaveProperty("source-layer");
  });

  it("adds the layer on top when the style has no labels", () => {
    const map = fakeMap([{ id: "water", type: "fill" }]);
    addRiskLayer(map as unknown as MapLibreMap, 0, TILES);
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
