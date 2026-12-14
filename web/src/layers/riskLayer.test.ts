// MapLibre's own expression engine (a dependency of maplibre-gl), so the tests evaluate the
// stay-risk expression exactly as the map does.
import { createExpression } from "@maplibre/maplibre-gl-style-spec";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import {
  hourlyRisk,
  HOURS_PER_WEEK,
  packHourly,
  RISK_MIN_ZOOM,
  RISK_SAMPLE_URL,
  RISK_SOURCE_LAYER,
  stayRisk,
  type BlockFaceProps,
} from "../risk";
import {
  addRiskLayer,
  chooseRiskData,
  hourRisk,
  RISK_CASING_LAYER_ID,
  RISK_LAYER_ID,
  RISK_SOURCE_ID,
  riskColorExpression,
  setRiskHour,
  setRiskStay,
  stayRiskExpression,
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
  it("reads the given hour's character of the packed string", () => {
    expect(JSON.stringify(riskColorExpression(9))).toContain(",9,10]");
  });

  it("wraps hours past the end of the week", () => {
    expect(JSON.stringify(riskColorExpression(170))).toContain(",2,3]");
  });

  it("has color stops in increasing order", () => {
    const stops = riskColorExpression(0).slice(3);
    const inputs = stops.filter((_, i) => i % 2 === 0) as number[];
    expect(inputs).toEqual([...inputs].sort((a, b) => a - b));
  });
});

/** A block-face with made-up hourly risks (some hours missing, to test the 0 fallback). */
function fakeBlockFace(): BlockFaceProps {
  const props = {
    id: "1-L",
    street: "BROADWAY",
    from_street: "W 86 ST",
    to_street: "W 87 ST",
    side: "E",
    conf: 2,
    h: packHourly(
      Array.from({ length: HOURS_PER_WEEK }, (_, h) => ((h * 37) % 100) / 120), // 0 to ~0.83
    )
      .split("")
      .map((c, h) => (h % 11 === 3 ? " " : c)) // a bad character: counts as 0
      .join(""),
  } as BlockFaceProps;
  return props;
}

/** Evaluate a numeric MapLibre expression for one feature, as the map would. */
function evaluate(
  expression: ReturnType<typeof stayRiskExpression>,
  props: BlockFaceProps,
): number {
  const parsed = createExpression(expression, "layers[0].paint.line-color");
  if (parsed.result !== "success") {
    throw new Error(parsed.value.map((e) => e.message).join("; "));
  }
  return parsed.value.evaluate({ zoom: 15 }, {
    type: "LineString",
    properties: props,
  } as never) as number;
}

describe("stayRiskExpression", () => {
  const props = fakeBlockFace();
  const stays: [number, number][] = [
    [0, 1],
    [9, 0.25],
    [9, 0.5],
    [9, 2],
    [14, 3],
    [3, 4], // starts on a missing hour
    [100, 6],
    [20, 8], // overnight
    [160, 12], // wraps past h167 to h0
    [167, 24], // wraps, one full day
    [40, 2.5], // partial last hour after full hours
  ];

  it.each(stays)("matches stayRisk() from hour %d for %d h", (start, hours) => {
    expect(evaluate(stayRiskExpression(start, hours), props)).toBeCloseTo(
      stayRisk(props, start, hours),
      12,
    );
  });

  it("is exactly the start hour's value for a 1-hour stay", () => {
    expect(stayRiskExpression(9, 1)).toEqual(hourRisk(9));
    expect(evaluate(stayRiskExpression(9, 1), props)).toBeCloseTo(
      hourlyRisk(props, 9),
      12,
    );
  });

  it("reads each hour of a 24-hour stay once, wrapping past the end of the week", () => {
    const json = JSON.stringify(stayRiskExpression(160, 24));
    expect(json.match(/"slice"/g)).toHaveLength(24);
    expect(json).toContain(",167,168]");
    expect(json).toContain(",0,1]");
    expect(json).toContain(",15,16]");
    expect(json).not.toContain(",16,17]");
  });

  it("is 0 for a stay of no time", () => {
    expect(stayRiskExpression(9, 0)).toBe(0);
  });

  it("caps stays at one week", () => {
    const json = JSON.stringify(stayRiskExpression(0, 1000));
    expect(json.match(/"slice"/g)).toHaveLength(HOURS_PER_WEEK);
  });

  it("is a valid color expression for every stay length", () => {
    for (const [start, hours] of stays) {
      const parsed = createExpression(
        riskColorExpression(start, hours),
        "layers[0].paint.line-color",
        {
          type: "color",
        } as never,
      );
      expect(parsed.result).toBe("success");
    }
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
    // The white outline goes in first, so it draws under the risk lines.
    const [[casing, casingBefore], [layer, beforeId]] = map.addLayer.mock.calls;
    expect(casing.id).toBe(RISK_CASING_LAYER_ID);
    expect(casing["source-layer"]).toBe(RISK_SOURCE_LAYER);
    expect(layer.id).toBe(RISK_LAYER_ID);
    expect(layer.source).toBe(RISK_SOURCE_ID);
    expect(layer["source-layer"]).toBe(RISK_SOURCE_LAYER);
    expect(casingBefore).toBe("road-labels");
    expect(beforeId).toBe("road-labels");
    // Curbs only when zoomed in, where the tiles have them.
    expect(casing.minzoom).toBe(RISK_MIN_ZOOM);
    expect(layer.minzoom).toBe(RISK_MIN_ZOOM);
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

describe("setRiskStay", () => {
  it("recolors the layer for the whole stay", () => {
    const map = fakeMap([]);
    setRiskStay(map as unknown as MapLibreMap, 30, 8);
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      RISK_LAYER_ID,
      "line-color",
      riskColorExpression(30, 8),
    );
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
