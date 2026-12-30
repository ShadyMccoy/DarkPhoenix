/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { bestLand, buildNodeGraph, lostRooms } from "../../src/ops/nodes";

type Paint = (x: number, y: number) => number;

const openAll: Paint = () => 0;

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
  ERR_NO_PATH: -2,
  ERR_INVALID_ARGS: -10,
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

const EXITS: Record<string, Record<string, string>> = {
  W1N1: { "1": "W1N2", "3": "W0N1" },
  W1N2: { "5": "W1N1", "1": "W1N3", "7": "W2N2" },
  W2N2: { "3": "W1N2", "7": "W3N2" },
  W3N2: { "3": "W2N2" },
  W1N3: { "5": "W1N2" },
  W0N1: { "7": "W1N1", "1": "W0N2" },
  W0N2: { "5": "W0N1" }
};

function mkRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl: {
      id: string;
      x: number;
      y: number;
      my?: boolean;
      owner?: string;
      reservation?: { username: string; ticksToEnd: number };
    };
    sources: { id: string; x: number; y: number }[];
    structures?: any[];
    hostiles?: any[];
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const mkStore = (energy: number, free: number) => ({
    energy,
    [globals.RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => free
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0)
      }
    : undefined;
  const ctrlObj = {
    id: opts.ctrl.id,
    my: opts.ctrl.my ?? Boolean(opts.owned),
    owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
    reservation: opts.ctrl.reservation,
    level: opts.owned ? 4 : 0,
    progress: 0,
    progressTotal: 1000,
    pos: pos(opts.ctrl.x, opts.ctrl.y)
  };
  const srcObjs = opts.sources.map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const allStructures = [...(spawnObj ? [spawnObj] : []), ...(opts.structures ?? [])];
  const myStructures = spawnObj ? [spawnObj] : [];
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 800,
    energyCapacityAvailable: opts.budget ?? 800,
    getEventLog: () => [],
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
      if (type === globals.FIND_MY_STRUCTURES) return myStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return srcObjs;
      if (type === globals.FIND_HOSTILE_CREEPS) return opts.hostiles ?? [];
      return [];
    }
  };
}

describe("CLAIM-NEIGHBOUR (player raids in adjacent rooms)", () => {
  const saved: Record<string, any> = {};
  let nextTick = 1000;

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    saved.Game = (global as any).Game;
    saved.Memory = (global as any).Memory;
    (global as any).Memory = { opsWorld: {}, opsRooms: {} };
  });

  afterEach(() => {
    for (const k of Object.keys(globals)) {
      if (saved[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = saved[k];
    }
    if (saved.Game === undefined) delete (global as any).Game;
    else (global as any).Game = saved.Game;
    if (saved.Memory === undefined) delete (global as any).Memory;
    else (global as any).Memory = saved.Memory;
  });

  function setup(
    rooms: Record<string, any>,
    gclLevel = 2,
    opsRooms: Record<string, any> = {},
    opsFoes?: Record<string, any>
  ): number {
    const time = nextTick++;
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(globals.FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    (global as any).Memory = { opsWorld: {}, opsRooms, ...(opsFoes ? { opsFoes } : {}) };
    (global as any).Game = {
      time,
      rooms,
      creeps: {},
      spawns,
      gcl: { level: gclLevel },
      map: {
        getRoomTerrain: () => ({ get: openAll }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: (name: string) => EXITS[name] ?? {},
        findRoute: () => []
      },
      market: {
        getHistory: () => [],
        getAllOrders: () => []
      }
    };
    return time;
  }

  function claimScenario(opsRooms: Record<string, any>) {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const target = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 25 },
      sources: [
        { id: "sW1N2a", x: 20, y: 20 },
        { id: "sW1N2b", x: 30, y: 30 }
      ]
    });
    const time = setup({ W1N1: home, W1N2: target }, 2, opsRooms);
    return { home, target, time };
  }

  function coreScenario(opsRooms: Record<string, any>) {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const target = mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "cW1N2", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 500 } },
      sources: [
        { id: "sW1N2a", x: 20, y: 20 },
        { id: "sW1N2b", x: 30, y: 30 }
      ],
      structures: [
        {
          id: "coreW1N2",
          structureType: "invaderCore",
          level: 0,
          hits: 100000,
          hitsMax: 100000,
          pos: { x: 25, y: 25, roomName: "W1N2" }
        }
      ]
    });
    const time = setup({ W1N1: home, W1N2: target }, 2, opsRooms);
    return { home, target, time };
  }

  it("blocks claiming when an adjacent room has an active player raid", () => {
    const { home } = claimScenario({
      W2N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    const graph = buildNodeGraph(home);
    assert.isUndefined(graph.colony);
    assert.isUndefined(bestLand({ room: "W1N1", x: 25, y: 25 }));
  });

  it("blocks clearing an invader core when an adjacent room has an active player raid", () => {
    const { home } = coreScenario({
      W2N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    const graph = buildNodeGraph(home);
    assert.isUndefined(graph.cores.W1N2);
  });

  it("allows claiming and core-clearing when an adjacent player raid has expired", () => {
    const { home: claimHome } = claimScenario({
      W2N2: { raid: { until: nextTick, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    assert.equal(buildNodeGraph(claimHome).colony?.room, "W1N2");

    const { home: coreHome } = coreScenario({
      W2N2: { raid: { until: nextTick, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    assert.isDefined(buildNodeGraph(coreHome).cores.W1N2);
  });

  it("allows claiming and core-clearing when an adjacent room has an NPC raid", () => {
    const { home: claimHome } = claimScenario({
      W2N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: true } }
    });
    assert.equal(buildNodeGraph(claimHome).colony?.room, "W1N2");

    const { home: coreHome } = coreScenario({
      W2N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: true } }
    });
    assert.isDefined(buildNodeGraph(coreHome).cores.W1N2);
  });

  it("allows claiming and core-clearing when an adjacent raid has npc undefined", () => {
    const { home: claimHome } = claimScenario({
      W2N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0 } }
    });
    assert.equal(buildNodeGraph(claimHome).colony?.room, "W1N2");

    const { home: coreHome } = coreScenario({
      W2N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0 } }
    });
    assert.isDefined(buildNodeGraph(coreHome).cores.W1N2);
  });

  it("allows claiming and core-clearing when a player raid is two hops away", () => {
    const { home: claimHome } = claimScenario({
      W3N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    assert.equal(buildNodeGraph(claimHome).colony?.room, "W1N2");

    const { home: coreHome } = coreScenario({
      W3N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    assert.isDefined(buildNodeGraph(coreHome).cores.W1N2);
  });

  it("does not cause lostRooms() to unclaim a room solely because a neighbour has a player raid", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const bare = mkRoom("W0N1", {
      owned: true,
      ctrl: { id: "cW0N1", x: 25, y: 25, my: true },
      sources: [{ id: "sW0N1", x: 20, y: 20 }]
    });
    setup({ W1N1: home, W0N1: bare }, 2, {
      W0N2: { raid: { until: nextTick + 200, hits: 500, shots: 10, heal: 0, npc: false } }
    });
    assert.deepEqual(lostRooms(), []);
    const graph = buildNodeGraph(home);
    assert.isUndefined(graph.raids.W0N1);
    assert.isUndefined(graph.raids.W1N1);
  });

  it("still returns a bare owned room from lostRooms() when the player raid is inside it", () => {
    const home = mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "cW1N1", x: 25, y: 15 },
      sources: [{ id: "sW1N1", x: 25, y: 30 }]
    });
    const bare = mkRoom("W0N1", {
      owned: true,
      ctrl: { id: "cW0N1", x: 25, y: 25, my: true },
      sources: [{ id: "sW0N1", x: 20, y: 20 }],
      hostiles: [
        {
          id: "foe1",
          owner: { username: "enemy" },
          hits: 500,
          hitsMax: 500,
          ticksToLive: 300,
          body: [{ type: "attack", hits: 100 }],
          getActiveBodyparts: (part: string) => (part === "attack" ? 1 : 0),
          pos: { x: 25, y: 26, roomName: "W0N1" }
        }
      ]
    });
    setup({ W1N1: home, W0N1: bare }, 2, {}, { enemy: 1 });
    assert.deepEqual(
      lostRooms().map(c => c.id),
      ["cW0N1"]
    );
  });
});
