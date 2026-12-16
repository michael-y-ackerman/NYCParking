import { describe, expect, it } from "vitest";
import type { BlockFaceProps } from "../../risk";
import { findOppositeCurb, inSideOrder } from "./sides";

function curb(
  id: string,
  side: BlockFaceProps["side"],
  from: string | null,
  to: string | null,
  lat = 40.78,
  street = "W 79th St",
) {
  const properties: BlockFaceProps = {
    id,
    street,
    side,
    from_street: from,
    to_street: to,
    conf: 2,
    h: "",
  };
  return {
    properties,
    geometry: {
      type: "LineString",
      coordinates: [
        [-73.978, lat],
        [-73.976, lat],
      ],
    },
  };
}

const south = curb("1R", "S", "Columbus Ave", "Amsterdam Ave");
const north = curb("1L", "N", "Amsterdam Ave", "Columbus Ave", 40.7802);

const opposite = (features: ReturnType<typeof curb>[], from = south) =>
  findOppositeCurb(features, from.properties, -73.977, 40.78)?.properties.id ??
  null;

describe("findOppositeCurb", () => {
  it("finds the facing curb, whose ends are listed the other way round", () => {
    expect(opposite([south, north])).toBe("1L");
  });

  it("ignores other blocks, other streets and the curb itself", () => {
    expect(
      opposite([
        south,
        curb("2L", "N", "Columbus Ave", "Central Park W"),
        curb("3L", "N", "Amsterdam Ave", "Columbus Ave", 40.78, "W 80th St"),
      ]),
    ).toBeNull();
  });

  it("ignores a block with the same names far away, as in another borough", () => {
    expect(
      opposite([curb("9L", "N", "Amsterdam Ave", "Columbus Ave", 40.7)]),
    ).toBeNull();
  });

  it("pairs dead ends by side (Broadway at W 73rd has four such curbs)", () => {
    const west = curb("4L", "W", null, "W 73rd St");
    const others = [
      curb("5L", "N", "W 73rd St", null),
      curb("5R", "S", null, "W 73rd St"),
      curb("4R", "E", "W 73rd St", null),
    ];
    expect(opposite(others, west)).toBe("4R");
  });
});

describe("inSideOrder", () => {
  it("lists north before south and west before east", () => {
    const order = (a: BlockFaceProps["side"], b: BlockFaceProps["side"]) =>
      inSideOrder([{ props: { side: a } }, { props: { side: b } }]).map(
        (c) => c.props.side,
      );
    expect(order("S", "N")).toEqual(["N", "S"]);
    expect(order("E", "W")).toEqual(["W", "E"]);
  });
});
