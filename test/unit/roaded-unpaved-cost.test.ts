/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { haulerFleetFor } from "../../src/sizing";

describe("roaded corridor unpaved tile fatigue cost", () => {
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
    TERRAIN_MASK_SWAMP: 2,
    CREEP_LIFE_TIME: 1500,
    CREEP_CLAIM_LIFE_TIME: 600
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
    const ctrlObj = {
      id: opts.ctrl.id,
      my: opts.owned,
      level: 5,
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
    const myStructs = spawnObj ? [spawnObj] : [];
    return {
      name,
      controller: ctrlObj,
      energyAvailable: 300,
      energyCapacityAvailable: 1800,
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
  }

  function plainTerrain(x: number, y: number): number {
    return x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0;
  }

  function horizontalLine(x1: number, x2: number, y: number): { x: number; y: number }[] {
    const out: { x: number; y: number }[] = [];
    for (let x = x1; x <= x2; x++) out.push({ x, y });
    return out;
  }

  it("charges +1 loaded tick per unpaved plain tile at 80% coverage and upgrades 6C3M -> 8C4M", () => {
    const allTiles = horizontalLine(12, 26, 25);
    assert.equal(allTiles.length, 15);
    const roads = allTiles.slice(0, 12);
    const home = mkRoom("W80N80", {
      owned: true,
      spawn: { name: "Sp80", x: 28, y: 25 },
      ctrl: { id: "c80", x: 28, y: 5 },
      sources: [{ id: "s80", x: 11, y: 25 }],
      roads
    });
    (global as any).Game = {
      time: 1,
      rooms: { W80N80: home },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: () => ({ get: plainTerrain }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const g = buildNodeGraph(home);
    const e = g.nodes["src:s80"].edges["spawn:W80N80"];
    assert.isTrue(e.roaded);
    assert.closeTo(e.roadCoverage ?? 0, 12 / 15, 1e-9);
    assert.equal(e.dist, Math.ceil((e.steps + 3 + e.steps) / 2));

    const fleet = haulerFleetFor(10, e.dist + 1, 1800, true, false, e.dist + 1, true)!;
    assert.equal(fleet.count, 1);
    assert.equal(fleet.body.carry, 8);
    assert.equal(fleet.body.move, 4);
  });

  it("keeps 93% coverage roaded with +1 loaded tick, 100% unchanged, and <80% unpenalized", () => {
    const allTiles = horizontalLine(12, 26, 25);
    const roads: { x: number; y: number }[] = allTiles.slice(0, 10);
    const home = mkRoom("W81N81", {
      owned: true,
      spawn: { name: "Sp81", x: 28, y: 25 },
      ctrl: { id: "c81", x: 28, y: 5 },
      sources: [{ id: "s81", x: 11, y: 25 }],
      roads
    });
    (global as any).Game = {
      time: 1,
      rooms: { W81N81: home },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: () => ({ get: plainTerrain }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const below = buildNodeGraph(home).nodes["src:s81"].edges["spawn:W81N81"];
    assert.isFalse(below.roaded);
    assert.equal(below.dist, below.steps);

    (global as any).Game.time = 2;
    roads.push(...allTiles.slice(10, 14));
    const oneGap = buildNodeGraph(home).nodes["src:s81"].edges["spawn:W81N81"];
    assert.isTrue(oneGap.roaded);
    assert.equal(oneGap.dist, Math.ceil((oneGap.steps + 1 + oneGap.steps) / 2));

    (global as any).Game.time = 3;
    roads.push(allTiles[14]);
    const full = buildNodeGraph(home).nodes["src:s81"].edges["spawn:W81N81"];
    assert.isTrue(full.roaded);
    assert.equal(full.dist, full.steps);
  });

  it("charges +1 per unpaved plain and +5 extra loaded ticks per unpaved swamp on a roaded corridor", () => {
    const allTiles = horizontalLine(12, 26, 25);
    const roads = allTiles.slice(0, 13);
    const home = mkRoom("W82N82", {
      owned: true,
      spawn: { name: "Sp82", x: 28, y: 25 },
      ctrl: { id: "c82", x: 28, y: 5 },
      sources: [{ id: "s82", x: 11, y: 25 }],
      roads
    });
    (global as any).Game = {
      time: 1,
      rooms: { W82N82: home },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => {
            if (x === 0 || x === 49 || y === 0 || y === 49) return 1;
            if (x === 25) return 2;
            return 0;
          }
        }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const e = buildNodeGraph(home).nodes["src:s82"].edges["spawn:W82N82"];
    assert.isTrue(e.roaded);
    const expectedLoaded = e.steps + 4 + 1 + 5;
    assert.equal(e.dist, Math.ceil((expectedLoaded + e.steps) / 2));
  });

  it("charges unpaved plain tiles on roaded cross-room corridors and clears when paved", () => {
    const homeRoads = horizontalLine(41, 48, 25);
    const remoteRoads = horizontalLine(1, 5, 25);
    const home = mkRoom("W83N83", {
      owned: true,
      spawn: { name: "Sp83", x: 40, y: 25 },
      ctrl: { id: "c83", x: 25, y: 5 },
      sources: [],
      roads: homeRoads,
      exitTo: { W82N83: globals.FIND_EXIT_RIGHT }
    });
    const remote = mkRoom("W82N83", {
      owned: false,
      ctrl: { id: "c82r", x: 25, y: 5 },
      sources: [{ id: "s82r", x: 8, y: 25 }],
      roads: remoteRoads,
      exitTo: { W83N83: globals.FIND_EXIT_LEFT }
    });
    const terrainFor = (name: string) => (x: number, y: number) => {
      if (y === 0 || y === 49) return 1;
      if (name === "W83N83" && x === 0) return 1;
      if (name === "W82N83" && x === 49) return 1;
      return 0;
    };
    (global as any).Game = {
      time: 1,
      rooms: { W83N83: home, W82N83: remote },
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
    const e1 = g1.nodes["src:s82r"].edges["spawn:W83N83"];
    assert.isTrue(e1.roaded);
    assert.equal(e1.dist, Math.ceil((e1.steps + 2 + e1.steps) / 2));

    (global as any).Game.time = 2;
    remoteRoads.push({ x: 0, y: 25 }, { x: 6, y: 25 }, { x: 7, y: 25 });
    homeRoads.push({ x: 49, y: 25 });
    const g2 = buildNodeGraph(home);
    const e2 = g2.nodes["src:s82r"].edges["spawn:W83N83"];
    assert.isTrue(e2.roaded);
    assert.equal(e2.dist, e2.steps);
  });
});
