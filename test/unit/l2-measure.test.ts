/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { walkPath, walkTiles } from "../../src/ops/paths";

describe("L2 cross-room measureRoad walked corridor", () => {
  const savedGlobals: Record<string, any> = {};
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
    TERRAIN_MASK_SWAMP: 2
  };

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      savedGlobals[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    (global as any).RoomPosition = class MockRoomPosition {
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
      (global as any)[k] = savedGlobals[k];
    }
  });

  function mkRoom(
    name: string,
    opts: {
      owned: boolean;
      spawn?: { x: number; y: number; name: string };
      storage?: { x: number; y: number };
      ctrl: { id: string; x: number; y: number };
      sources: { id: string; x: number; y: number }[];
      roads: { x: number; y: number }[];
      exitTo?: Record<string, number>;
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
      : undefined;
    const storageObj = opts.storage
      ? {
          id: `st_${name}`,
          structureType: "storage",
          pos: pos(opts.storage.x, opts.storage.y),
          store: mkStore(5000, 100000)
        }
      : undefined;
    const ctrlObj = {
      id: opts.ctrl.id,
      my: opts.owned,
      level: 4,
      progress: 0,
      progressTotal: 1000,
      pos: pos(opts.ctrl.x, opts.ctrl.y)
    };
    const srcObjs = opts.sources.map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
    const roadStructures = () =>
      opts.roads.map(r => ({
        id: `rd_${name}_${r.x}_${r.y}`,
        structureType: "road",
        hits: 5000,
        hitsMax: 5000,
        pos: pos(r.x, r.y)
      }));
    const myStructs = [...(spawnObj ? [spawnObj] : []), ...(storageObj ? [storageObj] : [])];
    const room: any = {
      name,
      controller: ctrlObj,
      energyAvailable: 300,
      energyCapacityAvailable: 300,
      findExitTo(other: string) {
        return opts.exitTo?.[other] ?? globals.ERR_NO_PATH;
      },
      findPath(from: { x: number; y: number }, to: { x: number; y: number }) {
        const out: { x: number; y: number }[] = [];
        let cx = from.x;
        let cy = from.y;
        const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
        for (let i = 1; i < steps; i++) {
          cx += Math.sign(to.x - cx);
          cy += Math.sign(to.y - cy);
          if (Math.max(Math.abs(cx - to.x), Math.abs(cy - to.y)) <= 1) break;
          out.push({ x: cx, y: cy });
        }
        return out;
      },
      find(type: number) {
        if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
        if (type === globals.FIND_MY_STRUCTURES) return myStructs;
        if (type === globals.FIND_STRUCTURES) return [...myStructs, ...roadStructures()];
        if (type === globals.FIND_SOURCES) return srcObjs;
        return [];
      }
    };
    return room;
  }

  function openEastWestTerrain(
    west: string,
    east: string,
    extra: (room: string, x: number, y: number) => number = () => 0
  ) {
    return (name: string) => (x: number, y: number) => {
      const e = extra(name, x, y);
      if (e !== 0) return e;
      if (y === 0 || y === 49) return 1;
      if (name === west && x === 0) return 1;
      if (name === east && x === 49) return 1;
      return 0;
    };
  }

  it("rejects unaligned straight-to-exit paving when the remote source and home storage sit at offset y", () => {
    const homeRoads: { x: number; y: number }[] = [];
    const remoteRoads: { x: number; y: number }[] = [];
    const home = mkRoom("W60N60", {
      owned: true,
      spawn: { name: "Sp60", x: 10, y: 10 },
      storage: { x: 10, y: 12 },
      ctrl: { id: "c60", x: 25, y: 5 },
      sources: [],
      roads: homeRoads,
      exitTo: { W61N60: globals.FIND_EXIT_LEFT }
    });
    const remote = mkRoom("W61N60", {
      owned: false,
      ctrl: { id: "c61", x: 25, y: 5 },
      sources: [{ id: "s61", x: 40, y: 40 }],
      roads: remoteRoads,
      exitTo: { W60N60: globals.FIND_EXIT_RIGHT }
    });
    for (let x = 1; x < 10; x++) homeRoads.push({ x, y: 10 });
    for (let x = 42; x < 49; x++) remoteRoads.push({ x, y: 40 });

    const terrainFor = openEastWestTerrain("W61N60", "W60N60");
    (global as any).Game = {
      time: 1,
      rooms: { W60N60: home, W61N60: remote },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: (name: string) => ({ get: terrainFor(name) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const g = buildNodeGraph(home);
    const edge = g.nodes["src:s61"].edges["spawn:W60N60"];
    assert.isBelow(
      edge.roadCoverage ?? 0,
      0.8,
      `unaligned exit lines should not measure as roaded (got coverage=${edge.roadCoverage})`
    );
    assert.isFalse(edge.roaded, "unaligned exit lines should not set roaded=true");
  });

  it("measures full road coverage and detour swamp count along a terrain-detoured cross-room corridor", () => {
    const homeRoads: { x: number; y: number }[] = [];
    const remoteRoads: { x: number; y: number }[] = [];
    const home = mkRoom("W62N62", {
      owned: true,
      spawn: { name: "Sp62", x: 10, y: 25 },
      ctrl: { id: "c62", x: 25, y: 5 },
      sources: [],
      roads: homeRoads,
      exitTo: { W63N62: globals.FIND_EXIT_LEFT }
    });
    const remote = mkRoom("W63N62", {
      owned: false,
      ctrl: { id: "c63", x: 25, y: 5 },
      sources: [{ id: "s63", x: 40, y: 25 }],
      roads: remoteRoads,
      exitTo: { W62N62: globals.FIND_EXIT_RIGHT }
    });

    // Wall at x=45 leaves only a 5-tile swamp tunnel at y=19, x=43..47 in W63N62.
    const extra = (room: string, x: number, y: number): number => {
      if (room === "W63N62" && x === 45 && y !== 19) return 1;
      if (room === "W63N62" && x >= 43 && x <= 47 && (y === 18 || y === 20)) return 1;
      if (room === "W63N62" && y === 19 && x >= 43 && x <= 47) return 2;
      return 0;
    };
    const terrainFor = openEastWestTerrain("W63N62", "W62N62", extra);

    // Pave the detoured route: (40,25)->(44,19)->(48,19) in W63N62, then W62N62 (1..9,19)->(10,25).
    remoteRoads.push(
      { x: 41, y: 24 },
      { x: 42, y: 23 },
      { x: 43, y: 22 },
      { x: 43, y: 21 },
      { x: 43, y: 20 },
      { x: 43, y: 19 },
      { x: 44, y: 19 },
      { x: 45, y: 19 },
      { x: 46, y: 19 },
      { x: 47, y: 19 },
      { x: 48, y: 19 }
    );
    homeRoads.push(
      { x: 1, y: 19 },
      { x: 2, y: 19 },
      { x: 3, y: 19 },
      { x: 4, y: 19 },
      { x: 5, y: 20 },
      { x: 6, y: 21 },
      { x: 7, y: 22 },
      { x: 8, y: 23 },
      { x: 9, y: 24 }
    );
    // Also pave around the upper exit y=19 diagonals that BFS may pick.
    for (let x = 41; x <= 48; x++) {
      for (let y = 19; y <= 24; y++) {
        if (x === 45 && y >= 20) continue;
        if (!remoteRoads.some(r => r.x === x && r.y === y)) remoteRoads.push({ x, y });
      }
    }
    for (let x = 1; x <= 9; x++) {
      for (let y = 19; y <= 25; y++) {
        if (!homeRoads.some(r => r.x === x && r.y === y)) homeRoads.push({ x, y });
      }
    }

    (global as any).Game = {
      time: 1,
      rooms: { W62N62: home, W63N62: remote },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: (name: string) => ({ get: terrainFor(name) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const g = buildNodeGraph(home);
    const edge = g.spawnNode!.edges["src:s63"];
    assert.isTrue(edge.roaded, `expected detoured corridor to be roaded (cov=${edge.roadCoverage})`);
    assert.isAtLeast(
      edge.swampTiles ?? 0,
      5,
      `expected swampTiles >= 5 on terrain-detoured corridor (got ${edge.swampTiles})`
    );
  });

  it("measures across a 3-room corridor and updates only when a room roadSig changes with zero terrain reads", () => {
    const homeRoads: { x: number; y: number }[] = [];
    const midRoads: { x: number; y: number }[] = [];
    const remoteRoads: { x: number; y: number }[] = [];
    const home = mkRoom("W64N64", {
      owned: true,
      spawn: { name: "Sp64", x: 5, y: 25 },
      ctrl: { id: "c64", x: 25, y: 5 },
      sources: [],
      roads: homeRoads,
      exitTo: { W65N64: globals.FIND_EXIT_LEFT }
    });
    const mid = mkRoom("W65N64", {
      owned: false,
      ctrl: { id: "c65", x: 25, y: 5 },
      sources: [],
      roads: midRoads,
      exitTo: { W64N64: globals.FIND_EXIT_RIGHT, W66N64: globals.FIND_EXIT_LEFT }
    });
    const remote = mkRoom("W66N64", {
      owned: false,
      ctrl: { id: "c66", x: 25, y: 5 },
      sources: [{ id: "s66", x: 45, y: 25 }],
      roads: remoteRoads,
      exitTo: { W65N64: globals.FIND_EXIT_RIGHT }
    });
    for (let x = 1; x <= 4; x++) homeRoads.push({ x, y: 25 });
    for (let x = 1; x <= 48; x++) midRoads.push({ x, y: 25 });
    for (let x = 47; x <= 48; x++) remoteRoads.push({ x, y: 25 });

    const reads = { W64N64: 0, W65N64: 0, W66N64: 0 };
    const terrainFor = (name: string) => (x: number, y: number) => {
      if (name in reads) reads[name as keyof typeof reads]++;
      if (y === 0 || y === 49) return 1;
      if (name === "W64N64" && x === 49) return 1;
      if (name === "W66N64" && x === 0) return 1;
      return 0;
    };
    const allRooms: Record<string, any> = { W64N64: home, W65N64: mid, W66N64: remote };
    (global as any).Game = {
      time: 1,
      rooms: allRooms,
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: (name: string) => ({ get: terrainFor(name) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const g1 = buildNodeGraph(home);
    assert.isTrue(g1.spawnNode!.edges["src:s66"].roaded, "3-room paved corridor should be roaded");
    assert.equal(g1.spawnNode!.edges["src:s66"].roadCoverage, 1);

    // Steady state: zero terrain reads.
    (global as any).Game.time = 2;
    reads.W64N64 = 0;
    reads.W65N64 = 0;
    reads.W66N64 = 0;
    const g2 = buildNodeGraph(home);
    assert.equal(reads.W64N64 + reads.W65N64 + reads.W66N64, 0);
    assert.equal(g2.spawnNode!.edges["src:s66"].roadCoverage, 1);

    // Swap roads out in the middle room only (same count, different roadSig) -> drops below 0.8 with 0 terrain reads.
    (global as any).Game.time = 3;
    midRoads.splice(0, 20, ...Array.from({ length: 20 }, (_, i) => ({ x: 10 + i, y: 40 })));
    reads.W64N64 = 0;
    reads.W65N64 = 0;
    reads.W66N64 = 0;
    const g3 = buildNodeGraph(home);
    assert.equal(reads.W64N64 + reads.W65N64 + reads.W66N64, 0);
    assert.isBelow(g3.spawnNode!.edges["src:s66"].roadCoverage!, 0.8);
    assert.isFalse(g3.spawnNode!.edges["src:s66"].roaded);

    // Lose visibility on the middle room -> omits roaded.
    (global as any).Game.time = 4;
    (global as any).Game.rooms = { W64N64: home, W66N64: remote };
    const g4 = buildNodeGraph(home);
    assert.isUndefined(g4.spawnNode!.edges["src:s66"].roaded);
  });

  it("walkTiles stays straight on east/west open corridors, skips border tiles, and agrees with walkPath", () => {
    const terrainOf = openEastWestTerrain("W69N69", "W68N69");
    const east = walkTiles(terrainOf, { room: "W69N69", x: 35, y: 25 }, { room: "W68N69", x: 15, y: 25 }, 1)!;
    const west = walkTiles(terrainOf, { room: "W68N69", x: 15, y: 25 }, { room: "W69N69", x: 35, y: 25 }, 1)!;
    const eastPath = walkPath(terrainOf, { room: "W69N69", x: 35, y: 25 }, { room: "W68N69", x: 15, y: 25 }, 1)!;
    assert.equal(east.length, eastPath.steps - 1);
    assert.equal(west.length, eastPath.steps - 1);
    for (const t of [...east, ...west]) {
      assert.equal(t.y, 25);
      assert.isAbove(t.x, 0);
      assert.isBelow(t.x, 49);
    }
    const afterSmall = walkPath(terrainOf, { room: "W68N69", x: 10, y: 10 }, { room: "W68N69", x: 12, y: 10 }, 1)!;
    assert.deepEqual(afterSmall, { dist: 1, steps: 1 });
  });
});
