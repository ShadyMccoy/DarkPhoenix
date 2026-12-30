/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { beginTraffic, installTraffic, resolveTraffic } from "../../src/ops/traffic";

describe("ops traffic alcove doorway tuck and chain push", () => {
  const g = global as any;
  const keys = [
    "Creep",
    "Game",
    "OK",
    "WORK",
    "CARRY",
    "MOVE",
    "LOOK_STRUCTURES",
    "LOOK_RESOURCES",
    "RESOURCE_ENERGY",
    "STRUCTURE_STORAGE",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_LINK",
    "STRUCTURE_ROAD",
    "STRUCTURE_RAMPART",
    "STRUCTURE_EXTENSION",
    "RoomPosition",
    "PathFinder"
  ];
  let saved: Record<string, any> = {};
  let moveCalls: { name: string; dir: number }[];
  let creepsByName: Record<string, any>;
  let walls: Set<string>;
  let structures: { structureType: string; my?: boolean; isPublic?: boolean; pos: { roomName: string; x: number; y: number } }[];
  let resources: { resourceType: string; amount: number; pos: { roomName: string; x: number; y: number } }[];
  let spawns: Record<string, any>;

  function setAlcoveWalls(): void {
    walls = new Set();
    for (let x = 35; x <= 41; x++) {
      for (let y = 22; y <= 28; y++) {
        if (y !== 25 || x > 38) walls.add(`${x},${y}`);
      }
    }
  }

  function makeCreep(
    name: string,
    x: number,
    y: number,
    opts: { work?: number; carry?: number; move?: number; fatigue?: number; energy?: number; job?: string } = {}
  ): any {
    const c = new g.Creep();
    c.id = name;
    c.name = name;
    c.my = true;
    c.spawning = false;
    c.fatigue = opts.fatigue ?? 0;
    c.pos = { roomName: "W0N0", x, y };
    c.memory = { job: opts.job ?? "upgrade:ctrl:W0N0", arrived: true };
    c.store = { getUsedCapacity: () => opts.energy ?? 50 };
    c.getActiveBodyparts = (part: string) =>
      part === "work" ? opts.work ?? 0 : part === "carry" ? opts.carry ?? 1 : part === "move" ? opts.move ?? 1 : 0;
    creepsByName[name] = c;
    return c;
  }

  beforeEach(() => {
    saved = {};
    for (const k of keys) saved[k] = g[k];
    moveCalls = [];
    creepsByName = {};
    walls = new Set();
    structures = [];
    resources = [];
    spawns = {};
    g.OK = 0;
    g.WORK = "work";
    g.CARRY = "carry";
    g.MOVE = "move";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_RESOURCES = "resource";
    g.RESOURCE_ENERGY = "energy";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_ROAD = "road";
    g.STRUCTURE_RAMPART = "rampart";
    g.STRUCTURE_EXTENSION = "extension";
    g.RoomPosition = class {
      constructor(public x: number, public y: number, public roomName: string) {}
    };
    g.PathFinder = {
      CostMatrix: class {
        private data = new Uint8Array(2500);
        public set(x: number, y: number, v: number): void {
          this.data[x * 50 + y] = v;
        }
        public get(x: number, y: number): number {
          return this.data[x * 50 + y];
        }
      }
    };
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
      find: () => Object.values(creepsByName),
      lookForAt: (type: string, x: number, y: number) =>
        type === "structure"
          ? structures.filter(s => s.pos.x === x && s.pos.y === y)
          : type === "resource"
          ? resources.filter(r => r.pos.x === x && r.pos.y === y)
          : [],
      lookForAtArea: (type: string, top: number, left: number, bottom: number, right: number) =>
        type === "resource"
          ? resources
              .filter(r => r.pos.y >= top && r.pos.y <= bottom && r.pos.x >= left && r.pos.x <= right)
              .map(resource => ({ resource }))
          : structures
              .filter(s => s.pos.y >= top && s.pos.y <= bottom && s.pos.x >= left && s.pos.x <= right)
              .map(structure => ({ structure }))
    };
    g.Game = {
      creeps: creepsByName,
      spawns,
      rooms: { W0N0: room },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (walls.has(`${x},${y}`) ? 1 : 0)
        })
      }
    };
    installTraffic();
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("tucks a doorway heavyWorker inward onto the container instead of kicking it outside supply and work range", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up = makeCreep("up", 35, 25, { work: 12, carry: 1, move: 1 });
    const hauler = makeCreep("hauler", 34, 24, { work: 0, carry: 10, move: 10, energy: 500, job: "haul:spawn:W0N0->ctrl:ctrl" });

    beginTraffic();
    up.upgradeController(ctrl);
    hauler.move(4);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "hauler", dir: 4 },
      { name: "up", dir: 3 }
    ]);
  });

  it("chain-tucks two alcove heavyWorkers inward into the empty back tile so the doorway clears", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up1 = makeCreep("up1", 36, 25, { work: 12, carry: 1, move: 1 });
    const up2 = makeCreep("up2", 35, 25, { work: 12, carry: 1, move: 1 });
    const hauler = makeCreep("hauler", 34, 26, { work: 0, carry: 10, move: 10, energy: 500, job: "haul:spawn:W0N0->ctrl:ctrl" });

    beginTraffic();
    up1.upgradeController(ctrl);
    up2.upgradeController(ctrl);
    hauler.move(2);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "hauler", dir: 2 },
      { name: "up1", dir: 3 },
      { name: "up2", dir: 3 }
    ]);
  });

  it("falls back to backward swap when all interior alcove tiles are full", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up1 = makeCreep("up1", 37, 25, { work: 12, carry: 1, move: 1 });
    const up2 = makeCreep("up2", 36, 25, { work: 12, carry: 1, move: 1 });
    const up3 = makeCreep("up3", 35, 25, { work: 12, carry: 1, move: 1 });
    const hauler = makeCreep("hauler", 34, 25, { work: 0, carry: 10, move: 10, energy: 500, job: "haul:spawn:W0N0->ctrl:ctrl" });

    beginTraffic();
    up1.upgradeController(ctrl);
    up2.upgradeController(ctrl);
    up3.upgradeController(ctrl);
    hauler.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "hauler", dir: 3 },
      { name: "up3", dir: 7 }
    ]);
  });

  it("falls back to backward swap instead of tucking into a fatigued interior worker", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up1 = makeCreep("up1", 36, 25, { work: 12, carry: 1, move: 1, fatigue: 10 });
    const up2 = makeCreep("up2", 35, 25, { work: 12, carry: 1, move: 1 });
    const hauler = makeCreep("hauler", 34, 25, { work: 0, carry: 10, move: 10, energy: 500, job: "haul:spawn:W0N0->ctrl:ctrl" });

    beginTraffic();
    up1.upgradeController(ctrl);
    up2.upgradeController(ctrl);
    hauler.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "hauler", dir: 3 },
      { name: "up2", dir: 7 }
    ]);
  });

  it("does not tuck into an obstacle structure or a tile claimed by another moving creep", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    structures.push({ structureType: "extension", pos: { roomName: "W0N0", x: 37, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up1 = makeCreep("up1", 36, 25, { work: 12, carry: 1, move: 1 });
    const up2 = makeCreep("up2", 35, 25, { work: 12, carry: 1, move: 1 });
    const hauler = makeCreep("hauler", 34, 25, { work: 0, carry: 10, move: 10, energy: 500, job: "haul:spawn:W0N0->ctrl:ctrl" });

    beginTraffic();
    up1.upgradeController(ctrl);
    up2.upgradeController(ctrl);
    hauler.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "hauler", dir: 3 },
      { name: "up2", dir: 7 }
    ]);
  });

  it("does not tuck into a tile claimed by another moving creep intent", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up1 = makeCreep("up1", 36, 25, { work: 12, carry: 1, move: 1 });
    const up2 = makeCreep("up2", 35, 25, { work: 12, carry: 1, move: 1 });
    const incoming = makeCreep("incoming", 38, 25, { work: 0, carry: 2, move: 2, job: "scout:W0N0" });
    const hauler = makeCreep("hauler", 34, 25, { work: 0, carry: 10, move: 10, energy: 500, job: "haul:spawn:W0N0->ctrl:ctrl" });

    beginTraffic();
    up1.upgradeController(ctrl);
    up2.upgradeController(ctrl);
    incoming.move(7);
    hauler.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "incoming", dir: 7 },
      { name: "hauler", dir: 3 },
      { name: "up2", dir: 7 }
    ]);
  });

  it("still blocks a non-hauler from swapping or tucking a parked heavyWorker off supply", () => {
    setAlcoveWalls();
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const up = makeCreep("up", 35, 25, { work: 12, carry: 1, move: 1 });
    const other = makeCreep("other", 34, 25, { work: 12, carry: 1, move: 1 });

    beginTraffic();
    up.upgradeController(ctrl);
    other.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [{ name: "other", dir: 3 }]);
  });

  it("a lab tender does not push back a boosted upgrader that is on its way out, a hauler still would", () => {
    const meet = (job: string): string[] => {
      moveCalls = [];
      for (const name of Object.keys(creepsByName)) delete creepsByName[name];
      installTraffic();
      beginTraffic();
      const mover = makeCreep("mover", 20, 20, { carry: 8, move: 4, job });
      const leaving = makeCreep("leaving", 21, 20, { work: 9, move: 1 });
      leaving.move(5);
      mover.move(3);
      resolveTraffic();
      return moveCalls.filter(c => c.name === "leaving").map(c => String(c.dir));
    };
    assert.deepEqual(meet("react:lab:desk"), ["5"]);
    assert.deepEqual(meet("haul:src:a->spawn:W0N0"), ["5", "7"]);
  });
});
