/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { beginTraffic, installTraffic, resolveTraffic } from "../../src/ops/traffic";

describe("ops traffic keeps parked heavy workers adjacent to supply structures", () => {
  const g = global as any;
  const keys = [
    "Creep",
    "Game",
    "OK",
    "WORK",
    "MOVE",
    "LOOK_STRUCTURES",
    "LOOK_RESOURCES",
    "RESOURCE_ENERGY",
    "STRUCTURE_STORAGE",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_LINK"
  ];
  let saved: Record<string, any> = {};
  let moveCalls: { name: string; dir: number }[];
  let creepsByName: Record<string, any>;
  let structures: { structureType: string; pos: { roomName: string; x: number; y: number } }[];
  let resources: { resourceType: string; amount: number; pos: { roomName: string; x: number; y: number } }[];

  function makeCreep(
    name: string,
    x: number,
    y: number,
    opts: { work?: number; move?: number; job?: string } = {}
  ): any {
    const c = new g.Creep();
    c.id = name;
    c.name = name;
    c.my = true;
    c.spawning = false;
    c.fatigue = 0;
    c.pos = { roomName: "W0N0", x, y };
    c.memory = { job: opts.job ?? "upgrade:W0N0" };
    c.store = { getUsedCapacity: () => 50 };
    c.getActiveBodyparts = (part: string) => (part === "work" ? opts.work ?? 0 : part === "move" ? opts.move ?? 1 : 0);
    creepsByName[name] = c;
    return c;
  }

  beforeEach(() => {
    saved = {};
    for (const k of keys) saved[k] = g[k];
    moveCalls = [];
    creepsByName = {};
    structures = [];
    resources = [];
    g.OK = 0;
    g.WORK = "work";
    g.MOVE = "move";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_RESOURCES = "resource";
    g.RESOURCE_ENERGY = "energy";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_LINK = "link";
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
    g.Game = {
      creeps: creepsByName,
      spawns: {},
      rooms: {
        W0N0: {
          lookForAtArea: (type: string, top: number, left: number, bottom: number, right: number) =>
            type === "resource"
              ? resources
                  .filter(r => r.pos.y >= top && r.pos.y <= bottom && r.pos.x >= left && r.pos.x <= right)
                  .map(resource => ({ resource }))
              : structures
                  .filter(s => s.pos.y >= top && s.pos.y <= bottom && s.pos.x >= left && s.pos.x <= right)
                  .map(structure => ({ structure }))
        }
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

  for (const structureType of ["storage", "container", "link"]) {
    it(`blocks a non-hauler from swapping a parked heavyWorker off a ${structureType} even within controller range`, () => {
      structures.push({ structureType, pos: { roomName: "W0N0", x: 26, y: 17 } });
      const ctrl = { pos: { roomName: "W0N0", x: 25, y: 14 } };
      const parked = makeCreep("parked", 27, 16, { work: 15, move: 1 });
      const incoming = makeCreep("incoming", 28, 17, { work: 15, move: 1 });

      beginTraffic();
      parked.upgradeController(ctrl);
      incoming.move(8);
      resolveTraffic();

      assert.deepEqual(moveCalls, [{ name: "incoming", dir: 8 }]);
    });
  }

  it("blocks a non-hauler from swapping a parked heavyWorker off a dropped energy pile", () => {
    resources.push({ resourceType: "energy", amount: 500, pos: { roomName: "W0N0", x: 25, y: 15 } });
    const ctrl = { pos: { roomName: "W0N0", x: 25, y: 14 } };
    const parked = makeCreep("parked", 26, 15, { work: 15, move: 1 });
    const incoming = makeCreep("incoming", 27, 15, { work: 15, move: 1 });

    beginTraffic();
    parked.upgradeController(ctrl);
    incoming.move(7);
    resolveTraffic();

    assert.deepEqual(moveCalls, [{ name: "incoming", dir: 7 }]);
  });

  it("allows a non-hauler to swap a parked heavyWorker to a tile that keeps supply adjacency", () => {
    structures.push({ structureType: "storage", pos: { roomName: "W0N0", x: 26, y: 17 } });
    const ctrl = { pos: { roomName: "W0N0", x: 25, y: 14 } };
    const parked = makeCreep("parked", 27, 16, { work: 15, move: 1 });
    const incoming = makeCreep("incoming", 27, 17, { work: 15, move: 1 });

    beginTraffic();
    parked.upgradeController(ctrl);
    incoming.move(1);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "incoming", dir: 1 },
      { name: "parked", dir: 5 }
    ]);
  });

  it("still allows a non-hauler to swap a non-heavy creep off a supply tile when still in work range", () => {
    structures.push({ structureType: "storage", pos: { roomName: "W0N0", x: 26, y: 17 } });
    const ctrl = { pos: { roomName: "W0N0", x: 25, y: 14 } };
    const parked = makeCreep("parked", 27, 16, { work: 2, move: 2 });
    const incoming = makeCreep("incoming", 28, 17, { work: 2, move: 2 });

    beginTraffic();
    parked.upgradeController(ctrl);
    incoming.move(8);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "incoming", dir: 8 },
      { name: "parked", dir: 4 }
    ]);
  });

  it("still allows a hauler to displace a parked heavyWorker off a supply tile", () => {
    structures.push({ structureType: "container", pos: { roomName: "W0N0", x: 36, y: 25 } });
    const ctrl = { pos: { roomName: "W0N0", x: 38, y: 25 } };
    const parked = makeCreep("parked", 35, 25, { work: 2, move: 1 });
    const hauler = makeCreep("hauler", 34, 25, { work: 0, move: 2, job: "haul:bank->ctrl:ctrl" });

    beginTraffic();
    parked.upgradeController(ctrl);
    hauler.move(3);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "hauler", dir: 3 },
      { name: "parked", dir: 7 }
    ]);
  });

  it("ignores non-supply structures adjacent to a parked heavyWorker", () => {
    structures.push({ structureType: "road", pos: { roomName: "W0N0", x: 26, y: 17 } });
    const ctrl = { pos: { roomName: "W0N0", x: 25, y: 14 } };
    const parked = makeCreep("parked", 27, 16, { work: 15, move: 1 });
    const incoming = makeCreep("incoming", 28, 17, { work: 15, move: 1 });

    beginTraffic();
    parked.upgradeController(ctrl);
    incoming.move(8);
    resolveTraffic();

    assert.deepEqual(moveCalls, [
      { name: "incoming", dir: 8 },
      { name: "parked", dir: 4 }
    ]);
  });
});
