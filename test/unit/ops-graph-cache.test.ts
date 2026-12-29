/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph, worldNodes } from "../../src/ops/nodes";
import { walkPath } from "../../src/ops/paths";

type Paint = (x: number, y: number) => number;

const bordered: Paint = (x, y) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0);
const openEdge =
  (sides: Partial<Record<"N" | "E" | "S" | "W", (k: number) => boolean>>, base: Paint = bordered): Paint =>
  (x, y) => {
    if (y === 0 && sides.N && sides.N(x)) return 0;
    if (x === 49 && sides.E && sides.E(y)) return 0;
    if (y === 49 && sides.S && sides.S(x)) return 0;
    if (x === 0 && sides.W && sides.W(y)) return 0;
    return base(x, y);
  };

describe("PERF-1 graph and path caching", () => {
  describe("walkPath cross-room fast-reject and scratch buffer reuse", () => {
    it("rejects walled-off and mismatched-exit room pairs without flooding tiles", () => {
      let reads = 0;
      const counted = (rooms: Record<string, Paint>) => (name: string) => {
        const p = rooms[name];
        return (
          p &&
          ((x: number, y: number) => {
            reads++;
            return p(x, y);
          })
        );
      };

      const walled = counted({ W0N0: bordered, W1N0: bordered });
      assert.isNull(walkPath(walled, { room: "W0N0", x: 25, y: 25 }, { room: "W1N0", x: 25, y: 25 }, 1));
      assert.isBelow(reads, 400, "walled room should reject after border check, not tile flood");

      reads = 0;
      const mismatched = counted({
        W0N0: openEdge({ W: y => y >= 5 && y <= 10 }),
        W1N0: openEdge({ E: y => y >= 35 && y <= 40 })
      });
      assert.isNull(walkPath(mismatched, { room: "W0N0", x: 25, y: 25 }, { room: "W1N0", x: 25, y: 25 }, 1));
      assert.isBelow(reads, 600, "mismatched exits should reject without full BFS");
    });

    it("finds detour paths through a neighboring room and stays exact across repeated scratch-buffer calls", () => {
      const band = (k: number) => k >= 20 && k <= 25;
      const rooms: Record<string, Paint> = {
        W0N0: openEdge({ N: band }),
        W1N0: openEdge({ N: band }),
        W0N1: openEdge({ S: band, W: band }),
        W1N1: openEdge({ S: band, E: band })
      };
      const terrainOf = (name: string) => rooms[name];

      const detour = walkPath(terrainOf, { room: "W0N0", x: 22, y: 5 }, { room: "W1N0", x: 22, y: 5 }, 1);
      assert.deepEqual(detour, { dist: 57, steps: 57 });

      // Call directly after a large cross-room path to catch stale distBuf/stepsBuf data.
      const zero = walkPath(terrainOf, { room: "W0N0", x: 22, y: 5 }, { room: "W0N0", x: 23, y: 5 }, 1);
      assert.deepEqual(zero, { dist: 0, steps: 0 });

      const direct = walkPath(terrainOf, { room: "W0N0", x: 10, y: 10 }, { room: "W0N0", x: 20, y: 10 }, 1);
      assert.deepEqual(direct, { dist: 9, steps: 9 });
    });
  });

  describe("buildNodeGraph per-tick scan and measureRoad caching", () => {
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
      CREEP_LIFE_TIME: 1500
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
        finds?: Record<number, number>;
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
      let exitCalls = 0;
      const room: any = {
        name,
        controller: ctrlObj,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        getExitCalls: () => exitCalls,
        resetExitCalls: () => {
          exitCalls = 0;
        },
        findExitTo(other: string) {
          exitCalls++;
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
          if (opts.finds) opts.finds[type] = (opts.finds[type] ?? 0) + 1;
          if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
          if (type === globals.FIND_MY_STRUCTURES) return spawnObj ? [spawnObj] : [];
          if (type === globals.FIND_STRUCTURES) return [...(spawnObj ? [spawnObj] : []), ...roadStructures()];
          if (type === globals.FIND_SOURCES) return srcObjs;
          return [];
        }
      };
      return room;
    }

    it("updates road coverage on road changes and avoids terrain reads on steady-state ticks", () => {
      const homeRoads: { x: number; y: number }[] = [];
      const remoteRoads: { x: number; y: number }[] = [];
      const home = mkRoom("W40N40", {
        owned: true,
        spawn: { name: "Sp40", x: 10, y: 25 },
        ctrl: { id: "c40", x: 10, y: 15 },
        sources: [{ id: "s40", x: 16, y: 25 }],
        roads: homeRoads,
        exitTo: { W41N40: globals.FIND_EXIT_LEFT }
      });
      const remote = mkRoom("W41N40", {
        owned: false,
        ctrl: { id: "c41", x: 40, y: 15 },
        sources: [{ id: "s41", x: 44, y: 25 }],
        roads: remoteRoads,
        exitTo: { W40N40: globals.FIND_EXIT_RIGHT }
      });

      const terrainReads = { W40N40: 0, W41N40: 0 };
      const roomsMap: Record<string, any> = { W40N40: home, W41N40: remote };
      const terrainFor = (name: string) => (x: number, y: number) => {
        if (name === "W40N40" || name === "W41N40") terrainReads[name]++;
        if (y === 0 || y === 49) return 1;
        if (name === "W40N40" && x === 49) return 1;
        if (name === "W41N40" && x === 0) return 1;
        if ((x === 0 && name === "W40N40") || (x === 49 && name === "W41N40")) return y === 25 ? 0 : 1;
        return x % 2 === 0 ? 2 : 0;
      };
      (global as any).Game = {
        time: 1,
        rooms: roomsMap,
        creeps: {},
        spawns: {},
        gcl: { level: 1 },
        map: {
          getRoomTerrain: (name: string) => ({ get: terrainFor(name) }),
          getRoomStatus: () => ({ status: "normal" }),
          describeExits: () => ({})
        }
      };

      // Tick 1: zero roads -> cross-room and same-room edges omit roaded (exact original behavior).
      const g1 = buildNodeGraph(home);
      assert.isUndefined(g1.spawnNode!.edges["src:s40"].roaded);
      assert.isUndefined(g1.spawnNode!.edges["src:s41"].roaded);

      // Tick 2: pave full same-room corridor (x=11..14, y=25) and full cross-room legs.
      (global as any).Game.time = 2;
      for (let x = 11; x <= 14; x++) homeRoads.push({ x, y: 25 });
      for (let x = 1; x <= 9; x++) homeRoads.push({ x, y: 25 });
      for (let x = 46; x <= 48; x++) remoteRoads.push({ x, y: 25 });
      const g2 = buildNodeGraph(home);
      assert.isTrue(g2.spawnNode!.edges["src:s40"].roaded);
      assert.equal(g2.spawnNode!.edges["src:s40"].roadCoverage, 1);
      assert.isTrue(g2.spawnNode!.edges["src:s41"].roaded);
      assert.equal(g2.spawnNode!.edges["src:s41"].roadCoverage, 1);

      // Tick 3: steady state -> zero terrain reads and zero findExitTo calls.
      (global as any).Game.time = 3;
      terrainReads.W40N40 = 0;
      terrainReads.W41N40 = 0;
      home.resetExitCalls();
      remote.resetExitCalls();
      const g3 = buildNodeGraph(home);
      assert.equal(terrainReads.W40N40, 0);
      assert.equal(terrainReads.W41N40, 0);
      assert.equal(home.getExitCalls(), 0);
      assert.equal(remote.getExitCalls(), 0);
      assert.equal(g3.spawnNode!.edges["src:s40"].roadCoverage, 1);
      assert.equal(g3.spawnNode!.edges["src:s41"].roadCoverage, 1);

      // Tick 4: swap one road out and move it off-corridor (same count, different roadSig!).
      (global as any).Game.time = 4;
      homeRoads.splice(0, 1, { x: 30, y: 30 });
      remoteRoads.splice(0, 1, { x: 30, y: 30 });
      terrainReads.W41N40 = 0;
      const g4 = buildNodeGraph(home);
      assert.isBelow(g4.spawnNode!.edges["src:s40"].roadCoverage!, 1);
      assert.isBelow(g4.spawnNode!.edges["src:s41"].roadCoverage!, 1);
      assert.equal(terrainReads.W41N40, 0, "cross-room recount should reuse cached geometry without terrain reads");
    });

    it("scans each visible room once per tick across multiple owned rooms and invalidates on Game.rooms replacement", () => {
      const findsA: Record<number, number> = {};
      const findsB: Record<number, number> = {};
      const findsC: Record<number, number> = {};
      const rA = mkRoom("W50N50", {
        owned: true,
        spawn: { name: "SpA", x: 25, y: 25 },
        ctrl: { id: "cA", x: 25, y: 15 },
        sources: [{ id: "sA", x: 25, y: 35 }],
        roads: [],
        finds: findsA
      });
      const rB = mkRoom("W51N50", {
        owned: true,
        spawn: { name: "SpB", x: 25, y: 25 },
        ctrl: { id: "cB", x: 25, y: 15 },
        sources: [{ id: "sB", x: 25, y: 35 }],
        roads: [],
        finds: findsB
      });
      const rC = mkRoom("W52N50", {
        owned: true,
        spawn: { name: "SpC", x: 25, y: 25 },
        ctrl: { id: "cC", x: 25, y: 15 },
        sources: [{ id: "sC", x: 25, y: 35 }],
        roads: [],
        finds: findsC
      });
      (global as any).Game = {
        time: 1,
        rooms: { W50N50: rA, W51N50: rB, W52N50: rC },
        creeps: {},
        spawns: {},
        gcl: { level: 1 },
        map: {
          getRoomTerrain: () => ({ get: bordered }),
          getRoomStatus: () => ({ status: "normal" }),
          describeExits: () => ({})
        }
      };

      buildNodeGraph(rA);
      buildNodeGraph(rB);
      buildNodeGraph(rC);

      for (const finds of [findsA, findsB, findsC]) {
        assert.equal(finds[globals.FIND_SOURCES], 1);
        assert.equal(finds[globals.FIND_STRUCTURES], 1);
        assert.equal(finds[globals.FIND_MY_STRUCTURES], 1);
        assert.equal(finds[globals.FIND_DROPPED_RESOURCES], 1);
        assert.equal(finds[globals.FIND_MY_SPAWNS], 1);
      }

      const world = worldNodes();
      for (const id of ["W50N50", "W51N50", "W52N50"].map(r => `spawn:${r}`)) assert.property(world, id);
      for (const id of ["ctrl:cA", "ctrl:cB", "ctrl:cC", "src:sA", "src:sB", "src:sC"]) assert.property(world, id);
      assert.deepEqual(
        Object.keys(buildNodeGraph(rB).nodes).filter(id => id.startsWith("spawn:")),
        ["spawn:W51N50"],
        "a room's own view is unchanged"
      );

      // Replacing Game.rooms at the same Game.time must rebuild the tick cache.
      (global as any).Game.rooms = { W50N50: rA };
      const fresh = buildNodeGraph(rA);
      assert.equal(findsA[globals.FIND_SOURCES], 2);
      assert.isFalse(fresh.sourceNodes.find(s => s.id === "src:sB")?.live ?? false);
    });
  });
});
