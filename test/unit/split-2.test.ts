import { assert } from "chai";
import { Door, Place, TerrainOf, limitRooms, tripBetween } from "../../src/ops/paths";

type Paint = (x: number, y: number) => string;
const bordered: Paint = (x, y) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".");
const world = (rooms: Record<string, Paint>): TerrainOf => {
  const mask: Record<string, number> = { ".": 0, "#": 1, "~": 2 };
  return name => (rooms[name] ? (x, y) => mask[rooms[name](x, y)] : undefined);
};
const at = (room: string, x: number, y: number): Place => ({ room, x, y });
const portal = (from: Place, to: Place, closes?: number): Door => ({ ...from, to, ...(closes !== undefined ? { closes } : {}) });

describe("SPLIT-2 (tripBetween openAt)", () => {
  const open = world({ W0N0: bordered, E30N0: bordered, W40S9: bordered });

  afterEach(() => limitRooms([], {}));

  it("rejects a single portal closing on or before openAt and allows it when closing later", () => {
    limitRooms([], {}, [portal(at("W0N0", 20, 10), at("E30N0", 30, 30), 700)]);
    assert.isDefined(tripBetween(open, "W0N0", "E30N0"));
    assert.isUndefined(tripBetween(open, "W0N0", "E30N0", 700));
    assert.isUndefined(tripBetween(open, "W0N0", "E30N0", 1600));
    assert.isDefined(tripBetween(open, "W0N0", "E30N0", 699));
  });

  it("falls back to a permanent parallel portal when the closing one expires too soon", () => {
    const soon = portal(at("W0N0", 20, 10), at("E30N0", 30, 30), 700);
    const lasting = portal(at("W0N0", 21, 10), at("E30N0", 31, 30));
    limitRooms([], {}, [soon, lasting]);
    const trip = tripBetween(open, "W0N0", "E30N0", 1600);
    assert.isDefined(trip);
    assert.equal(trip?.by?.x, 21);
  });

  it("rejects a chained portal route when the second hop closes before openAt", () => {
    const first = portal(at("W0N0", 20, 10), at("E30N0", 30, 30));
    const second = portal(at("E30N0", 40, 30), at("W40S9", 5, 5), 1000);
    limitRooms([], {}, [first, second]);
    assert.isDefined(tripBetween(open, "W0N0", "W40S9"));
    assert.isUndefined(tripBetween(open, "W0N0", "W40S9", 1000));
  });

  it("keeps overland routes open even when a portal shortcut closes before openAt", () => {
    const middle = (y: number) => y >= 20 && y <= 30;
    const both: Paint = (x, y) => (middle(y) && x % 49 === 0 ? "." : bordered(x, y));
    const row = world({ W0N0: both, W1N0: both, W2N0: both, W3N0: both });
    limitRooms([], {}, [portal(at("W0N0", 25, 20), at("W3N0", 25, 20), 700)]);
    assert.equal(tripBetween(row, "W0N0", "W3N0")?.by?.room, "W0N0");
    const land = tripBetween(row, "W0N0", "W3N0", 1600);
    assert.isDefined(land);
    assert.isUndefined(land?.by);
  });

  it("updates cached doors when a portal gains or changes its closing tick", () => {
    const p = at("W0N0", 20, 10);
    const to = at("E30N0", 30, 30);
    assert.isTrue(limitRooms([], {}, [portal(p, to)]));
    assert.isDefined(tripBetween(open, "W0N0", "E30N0", 1600));
    assert.isTrue(limitRooms([], {}, [portal(p, to, 700)]));
    assert.isUndefined(tripBetween(open, "W0N0", "E30N0", 1600));
    assert.isFalse(limitRooms([], {}, [portal(p, to, 700)]));
  });
});
