/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";

describe("takenUntil vs reservedUntil (nodes.ts)", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const globals: Record<string, any> = {
    Game: null,
    Memory: {},
    RoomPosition: null,
    FIND_SOURCES: 105,
    FIND_MY_SPAWNS: 112,
    FIND_MY_STRUCTURES: 108,
    FIND_STRUCTURES: 107,
    FIND_DROPPED_RESOURCES: 106,
    FIND_MY_CONSTRUCTION_SITES: 114,
    FIND_HOSTILE_CREEPS: 103,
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
    CREEP_LIFE_TIME: 1500
  };

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = g[k];
      g[k] = globals[k];
    }
    g.RoomPosition = class MockRoomPosition {
      x: number;
      y: number;
      roomName: string;
      constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
      findClosestByRange(dir: number) {
        if (dir === globals.FIND_EXIT_LEFT) return new MockRoomPosition(0, this.y, this.roomName);
        if (dir === globals.FIND_EXIT_RIGHT) return new MockRoomPosition(49, this.y, this.roomName);
        return null;
      }
    };
  });

  afterEach(() => {
    for (const k of Object.keys(globals)) {
      g[k] = saved[k];
    }
  });

  function mkRoom(
    name: string,
    opts: {
      owned?: boolean;
      spawn?: { x: number; y: number; name: string };
      ctrl: { id: string; x: number; y: number; reservation?: { username: string; ticksToEnd: number } };
      sources: { id: string; x: number; y: number; energyCapacity?: number }[];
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
          structureType: "spawn",
          pos: pos(opts.spawn.x, opts.spawn.y),
          store: mkStore(300, 0)
        }
      : null;
    const sources = opts.sources.map(s => ({
      id: s.id,
      pos: pos(s.x, s.y),
      energyCapacity: s.energyCapacity ?? 3000
    }));
    return {
      name,
      energyAvailable: 300,
      energyCapacityAvailable: 300,
      controller: {
        id: opts.ctrl.id,
        my: Boolean(opts.owned),
        level: opts.owned ? 2 : 0,
        progress: 0,
        progressTotal: 45000,
        pos: pos(opts.ctrl.x, opts.ctrl.y),
        reservation: opts.ctrl.reservation
      },
      find: (what: number) => {
        if (what === globals.FIND_SOURCES) return sources;
        if (what === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
        if (what === globals.FIND_MY_STRUCTURES) return spawnObj ? [spawnObj] : [];
        if (what === globals.FIND_STRUCTURES) return spawnObj ? [spawnObj] : [];
        return [];
      },
      lookForAt: () => []
    };
  }

  function setupGame(time: number, rooms: Record<string, any>) {
    const terrainFor = (name: string) => ({
      get: (x: number, y: number) => {
        if (name === "W71N71" && x === 0 && y === 25) return 0;
        if (name === "W72N71" && x === 49 && y === 25) return 0;
        return x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0;
      }
    });
    g.Game = {
      time,
      rooms,
      spawns: { Spawn1: { owner: { username: "ShadyMccoy" } } },
      gcl: { level: 1, progress: 0, progressTotal: 1000000 },
      creeps: {},
      cpu: { getUsed: () => 0 },
      getObjectById: () => null,
      map: {
        describeExits: (name: string) =>
          name === "W71N71"
            ? { [globals.FIND_EXIT_LEFT]: "W72N71" }
            : name === "W72N71"
            ? { [globals.FIND_EXIT_RIGHT]: "W71N71" }
            : {},
        getRoomStatus: () => ({ status: "normal" }),
        getRoomTerrain: terrainFor
      }
    };
  }

  it("keeps hostile/Invader reservations in takenUntil, leaving reservedUntil undefined and sourceCapEt at 5", () => {
    const home = mkRoom("W71N71", {
      owned: true,
      spawn: { x: 25, y: 25, name: "Spawn1" },
      ctrl: { id: "c_home", x: 25, y: 30 },
      sources: [{ id: "s_home", x: 20, y: 25 }]
    });
    const remote = mkRoom("W72N71", {
      ctrl: { id: "c_rem", x: 25, y: 25, reservation: { username: "Invader", ticksToEnd: 400 } },
      sources: [{ id: "s_rem", x: 20, y: 25, energyCapacity: 3000 }]
    });
    g.Memory = { creeps: {} };
    setupGame(100, { W71N71: home, W72N71: remote });

    const graph = buildNodeGraph(home as any);
    const cached = g.Memory.opsWorld["ctrl:c_rem"];
    assert.isTrue(cached.taken);
    assert.isUndefined(cached.reservedUntil);
    assert.equal(cached.takenUntil, 500);
    assert.isUndefined(graph.nodes["ctrl:c_rem"].reservedUntil);
    assert.equal(graph.nodes["src:s_rem"].sourceCapEt, 5);

    setupGame(499, { W71N71: home });
    assert.notInclude(buildNodeGraph(home as any).unseen, "W72N71");

    setupGame(500, { W71N71: home });
    assert.include(buildNodeGraph(home as any).unseen, "W72N71");
  });

  it("keeps our own reservations in reservedUntil with takenUntil undefined and sourceCapEt at 10", () => {
    const home = mkRoom("W71N71", {
      owned: true,
      spawn: { x: 25, y: 25, name: "Spawn1" },
      ctrl: { id: "c_home", x: 25, y: 30 },
      sources: [{ id: "s_home", x: 20, y: 25 }]
    });
    const remote = mkRoom("W72N71", {
      ctrl: { id: "c_rem", x: 25, y: 25, reservation: { username: "ShadyMccoy", ticksToEnd: 800 } },
      sources: [{ id: "s_rem", x: 20, y: 25, energyCapacity: 3000 }]
    });
    home.find(globals.FIND_MY_SPAWNS)[0].owner = { username: "ShadyMccoy" };
    g.Memory = { creeps: {} };
    setupGame(100, { W71N71: home, W72N71: remote });

    const graph = buildNodeGraph(home as any);
    const cached = g.Memory.opsWorld["ctrl:c_rem"];
    assert.isFalse(cached.taken);
    assert.equal(cached.reservedUntil, 900);
    assert.isUndefined(cached.takenUntil);
    assert.equal(graph.nodes["ctrl:c_rem"].reservedUntil, 900);
    assert.equal(graph.nodes["src:s_rem"].sourceCapEt, 10);
  });
});
