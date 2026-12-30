/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { beginTraffic, installTraffic, stepOffBusyTile } from "../../src/ops/traffic";

describe("ops traffic stepOffBusyTile", () => {
  const g = global as any;
  const keys = [
    "Creep",
    "Game",
    "OK",
    "WORK",
    "CARRY",
    "MOVE",
    "LOOK_STRUCTURES",
    "LOOK_CONSTRUCTION_SITES",
    "LOOK_CREEPS",
    "STRUCTURE_SPAWN",
    "STRUCTURE_STORAGE",
    "STRUCTURE_ROAD",
    "STRUCTURE_LINK",
    "STRUCTURE_TERMINAL",
    "STRUCTURE_LAB"
  ];
  let saved: Record<string, any> = {};
  let moveCalls: { name: string; dir: number }[];
  let creepsByName: Record<string, any>;
  let structures: { structureType: string; pos: { roomName: string; x: number; y: number } }[];
  let sites: { structureType: string; pos: { roomName: string; x: number; y: number } }[];
  let swamps: Set<string>;
  let walls: Set<string>;

  const key = (x: number, y: number) => `${x},${y}`;

  function makeCreep(
    name: string,
    x: number,
    y: number,
    opts: { work?: number; carry?: number; move?: number; used?: number } = {}
  ): any {
    const work = opts.work ?? 0;
    const carry = opts.carry ?? 1;
    const move = opts.move ?? 1;
    const body: { type: string }[] = [];
    for (let i = 0; i < work; i++) body.push({ type: "work" });
    for (let i = 0; i < carry; i++) body.push({ type: "carry" });
    for (let i = 0; i < move; i++) body.push({ type: "move" });
    const c = new g.Creep();
    c.id = name;
    c.name = name;
    c.my = true;
    c.spawning = false;
    c.fatigue = 0;
    c.body = body;
    c.pos = { roomName: "W0N0", x, y };
    c.memory = { job: "haul:a->b" };
    c.store = { getUsedCapacity: () => opts.used ?? 0 };
    c.getActiveBodyparts = (part: string) => (part === "work" ? work : part === "carry" ? carry : part === "move" ? move : 0);
    creepsByName[name] = c;
    return c;
  }

  beforeEach(() => {
    saved = {};
    for (const k of keys) saved[k] = g[k];
    moveCalls = [];
    creepsByName = {};
    structures = [];
    sites = [];
    swamps = new Set();
    walls = new Set();
    g.OK = 0;
    g.WORK = "work";
    g.CARRY = "carry";
    g.MOVE = "move";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.LOOK_CREEPS = "creep";
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_ROAD = "road";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_TERMINAL = "terminal";
    g.STRUCTURE_LAB = "lab";
    g.Creep = class {
      public name = "me";
      public move(dir: number): number {
        moveCalls.push({ name: this.name, dir });
        return 0;
      }
      public moveTo(): number {
        return 0;
      }
    };
    for (const verb of ["harvest", "upgradeController", "build", "repair", "withdraw", "pickup", "transfer"]) {
      g.Creep.prototype[verb] = () => 0;
    }
    const room = {
      name: "W0N0",
      lookForAt: (type: string, x: number, y: number) => {
        if (type === "structure") return structures.filter(s => s.pos.x === x && s.pos.y === y);
        if (type === "constructionSite") return sites.filter(s => s.pos.x === x && s.pos.y === y);
        if (type === "creep") return Object.values(creepsByName).filter((c: any) => c.pos.x === x && c.pos.y === y);
        return [];
      },
      lookForAtArea: (type: string, top: number, left: number, bottom: number, right: number) => {
        if (type !== "structure") return [];
        return structures
          .filter(s => s.pos.y >= top && s.pos.y <= bottom && s.pos.x >= left && s.pos.x <= right)
          .map(structure => ({ structure }));
      }
    };
    g.Game = {
      creeps: creepsByName,
      spawns: {},
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (walls.has(key(x, y)) ? 1 : swamps.has(key(x, y)) ? 2 : 0)
        })
      },
      rooms: { W0N0: room }
    };
    installTraffic();
    beginTraffic();
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("steps an idle hauler off a spawn-adjacent tile", () => {
    structures.push({ structureType: "spawn", pos: { roomName: "W0N0", x: 25, y: 25 } });
    const c = makeCreep("h1", 26, 25);
    assert.isTrue(stepOffBusyTile(c));
    assert.lengthOf(moveCalls, 1);
    const dirs: Record<number, [number, number]> = {
      1: [0, -1],
      2: [1, -1],
      3: [1, 0],
      4: [1, 1],
      5: [0, 1],
      6: [-1, 1],
      7: [-1, 0],
      8: [-1, -1]
    };
    const [dx, dy] = dirs[moveCalls[0].dir];
    const nx = 26 + dx;
    const ny = 25 + dy;
    assert.isAbove(Math.max(Math.abs(nx - 25), Math.abs(ny - 25)), 1);
  });

  it("steps an idle creep off a road tile", () => {
    structures.push({ structureType: "road", pos: { roomName: "W0N0", x: 20, y: 20 } });
    const c = makeCreep("h1", 20, 20);
    assert.isTrue(stepOffBusyTile(c));
    assert.lengthOf(moveCalls, 1);
  });

  it("prefers swamp for an empty pure-carry creep", () => {
    structures.push({ structureType: "storage", pos: { roomName: "W0N0", x: 25, y: 25 } });
    swamps.add(key(27, 25)); // dir 3 (east) from (26,25)
    const c = makeCreep("h1", 26, 25, { work: 0, carry: 2, move: 2, used: 0 });
    assert.isTrue(stepOffBusyTile(c));
    assert.deepEqual(moveCalls, [{ name: "h1", dir: 3 }]);
  });

  it("prefers plain over swamp for a loaded hauler", () => {
    structures.push({ structureType: "storage", pos: { roomName: "W0N0", x: 25, y: 25 } });
    // Put swamps on every non-busy neighbour except (27, 24) (dir 2)
    swamps.add(key(27, 25));
    swamps.add(key(27, 26));
    const c = makeCreep("h1", 26, 25, { work: 0, carry: 2, move: 2, used: 50 });
    assert.isTrue(stepOffBusyTile(c));
    assert.deepEqual(moveCalls, [{ name: "h1", dir: 2 }]);
  });

  it("does not move a creep already on a clear plain tile", () => {
    structures.push({ structureType: "spawn", pos: { roomName: "W0N0", x: 10, y: 10 } });
    const c = makeCreep("h1", 25, 25);
    assert.isFalse(stepOffBusyTile(c));
    assert.lengthOf(moveCalls, 0);
  });

  it("does not move a heavy worker or a creep that already worked or moved", () => {
    structures.push({ structureType: "spawn", pos: { roomName: "W0N0", x: 25, y: 25 } });
    const heavy = makeCreep("w1", 26, 25, { work: 5, carry: 1, move: 1 });
    assert.isFalse(stepOffBusyTile(heavy));

    const acted = makeCreep("h2", 26, 25);
    acted.withdraw({ pos: { roomName: "W0N0", x: 25, y: 25 } });
    assert.isFalse(stepOffBusyTile(acted));
    assert.lengthOf(moveCalls, 0);
  });
});
