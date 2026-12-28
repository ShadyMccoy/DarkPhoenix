/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { limitRooms } from "../../src/ops/paths";
import { installTraffic } from "../../src/ops/traffic";

class Matrix {
  private readonly at = new Map<string, number>();
  public get = (x: number, y: number): number => this.at.get(`${x},${y}`) ?? 0;
  public set = (x: number, y: number, cost: number): void => void this.at.set(`${x},${y}`, cost);
  public clone = (): Matrix => {
    const copy = new Matrix();
    for (const [k, v] of this.at) copy.at.set(k, v);
    return copy;
  };
}

describe("ops path costs among keepers", () => {
  const g = global as any;
  const before_ = { Creep: g.Creep, Game: g.Game, PathFinder: g.PathFinder };
  let costs: (room: string, matrix: Matrix) => Matrix;

  before(() => {
    let asked: any;
    g.Creep = class {
      public id = "me";
      public pos = { roomName: "W7N7" };
      public move(): number {
        return 0;
      }
      public moveTo(_: unknown, opts: unknown): number {
        asked = opts;
        return 0;
      }
    };
    for (const verb of ["harvest", "upgradeController", "build", "repair", "withdraw", "pickup", "transfer"])
      g.Creep.prototype[verb] = () => 0;
    g.PathFinder = { CostMatrix: Matrix };
    g.Game = { rooms: {}, map: { getRoomTerrain: () => ({ get: (x: number) => (x === 24 ? 1 : 0) }) } };
    installTraffic();
    limitRooms(["W5N7"], { W6N7: [{ x: 25, y: 25 }] });
    new g.Creep().moveTo({ roomName: "W3N7", x: 25, y: 25 });
    costs = asked.costCallback;
  });

  after(() => {
    limitRooms([], {});
    Object.assign(g, before_);
  });

  it("ground near a lair is dear, ground out of reach is not", () => {
    const out = costs("W6N7", new Matrix());
    assert.isAbove(out.get(26, 25), 100);
    assert.isBelow(out.get(26, 25), 255);
    assert.equal(out.get(31, 25), 0);
  });

  it("a wall near a lair stays a wall: any cost at all would let a path through it", () => {
    assert.equal(costs("W6N7", new Matrix()).get(24, 25), 0);
  });

  it("what already blocks a tile still does", () => {
    const blocked = new Matrix();
    blocked.set(26, 25, 255);
    assert.equal(costs("W6N7", blocked).get(26, 25), 255);
  });

  it("a closed room on the way has no way in", () => {
    const out = costs("W5N7", new Matrix());
    for (let i = 0; i < 50; i++) assert.equal(out.get(0, i) + out.get(i, 49), 510);
  });
});
