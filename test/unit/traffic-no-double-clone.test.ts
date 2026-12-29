/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { limitRooms } from "../../src/ops/paths";
import { setPerils } from "../../src/ops/perils";
import { installTraffic } from "../../src/ops/traffic";

class Matrix {
  private readonly at = new Map<string, number>();
  public clones = 0;
  public get = (x: number, y: number): number => this.at.get(`${x},${y}`) ?? 0;
  public set = (x: number, y: number, cost: number): void => void this.at.set(`${x},${y}`, cost);
  public clone = (): Matrix => {
    this.clones++;
    const copy = new Matrix();
    for (const [k, v] of this.at) copy.at.set(k, v);
    return copy;
  };
}

function makeCreep(
  id: string,
  x: number,
  y: number,
  opts: { my?: boolean; job?: string; arrived?: boolean; work?: number; move?: number } = {}
): any {
  const work = opts.work ?? 0;
  const move = opts.move ?? 1;
  return {
    id,
    my: opts.my ?? true,
    pos: { roomName: "W7N7", x, y },
    memory: { job: opts.job ?? "", arrived: opts.arrived ?? false },
    getActiveBodyparts: (part: string) => (part === "work" ? work : part === "move" ? move : 0)
  };
}

describe("ops traffic costCallback avoids redundant clone", () => {
  const g = global as any;
  const beforeGlobals = {
    Creep: g.Creep,
    Game: g.Game,
    PathFinder: g.PathFinder,
    FIND_CREEPS: g.FIND_CREEPS,
    WORK: g.WORK,
    MOVE: g.MOVE
  };
  let costs: (room: string, matrix: Matrix) => Matrix;

  before(() => {
    let asked: any;
    g.FIND_CREEPS = 101;
    g.WORK = "work";
    g.MOVE = "move";
    g.Creep = class {
      public id = "me";
      public pos = { roomName: "W7N7", x: 10, y: 10 };
      public memory = { job: "" };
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
    const creeps = [
      makeCreep("me", 10, 10),
      makeCreep("hauler", 12, 10, { work: 0, move: 1 }),
      makeCreep("heavy", 14, 10, { work: 5, move: 1 }),
      makeCreep("miner", 16, 10, { job: "mine:s1", arrived: true, work: 5, move: 1 }),
      makeCreep("hostile", 18, 10, { my: false, work: 0, move: 1 })
    ];
    g.PathFinder = { CostMatrix: Matrix };
    g.Game = {
      rooms: {
        W7N7: { find: () => creeps }
      },
      map: { getRoomTerrain: () => ({ get: (x: number) => (x === 24 ? 1 : 0) }) }
    };
    installTraffic();
    limitRooms([], { W6N7: [{ x: 25, y: 25 }] });
    setPerils(new Map([["W7N7", { from: [], tiles: new Set([30 * 50 + 30]) }]]));
    new g.Creep().moveTo({ roomName: "W7N7", x: 20, y: 20 });
    costs = asked.costCallback;
  });

  after(() => {
    limitRooms([], {});
    setPerils(new Map());
    Object.assign(g, beforeGlobals);
  });

  it("mutates the incoming matrix in place without calling clone() for a visible room", () => {
    const incoming = new Matrix();
    const out = costs("W7N7", incoming);
    assert.equal(incoming.clones, 0);
    assert.strictEqual(out, incoming);
    assert.equal(out.get(10, 10), 0);
    assert.equal(out.get(12, 10), 4);
    assert.equal(out.get(14, 10), 24);
    assert.equal(out.get(16, 10), 255);
    assert.equal(out.get(18, 10), 255);
    assert.equal(out.get(30, 30), 100);
  });

  it("mutates the incoming matrix in place without calling clone() for a guarded invisible room", () => {
    const incoming = new Matrix();
    const out = costs("W6N7", incoming);
    assert.equal(incoming.clones, 0);
    assert.strictEqual(out, incoming);
    assert.isAbove(out.get(26, 25), 100);
    assert.isBelow(out.get(26, 25), 255);
    assert.equal(out.get(24, 25), 0);
  });
});
