/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";

const globals: Record<string, any> = {
  FIND_SOURCES: 105,
  FIND_MY_SPAWNS: 112,
  FIND_MY_STRUCTURES: 108,
  FIND_STRUCTURES: 107,
  FIND_DROPPED_RESOURCES: 106,
  FIND_MY_CONSTRUCTION_SITES: 114,
  FIND_HOSTILE_CREEPS: 103,
  FIND_MINERALS: 109,
  FIND_MY_CREEPS: 102,
  FIND_TOMBSTONES: 121,
  FIND_EXIT_LEFT: 7,
  FIND_EXIT_RIGHT: 3,
  FIND_EXIT_TOP: 1,
  FIND_EXIT_BOTTOM: 5,
  RESOURCE_ENERGY: "energy",
  STRUCTURE_SPAWN: "spawn",
  STRUCTURE_EXTENSION: "extension",
  STRUCTURE_CONTAINER: "container",
  STRUCTURE_STORAGE: "storage",
  STRUCTURE_LINK: "link",
  STRUCTURE_ROAD: "road",
  STRUCTURE_RAMPART: "rampart",
  STRUCTURE_LAB: "lab",
  STRUCTURE_TERMINAL: "terminal",
  STRUCTURE_TOWER: "tower",
  STRUCTURE_KEEPER_LAIR: "keeperLair",
  STRUCTURE_PORTAL: "portal",
  STRUCTURE_INVADER_CORE: "invaderCore",
  STRUCTURE_WALL: "constructedWall",
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  CREEP_LIFE_TIME: 1500,
  CREEP_CLAIM_LIFE_TIME: 600,
  TOWER_CAPACITY: 1000,
  ATTACK: "attack",
  RANGED_ATTACK: "ranged_attack",
  HEAL: "heal",
  RANGED_ATTACK_POWER: 10,
  HEAL_POWER: 12,
  TOUGH: "tough"
};

const NEIGHBOURS = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1]
];

const OUTER_RING = [-2, -1, 0, 1, 2]
  .reduce<number[][]>((all, dx) => all.concat([-2, -1, 0, 1, 2].map(dy => [dx, dy])), [])
  .filter(([dx, dy]) => Math.max(Math.abs(dx), Math.abs(dy)) === 2);

function makeRampart(id: string, x: number, y: number, opts: { hits?: number; my?: boolean; isPublic?: boolean } = {}) {
  return {
    id,
    structureType: globals.STRUCTURE_RAMPART,
    pos: { x, y, roomName: "W1N1" },
    hits: opts.hits ?? 10000,
    my: opts.my ?? false,
    isPublic: opts.isPublic ?? false
  };
}

function makeRoom(name: string, structures: any[], ctrlAt = { x: 25, y: 25 }, srcAt = { x: 10, y: 10 }) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const ctrl = {
    id: `ctrl_${name}`,
    structureType: "controller",
    pos: pos(ctrlAt.x, ctrlAt.y),
    my: false,
    level: 0
  };
  const src = {
    id: `src_${name}`,
    pos: pos(srcAt.x, srcAt.y),
    energy: 1500,
    energyCapacity: 1500
  };
  return {
    name,
    controller: ctrl,
    energyAvailable: 0,
    energyCapacityAvailable: 0,
    find(type: number) {
      if (type === globals.FIND_SOURCES) return [src];
      if (type === globals.FIND_STRUCTURES) return [ctrl, ...structures];
      return [];
    }
  };
}

let testTick = 100;

function setupWorld(rooms: Record<string, any>) {
  testTick += 10;
  const g = global as any;
  Object.assign(g, globals);
  g.Memory = { opsWorld: {} };
  g.Game = {
    time: testTick,
    gcl: { level: 1 },
    cpu: { getUsed: () => 0, limit: 100, bucket: 10000 },
    rooms,
    creeps: {},
    spawns: {},
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      describeExits: () => ({}),
      getRoomStatus: () => ({ status: "normal" }),
      getRoomLinearDistance: () => 1
    }
  };
}

function makeHomeRoom(name: string) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const ctrl = { id: `ctrl_${name}`, structureType: "controller", pos: pos(25, 25), my: true, level: 2 };
  const spawn = { id: `sp_${name}`, name: "S1", structureType: globals.STRUCTURE_SPAWN, pos: pos(25, 26), my: true, store: { energy: 300, getFreeCapacity: () => 0 } };
  const src = { id: `src_${name}`, pos: pos(20, 20), energy: 3000, energyCapacity: 3000 };
  return {
    name,
    controller: ctrl,
    energyAvailable: 300,
    energyCapacityAvailable: 300,
    find(type: number) {
      if (type === globals.FIND_SOURCES) return [src];
      if (type === globals.FIND_MY_SPAWNS) return [spawn];
      if (type === globals.FIND_MY_STRUCTURES) return [ctrl, spawn];
      if (type === globals.FIND_STRUCTURES) return [ctrl, spawn];
      return [];
    }
  };
}

describe("walled-edge hostile ramparts", () => {
  const saved: Record<string, any> = {};
  const keys = [...Object.keys(globals), "Game", "Memory"];

  beforeEach(() => {
    const g = global as any;
    for (const k of keys) saved[k] = g[k];
  });

  afterEach(() => {
    const g = global as any;
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("marks a source sealed with spots=0 and picks the weakest hostile non-public rampart", () => {
    const srcAt = { x: 10, y: 10 };
    const ramparts = NEIGHBOURS.map(([dx, dy], i) =>
      makeRampart(`r_${i}`, srcAt.x + dx, srcAt.y + dy, { hits: i === 2 ? 4000 : 12000 })
    );
    const home = makeHomeRoom("W0N1");
    setupWorld({ W0N1: home, W1N1: makeRoom("W1N1", ramparts, { x: 25, y: 25 }, srcAt) });

    buildNodeGraph(home as any);
    const obs = (global as any).Memory.opsWorld["src:src_W1N1"];
    assert.isDefined(obs);
    assert.equal(obs.spots, 0);
    assert.isTrue(obs.sealed);
    assert.deepEqual(obs.wall, { x: srcAt.x + NEIGHBOURS[2][0], y: srcAt.y + NEIGHBOURS[2][1], hits: 4000 });
  });

  it("marks a controller sealed and picks the weakest hostile non-public rampart", () => {
    const ctrlAt = { x: 25, y: 25 };
    const ramparts = NEIGHBOURS.map(([dx, dy], i) =>
      makeRampart(`rc_${i}`, ctrlAt.x + dx, ctrlAt.y + dy, { hits: i === 5 ? 3000 : 15000 })
    );
    const home = makeHomeRoom("W0N1");
    setupWorld({ W0N1: home, W1N1: makeRoom("W1N1", ramparts, ctrlAt, { x: 10, y: 10 }) });

    buildNodeGraph(home as any);
    const obs = (global as any).Memory.opsWorld["ctrl:ctrl_W1N1"];
    assert.isDefined(obs);
    assert.isTrue(obs.sealed);
    assert.deepEqual(obs.wall, { x: ctrlAt.x + NEIGHBOURS[5][0], y: ctrlAt.y + NEIGHBOURS[5][1], hits: 3000 });
  });

  it("treats hostile non-public ramparts as obstacles when checking reachability from outside", () => {
    const srcAt = { x: 10, y: 10 };
    const inner = NEIGHBOURS.map(([dx, dy], i) => makeRampart(`ri_${i}`, srcAt.x + dx, srcAt.y + dy, { hits: 5000 }));
    const outer = OUTER_RING.map(([dx, dy], i) => makeRampart(`ro_${i}`, srcAt.x + dx, srcAt.y + dy, { hits: 5000 }));
    const home = makeHomeRoom("W0N1");
    setupWorld({ W0N1: home, W1N1: makeRoom("W1N1", [...inner, ...outer], { x: 25, y: 25 }, srcAt) });

    buildNodeGraph(home as any);
    const obs = (global as any).Memory.opsWorld["src:src_W1N1"];
    assert.isDefined(obs);
    assert.equal(obs.spots, 0);
    assert.isTrue(obs.sealed);
    assert.isUndefined(obs.wall);
  });

  it("does not treat public hostile ramparts as walls", () => {
    const srcAt = { x: 10, y: 10 };
    const ramparts = NEIGHBOURS.map(([dx, dy], i) =>
      makeRampart(`rp_${i}`, srcAt.x + dx, srcAt.y + dy, { isPublic: true })
    );
    const home = makeHomeRoom("W0N1");
    setupWorld({ W0N1: home, W1N1: makeRoom("W1N1", ramparts, { x: 25, y: 25 }, srcAt) });

    buildNodeGraph(home as any);
    const obs = (global as any).Memory.opsWorld["src:src_W1N1"];
    assert.isDefined(obs);
    assert.equal(obs.spots, 8);
    assert.isNotTrue(obs.sealed);
    assert.isUndefined(obs.wall);
  });

  it("does not treat our own ramparts as walls", () => {
    const srcAt = { x: 10, y: 10 };
    const ramparts = NEIGHBOURS.map(([dx, dy], i) =>
      makeRampart(`rm_${i}`, srcAt.x + dx, srcAt.y + dy, { my: true })
    );
    const home = makeHomeRoom("W0N1");
    setupWorld({ W0N1: home, W1N1: makeRoom("W1N1", ramparts, { x: 25, y: 25 }, srcAt) });

    buildNodeGraph(home as any);
    const obs = (global as any).Memory.opsWorld["src:src_W1N1"];
    assert.isDefined(obs);
    assert.equal(obs.spots, 8);
    assert.isNotTrue(obs.sealed);
    assert.isUndefined(obs.wall);
  });
});
