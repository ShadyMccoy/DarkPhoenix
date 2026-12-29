/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { walkPath } from "../../src/ops/paths";

describe("SWAMP-DIST-PHYSICS measureRoad asymmetric empty-return and paved swamp credit", () => {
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
    const myStructs = spawnObj ? [spawnObj] : [];
    return {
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
  }

  it("credits empty return and paved swamp tiles on cross-room edges while keeping spawnNode.walks terrain-weighted", () => {
    const homeRoads: { x: number; y: number }[] = [];
    const remoteRoads: { x: number; y: number }[] = [];
    const home = mkRoom("W70N70", {
      owned: true,
      spawn: { name: "Sp70", x: 10, y: 25 },
      ctrl: { id: "c70", x: 25, y: 5 },
      sources: [],
      roads: homeRoads,
      exitTo: { W71N70: globals.FIND_EXIT_LEFT }
    });
    const remote = mkRoom("W71N70", {
      owned: false,
      ctrl: { id: "c71", x: 25, y: 5 },
      sources: [{ id: "s71", x: 40, y: 25 }],
      roads: remoteRoads,
      exitTo: { W70N70: globals.FIND_EXIT_RIGHT }
    });

    const reads = { W70N70: 0, W71N70: 0 };
    const terrainFor = (name: string) => (x: number, y: number) => {
      if (name in reads) reads[name as keyof typeof reads]++;
      if (y === 0 || y === 49) return 1;
      if (name === "W71N70" && x === 0) return 1;
      if (name === "W70N70" && x === 49) return 1;
      if (name === "W71N70" && x >= 42 && x <= 46) return 2;
      return 0;
    };

    const raw = walkPath(
      terrainFor,
      { room: "W71N70", x: 40, y: 25 },
      { room: "W70N70", x: 10, y: 25 },
      1
    )!;
    assert.equal(raw.dist, raw.steps + 20, "expected 5 swamp tiles adding 20 fatigue cost");

    (global as any).Game = {
      time: 1,
      rooms: { W70N70: home, W71N70: remote },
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
    const e1 = g1.nodes["src:s71"].edges["spawn:W70N70"];
    const e1Rev = g1.spawnNode!.edges["src:s71"];
    assert.equal(e1.steps, raw.steps);
    assert.equal(e1.dist, Math.ceil((raw.dist + raw.steps) / 2), "unpaved swamp edge must halve round-trip cost");
    assert.equal(e1Rev.dist, Math.ceil((raw.dist + raw.steps) / 2), "reverse unpaved swamp edge must match");
    assert.equal(g1.spawnNode!.walks!.Sp70["src:s71"], raw.dist, "spawnNode.walks must stay terrain-weighted (MS-W3-2)");

    (global as any).Game.time = 2;
    remoteRoads.push({ x: 42, y: 25 }, { x: 43, y: 25 }, { x: 44, y: 25 });
    const g2 = buildNodeGraph(home);
    const e2 = g2.nodes["src:s71"].edges["spawn:W70N70"];
    const expectedPartial = Math.ceil((Math.max(raw.steps, raw.dist - 4 * 3) + raw.steps) / 2);
    assert.equal(e2.dist, expectedPartial, "3 paved swamps must subtract 12 from loaded leg");
    assert.equal(g2.spawnNode!.walks!.Sp70["src:s71"], raw.dist, "spawnNode.walks must stay terrain-weighted");

    (global as any).Game.time = 3;
    reads.W70N70 = 0;
    reads.W71N70 = 0;
    remoteRoads.push({ x: 45, y: 25 }, { x: 46, y: 25 });
    const g3 = buildNodeGraph(home);
    const e3 = g3.nodes["src:s71"].edges["spawn:W70N70"];
    assert.equal(reads.W70N70 + reads.W71N70, 0, "roadSig update must not re-read terrain");
    assert.equal(e3.dist, raw.steps, "all 5 swamps paved must reduce effective one-way dist to steps");
    assert.equal(g3.spawnNode!.walks!.Sp70["src:s71"], raw.dist, "spawnNode.walks must stay terrain-weighted");
  });

  it("credits empty return and paved swamp tiles on same-room edges while keeping spawnNode.walks terrain-weighted", () => {
    const roads: { x: number; y: number }[] = [];
    const home = mkRoom("W72N72", {
      owned: true,
      spawn: { name: "Sp72", x: 10, y: 25 },
      ctrl: { id: "c72", x: 25, y: 5 },
      sources: [{ id: "s72", x: 30, y: 25 }],
      roads
    });

    const terrainFor = () => (x: number, y: number) => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return 1;
      if (x >= 20 && x <= 24) return 2;
      return 0;
    };

    const raw = walkPath(
      terrainFor,
      { room: "W72N72", x: 30, y: 25 },
      { room: "W72N72", x: 10, y: 25 },
      1
    )!;
    assert.equal(raw.dist, raw.steps + 20, "expected 5 swamp tiles adding 20 fatigue cost");

    (global as any).Game = {
      time: 1,
      rooms: { W72N72: home },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: () => ({ get: terrainFor() }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const g1 = buildNodeGraph(home);
    const e1 = g1.nodes["src:s72"].edges["spawn:W72N72"];
    assert.equal(e1.dist, Math.ceil((raw.dist + raw.steps) / 2), "unpaved same-room swamp must halve round-trip cost");
    assert.equal(g1.spawnNode!.walks!.Sp72["src:s72"], raw.dist, "spawnNode.walks must stay terrain-weighted (MS-W3-2)");

    (global as any).Game.time = 2;
    roads.push({ x: 20, y: 25 }, { x: 21, y: 25 }, { x: 22, y: 25 });
    const g2 = buildNodeGraph(home);
    const e2 = g2.nodes["src:s72"].edges["spawn:W72N72"];
    assert.equal(
      e2.dist,
      Math.ceil((Math.max(raw.steps, raw.dist - 4 * 3) + raw.steps) / 2),
      "3 paved same-room swamps must subtract 12 from loaded leg"
    );
    assert.equal(g2.spawnNode!.walks!.Sp72["src:s72"], raw.dist, "spawnNode.walks must stay terrain-weighted");

    (global as any).Game.time = 3;
    roads.push({ x: 23, y: 25 }, { x: 24, y: 25 });
    const g3 = buildNodeGraph(home);
    const e3 = g3.nodes["src:s72"].edges["spawn:W72N72"];
    assert.equal(e3.dist, raw.steps, "all 5 same-room swamps paved must reduce effective one-way dist to steps");
    assert.equal(g3.spawnNode!.walks!.Sp72["src:s72"], raw.dist, "spawnNode.walks must stay terrain-weighted");
  });

  it("leaves plain edges unchanged", () => {
    const home = mkRoom("W73N73", {
      owned: true,
      spawn: { name: "Sp73", x: 10, y: 25 },
      ctrl: { id: "c73", x: 25, y: 5 },
      sources: [{ id: "s73", x: 30, y: 25 }],
      roads: []
    });
    (global as any).Game = {
      time: 1,
      rooms: { W73N73: home },
      creeps: {},
      spawns: {},
      gcl: { level: 1 },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };
    const g = buildNodeGraph(home);
    const e = g.nodes["src:s73"].edges["spawn:W73N73"];
    assert.equal(e.dist, e.steps);
    assert.equal(g.spawnNode!.walks!.Sp73["src:s73"], e.steps);
  });
});
