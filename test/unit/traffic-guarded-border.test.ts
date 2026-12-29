/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { GUARDED_COST, limitRooms } from "../../src/ops/paths";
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

describe("ops traffic penalizes borders facing guarded or closed neighbors", () => {
  const g = global as any;
  const beforeGlobals = {
    Creep: g.Creep,
    Game: g.Game,
    PathFinder: g.PathFinder,
    FIND_CREEPS: g.FIND_CREEPS,
    WORK: g.WORK,
    MOVE: g.MOVE
  };

  let exitsByRoom: Record<string, Partial<Record<string, string>> | null>;
  let wallAt: (room: string, x: number, y: number) => boolean;
  let rooms: Record<string, any>;

  function costCallbackFor(fromRoom: string, goalRoom: string): (room: string, matrix: Matrix) => Matrix {
    let asked: any;
    const creep = new g.Creep();
    creep.pos = { roomName: fromRoom, x: 25, y: 10 };
    creep.moveTo({ roomName: goalRoom, x: 25, y: 25 }, { maxRooms: 1 });
    asked = creep._asked;
    return asked.costCallback;
  }

  beforeEach(() => {
    g.FIND_CREEPS = 101;
    g.WORK = "work";
    g.MOVE = "move";
    g.Creep = class {
      public id = "me";
      public pos = { roomName: "W1N0", x: 25, y: 10 };
      public memory = { job: "" };
      public _asked: any;
      public move(): number {
        return 0;
      }
      public moveTo(_: unknown, opts: unknown): number {
        this._asked = opts;
        return 0;
      }
    };
    for (const verb of ["harvest", "upgradeController", "build", "repair", "withdraw", "pickup", "transfer"])
      g.Creep.prototype[verb] = () => 0;
    exitsByRoom = {
      W1N0: { "1": "W1N1", "3": "W0N0", "5": "W1S1", "7": "W2N0" }
    };
    wallAt = (_room, x, y) => (x === 0 || x === 49) && (y === 0 || y === 49);
    rooms = {
      W1N0: { find: () => [] }
    };
    g.PathFinder = { CostMatrix: Matrix };
    g.Game = {
      rooms,
      map: {
        describeExits: (room: string) => (room in exitsByRoom ? exitsByRoom[room] : null),
        getRoomTerrain: (room: string) => ({ get: (x: number, y: number) => (wallAt(room, x, y) ? 1 : 0) })
      }
    };
    installTraffic();
  });

  afterEach(() => {
    limitRooms([], {});
    Object.assign(g, beforeGlobals);
  });

  it("penalizes walkable border tiles facing a guarded neighbor without touching walls or open/goal exits", () => {
    limitRooms([], { W1N1: [{ x: 12, y: 12 }] });
    const costs = costCallbackFor("W1N0", "W0N0");
    const incoming = new Matrix();
    const out = costs("W1N0", incoming);

    assert.equal(incoming.clones, 0);
    assert.strictEqual(out, incoming);
    assert.equal(out.get(39, 0), 2 * GUARDED_COST);
    assert.equal(out.get(0, 0), 0);
    assert.equal(out.get(49, 0), 0);
    for (let i = 1; i < 49; i++) {
      assert.equal(out.get(i, 0), 2 * GUARDED_COST);
      assert.equal(out.get(49, i), 0);
      assert.equal(out.get(i, 49), 0);
      assert.equal(out.get(0, i), 0);
    }
  });

  it("penalizes walkable border tiles facing a closed neighbor with 255 and keeps walls at 0", () => {
    limitRooms(["W1N1"], {});
    wallAt = (_room, x, y) => y === 0 && (x === 0 || x === 10 || x === 49);
    const costs = costCallbackFor("W1N0", "W0N0");
    const incoming = new Matrix();
    const out = costs("W1N0", incoming);

    assert.equal(incoming.clones, 0);
    assert.equal(out.get(39, 0), 255);
    assert.equal(out.get(10, 0), 0);
    assert.equal(out.get(0, 0), 0);
    assert.equal(out.get(49, 0), 0);
    for (let i = 1; i < 49; i++) {
      assert.equal(out.get(49, i), 0);
      assert.equal(out.get(i, 49), 0);
      assert.equal(out.get(0, i), 0);
    }
  });

  it("leaves border tiles unpenalized when the guarded or closed neighbor is goalRoom", () => {
    limitRooms(["W2N0"], { W1N1: [{ x: 12, y: 12 }] });

    const toGuarded = costCallbackFor("W1N0", "W1N1")("W1N0", new Matrix());
    assert.equal(toGuarded.get(25, 0), 0);
    assert.equal(toGuarded.get(0, 25), 255);

    const toClosed = costCallbackFor("W1N0", "W2N0")("W1N0", new Matrix());
    assert.equal(toClosed.get(0, 25), 0);
    assert.equal(toClosed.get(25, 0), 2 * GUARDED_COST);
  });

  it("preserves higher existing costs and prevents creeps on border tiles from lowering the penalty", () => {
    limitRooms(["W2N0"], { W1N1: [{ x: 12, y: 12 }] });
    rooms.W1N0 = {
      find: () => [
        {
          id: "hauler1",
          my: true,
          pos: { roomName: "W1N0", x: 39, y: 0 },
          memory: { job: "haul:src:1" },
          getActiveBodyparts: (part: string) => (part === "move" ? 1 : 0)
        },
        {
          id: "hauler2",
          my: true,
          pos: { roomName: "W1N0", x: 0, y: 20 },
          memory: { job: "haul:src:2" },
          getActiveBodyparts: (part: string) => (part === "move" ? 1 : 0)
        }
      ]
    };
    const incoming = new Matrix();
    incoming.set(20, 0, 255);
    const out = costCallbackFor("W1N0", "W0N0")("W1N0", incoming);

    assert.equal(out.get(20, 0), 255);
    assert.equal(out.get(39, 0), 2 * GUARDED_COST);
    assert.equal(out.get(0, 20), 255);
  });

  it("penalizes facing borders even when roomName is not visible", () => {
    limitRooms(["W2N0"], { W1N1: [{ x: 12, y: 12 }] });
    delete rooms.W1N0;
    const out = costCallbackFor("W0N0", "W0N1")("W1N0", new Matrix());
    assert.equal(out.get(25, 0), 2 * GUARDED_COST);
    assert.equal(out.get(0, 25), 255);
    assert.equal(out.get(49, 25), 0);
  });

  it("handles missing or null describeExits cleanly", () => {
    limitRooms(["W1N1"], {});
    exitsByRoom.W1N0 = null;
    const outNull = costCallbackFor("W1N0", "W0N0")("W1N0", new Matrix());
    assert.equal(outNull.get(25, 0), 0);

    delete g.Game.map.describeExits;
    const outMissing = costCallbackFor("W1N0", "W0N0")("W1N0", new Matrix());
    assert.equal(outMissing.get(25, 0), 0);
  });
});
