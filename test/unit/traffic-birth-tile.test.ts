/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { beginTraffic, installTraffic, resolveTraffic } from "../../src/ops/traffic";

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

describe("ops traffic guards stationary spawning birth tiles", () => {
  const g = global as any;
  const beforeGlobals = {
    Creep: g.Creep,
    Game: g.Game,
    PathFinder: g.PathFinder,
    FIND_CREEPS: g.FIND_CREEPS,
    WORK: g.WORK,
    MOVE: g.MOVE,
    OK: g.OK
  };

  let moveCalls: { name: string; dir: number }[];
  let creepsByName: Record<string, any>;
  let spawnsByName: Record<string, any>;

  function makeCreep(
    name: string,
    x: number,
    y: number,
    opts: { move?: number; work?: number; spawning?: boolean; job?: string; _move?: any } = {}
  ): any {
    const c = new g.Creep();
    c.id = name;
    c.name = name;
    c.my = true;
    c.spawning = opts.spawning ?? false;
    c.fatigue = 0;
    c.pos = { roomName: "W0N0", x, y };
    c.memory = { job: opts.job ?? "haul:terminal:t->spawn:W0N0", ...(opts._move ? { _move: opts._move } : {}) };
    c.store = { getUsedCapacity: () => 0 };
    c.getActiveBodyparts = (part: string) => (part === "move" ? opts.move ?? 1 : part === "work" ? opts.work ?? 0 : 0);
    return c;
  }

  function costCallbackFor(creep: any): (room: string, matrix: Matrix) => Matrix {
    creep.moveTo({ roomName: "W0N0", x: 18, y: 21 }, { maxRooms: 1 });
    return creep._asked.costCallback;
  }

  beforeEach(() => {
    moveCalls = [];
    creepsByName = {};
    spawnsByName = {};
    g.FIND_CREEPS = 101;
    g.WORK = "work";
    g.MOVE = "move";
    g.OK = 0;
    g.Creep = class {
      public name = "me";
      public _asked: any;
      public move(dir: number): number {
        moveCalls.push({ name: this.name, dir });
        return 0;
      }
      public moveTo(_: unknown, opts: unknown): number {
        this._asked = opts;
        return 0;
      }
    };
    for (const verb of ["harvest", "upgradeController", "build", "repair", "withdraw", "pickup", "transfer"])
      g.Creep.prototype[verb] = () => 0;
    g.PathFinder = { CostMatrix: Matrix };
    g.Game = {
      creeps: creepsByName,
      spawns: spawnsByName,
      rooms: {
        W0N0: { find: () => Object.values(creepsByName) }
      },
      map: { getRoomTerrain: () => ({ get: () => 0 }) }
    };
    installTraffic();
  });

  afterEach(() => {
    Object.assign(g, beforeGlobals);
  });

  it("marks a spawning MOVE===0 creep's birth tile as 255 in costCallback without cloning", () => {
    const baby = makeCreep("teller_new", 16, 23, { move: 0, spawning: true, job: "haul:spawn:W0N0->spawn:W0N0" });
    const hauler = makeCreep("hauler", 17, 23, { move: 2 });
    creepsByName[baby.name] = baby;
    creepsByName[hauler.name] = hauler;
    spawnsByName.Spawn4 = { pos: { roomName: "W0N0", x: 16, y: 23 }, spawning: { name: baby.name, directions: [2] } };

    const incoming = new Matrix();
    const out = costCallbackFor(hauler)("W0N0", incoming);

    assert.equal(incoming.clones, 0);
    assert.strictEqual(out, incoming);
    assert.equal(out.get(17, 22), 255);
    assert.equal(out.get(18, 22), 0);
  });

  it("leaves birth directions open when the spawning creep has MOVE > 0", () => {
    const baby = makeCreep("mobile_new", 16, 23, { move: 1, spawning: true, job: "mine:src:1" });
    const hauler = makeCreep("hauler", 17, 23, { move: 2 });
    creepsByName[baby.name] = baby;
    creepsByName[hauler.name] = hauler;
    spawnsByName.Spawn4 = {
      pos: { roomName: "W0N0", x: 16, y: 23 },
      spawning: { name: baby.name, directions: [1, 3, 4] }
    };

    const out = costCallbackFor(hauler)("W0N0", new Matrix());

    assert.equal(out.get(16, 22), 0);
    assert.equal(out.get(17, 23), 0);
    assert.equal(out.get(17, 24), 0);
  });

  it("blocks move() onto a stationary birth tile and clears cached _move, while allowing stepping off it", () => {
    const baby = makeCreep("teller_new", 16, 23, { move: 0, spawning: true, job: "haul:spawn:W0N0->spawn:W0N0" });
    const entering = makeCreep("entering", 17, 23, { move: 2, _move: { path: "1" } });
    const leaving = makeCreep("leaving", 17, 22, { move: 2 });
    creepsByName[baby.name] = baby;
    creepsByName[entering.name] = entering;
    creepsByName[leaving.name] = leaving;
    spawnsByName.Spawn4 = { pos: { roomName: "W0N0", x: 16, y: 23 }, spawning: { name: baby.name, directions: [2] } };

    beginTraffic();
    assert.equal(entering.move(1), 0);
    assert.equal(leaving.move(3), 0);

    assert.deepEqual(moveCalls, [{ name: "leaving", dir: 3 }]);
    assert.isUndefined(entering.memory._move);
  });

  it("does not swap another mobile creep onto a stationary birth tile during resolveTraffic", () => {
    const baby = makeCreep("teller_new", 16, 23, { move: 0, spawning: true, job: "haul:spawn:W0N0->spawn:W0N0" });
    const onBirth = makeCreep("onBirth", 17, 22, { move: 2 });
    const neighbor = makeCreep("neighbor", 18, 22, { move: 2 });
    creepsByName[baby.name] = baby;
    creepsByName[onBirth.name] = onBirth;
    creepsByName[neighbor.name] = neighbor;
    spawnsByName.Spawn4 = { pos: { roomName: "W0N0", x: 16, y: 23 }, spawning: { name: baby.name, directions: [2] } };

    beginTraffic();
    onBirth.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [{ name: "onBirth", dir: 3 }]);
  });
});
