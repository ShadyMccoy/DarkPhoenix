/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Survey, offeredSites, paybackTicks } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function setupGlobals(terrains: Record<string, (x: number, y: number) => number>, rooms: Record<string, any> = {}) {
  const g = global as any;
  const keys = [
    "Game",
    "RoomPosition",
    "CONTROLLER_STRUCTURES",
    "EXTENSION_ENERGY_CAPACITY",
    "STRUCTURE_ROAD",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_STORAGE",
    "STRUCTURE_LINK",
    "STRUCTURE_SPAWN",
    "STRUCTURE_TERMINAL",
    "STRUCTURE_TOWER",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "ERR_NO_PATH",
    "ERR_INVALID_ARGS",
    "LOOK_STRUCTURES",
    "SOURCE_ENERGY_CAPACITY",
    "CREEP_LIFE_TIME",
    "FIND_EXIT_TOP",
    "FIND_EXIT_BOTTOM",
    "FIND_EXIT_LEFT",
    "FIND_EXIT_RIGHT"
  ];
  const saved: Record<string, any> = {};
  for (const k of keys) saved[k] = g[k];
  for (const k of keys) {
    if (k !== "Game" && k !== "RoomPosition") g[k] = C[k];
  }
  g.RoomPosition = class RoomPosition {
    x: number;
    y: number;
    roomName: string;
    constructor(x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    }
  };
  g.Game = {
    rooms,
    map: {
      getRoomTerrain: (name: string) => ({
        get: terrains[name] ?? (() => 0)
      })
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) g[k] = v;
  };
}

function makeCostMatrix() {
  const data = new Map<number, number>();
  return {
    clone() {
      const copy = makeCostMatrix();
      for (const [k, v] of data) copy.set(Math.floor(k / 50), k % 50, v);
      return copy;
    },
    set(x: number, y: number, val: number) {
      data.set(x * 50 + y, val);
    },
    get(x: number, y: number) {
      return data.get(x * 50 + y) ?? 0;
    }
  };
}

function makeHaulOps(
  kind: "haul" | "roadHaul",
  fromId: string,
  toId: string,
  spawnEnergyEt: number,
  dist: number
): [Op, Op] {
  const base = {
    spawnNodeId: "spawn",
    supply: flow("energy", fromId, 10),
    toNodeId: toId,
    body: { work: 0, carry: 12, move: kind === "roadHaul" ? 6 : 12 },
    count: 1,
    walk: 0,
    dist
  };
  const [hire, op]: [Op, Op] =
    kind === "roadHaul"
      ? makeCrewedOp("roadHaul", "W1N1", { ...base, tiles: dist }, { priority: 1, replaceLead: 0 })
      : makeCrewedOp("haul", "W1N1", base, { priority: 1, replaceLead: 0 });
  (hire as any).score = { ...hire.score, energyEt: spawnEnergyEt };
  return [hire, op];
}

const keyOf = (x: number, y: number) => x * 50 + y;

describe("ROAD-PAYBACK-82K", () => {
  describe("home roaded route avoids duplicate detour around unbuilt kept tiles", () => {
    const directPath = Array.from({ length: 10 }, (_, i) => ({ x: 30 - i, y: 20 }));
    const detourPath = [
      ...Array.from({ length: 10 }, (_, i) => ({ x: 30 - i, y: 15 })),
      { x: 20, y: 16 },
      { x: 20, y: 17 }
    ];
    const unbuiltTerminal = { x: 26, y: 20 };

    function homeSurvey(roaded: boolean, extraBuilt: Array<{ x: number; y: number }> = []): Survey {
      const spawn = {
        id: "spawn",
        kind: "spawn",
        room: "W1N1",
        x: 19,
        y: 20,
        stores: [{ structureType: C.STRUCTURE_STORAGE, pos: { x: 20, y: 20 } }],
        spawns: [{}]
      };
      const src = {
        id: "src:0e",
        kind: "source",
        room: "W1N1",
        x: 31,
        y: 20,
        edges: { spawn: { to: "spawn", dist: directPath.length + 1, steps: directPath.length + 1, roaded } }
      };
      const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 10, y: 10 };
      const roadPositions = new Set(extraBuilt.map(t => keyOf(t.x, t.y)));
      return {
        graph: {
          roomName: "W1N1",
          raids: {},
          rooms: { W1N1: { rcl: 6, energyCapacityAvailable: 2300 } },
          built: { road: roadPositions.size, extension: 40, container: 3, storage: 1, spawn: 1, link: 3, tower: 2 },
          openSites: [],
          nodes: { spawn, "src:0e": src, ctrl },
          sourceNodes: [src],
          controllerNode: ctrl,
          spawnNode: spawn,
          hasStorage: true,
          roadPositions,
          containerPositions: new Set<number>(),
          occupiedPositions: new Set<number>()
        },
        placement: {
          extensions: [],
          sourceContainers: {},
          controllerContainer: null,
          controllerLink: null,
          sourceLinks: {},
          spawnLink: null,
          storage: null,
          terminal: { structureType: C.STRUCTURE_TERMINAL, x: unbuiltTerminal.x, y: unbuiltTerminal.y, forNodeId: "spawn", score: 1 },
          towers: [],
          spawns: []
        },
        ops: makeHaulOps(roaded ? "roadHaul" : "haul", "src:0e", "spawn", 0.5068, directPath.length + 1),
        budget: 2300
      } as unknown as Survey;
    }

    function makeHomeRoom() {
      return {
        findPath: (_from: any, _to: any, opts?: { costCallback?: (name: string, m: any) => any }) => {
          if (opts?.costCallback) {
            const m = opts.costCallback("W1N1", makeCostMatrix());
            if (m.get(unbuiltTerminal.x, unbuiltTerminal.y) >= 255) return detourPath;
          }
          return directPath;
        }
      };
    }

    it("emits no road offer when a roaded home route is already paved and only unbuilt kept triggers a detour", () => {
      const restore = setupGlobals({ W1N1: () => 0 }, { W1N1: makeHomeRoom() });
      try {
        const offers = offeredSites(homeSurvey(true, directPath)).filter(s => s.structureType === C.STRUCTURE_ROAD);
        assert.deepEqual(
          offers,
          [],
          `expected no duplicate detour offer on already-roaded route, got: ${offers.map(o => `${o.id}(${o.tiles?.length ?? 0}t)`).join(",")}`
        );
      } finally {
        restore();
      }
    });

    it("preserves unroaded swamp tiles on an already-roaded home route", () => {
      const swampTile = { x: 25, y: 20 };
      const restore = setupGlobals(
        { W1N1: (x, y) => (x === swampTile.x && y === swampTile.y ? C.TERRAIN_MASK_SWAMP : 0) },
        { W1N1: makeHomeRoom() }
      );
      try {
        const built = directPath.filter(t => t.x !== swampTile.x || t.y !== swampTile.y);
        const offers = offeredSites(homeSurvey(true, built)).filter(s => s.structureType === C.STRUCTURE_ROAD);
        assert.equal(offers.length, 1);
        assert.deepEqual(
          offers[0].tiles?.map(t => [t.x, t.y]),
          [[swampTile.x, swampTile.y]]
        );
      } finally {
        restore();
      }
    });

    it("still offers a real plain gap tile on an already-roaded route without detouring", () => {
      const gapTile = { x: 22, y: 20 };
      const restore = setupGlobals({ W1N1: () => 0 }, { W1N1: makeHomeRoom() });
      try {
        const built = directPath.filter(t => t.x !== gapTile.x || t.y !== gapTile.y);
        const offers = offeredSites(homeSurvey(true, built)).filter(s => s.structureType === C.STRUCTURE_ROAD);
        assert.equal(offers.length, 1);
        assert.deepEqual(
          offers[0].tiles?.map(t => [t.x, t.y]),
          [[gapTile.x, gapTile.y]]
        );
      } finally {
        restore();
      }
    });

    it("still detours around unbuilt kept tiles when the home route is unroaded", () => {
      const restore = setupGlobals({ W1N1: () => 0 }, { W1N1: makeHomeRoom() });
      try {
        const offers = offeredSites(homeSurvey(false, directPath)).filter(s => s.structureType === C.STRUCTURE_ROAD);
        assert.equal(offers.length, 1);
        assert.equal(offers[0].tiles?.length, detourPath.length);
      } finally {
        restore();
      }
    });
  });

  describe("remoteRoads uses full route edge distance denominator", () => {
    it("prices remote swamp tiles against from.edges[to.id].dist instead of in-room walked length", () => {
      const walked = Array.from({ length: 17 }, (_, i) => ({ x: 17 - i, y: 25 }));
      const remoteRoom = {
        findExitTo: () => C.FIND_EXIT_LEFT,
        find: () => [{ x: 0, y: 25 }],
        lookForAt: () => [],
        findPath: () => walked
      };
      const terrain = (x: number, y: number): number => (y === 25 && x >= 1 && x <= 8 ? C.TERRAIN_MASK_SWAMP : 0);
      const restore = setupGlobals({ W1N1: () => 0, W2N2: terrain }, { W2N2: remoteRoom });
      try {
        const crewEt = 2.4182;
        const fullDist = 83;
        const spawn = { id: "spawn", kind: "spawn", room: "W1N1", x: 25, y: 25, stores: [], spawns: [{}] };
        const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10 };
        const rs = {
          id: "src:19",
          kind: "source",
          room: "W2N2",
          x: 18,
          y: 25,
          edges: {
            spawn: { to: "spawn", dist: 79, steps: 79, roaded: false },
            ctrl: { to: "ctrl", dist: fullDist, steps: fullDist, roaded: false }
          }
        };
        const survey = {
          graph: {
            roomName: "W1N1",
            raids: {},
            rooms: { W1N1: { rcl: 7, energyCapacityAvailable: 5200 } },
            built: { road: 0, extension: 50, container: 5, storage: 1, spawn: 2, link: 3, tower: 2 },
            openSites: [],
            nodes: { spawn, ctrl, "src:19": rs },
            sourceNodes: [rs],
            controllerNode: ctrl,
            spawnNode: spawn,
            hasStorage: true,
            roadPositions: new Set<number>(),
            containerPositions: new Set<number>(),
            occupiedPositions: new Set<number>()
          },
          placement: {
            extensions: [],
            sourceContainers: {},
            controllerContainer: null,
            controllerLink: null,
            sourceLinks: {},
            spawnLink: null,
            storage: null,
            spawns: [],
            towers: []
          },
          ops: makeHaulOps("haul", "src:19", "ctrl", crewEt, fullDist + 1),
          budget: 5200
        } as unknown as Survey;

        const offers = offeredSites(survey).filter(s => s.structureType === C.STRUCTURE_ROAD);
        assert.equal(offers.length, 1);
        const offer = offers[0];
        assert.equal(offer.cost, 8 * 1500);
        assert.closeTo(offer.gainEt, (8 * 6 * 0.25 * crewEt) / fullDist, 1e-6);
        assert.isAbove(paybackTicks(offer), 30000);
      } finally {
        restore();
      }
    });

    it("never uses cross-room Chebyshev coordinates when from.edges is absent", () => {
      const walked = [{ x: 1, y: 25 }];
      const remoteRoom = {
        findExitTo: () => C.FIND_EXIT_LEFT,
        find: () => [{ x: 0, y: 25 }],
        lookForAt: () => [],
        findPath: () => walked
      };
      const restore = setupGlobals(
        { W1N1: () => 0, W2N1: (x, y) => (x === 1 && y === 25 ? C.TERRAIN_MASK_SWAMP : 0) },
        { W2N1: remoteRoom }
      );
      try {
        const crewEt = 2.0;
        const spawn = { id: "spawn", kind: "spawn", room: "W1N1", x: 49, y: 25, stores: [], spawns: [{}] };
        const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10 };
        const rs = { id: "src:near", kind: "source", room: "W2N1", x: 2, y: 25 };
        const survey = {
          graph: {
            roomName: "W1N1",
            raids: {},
            rooms: { W1N1: { rcl: 6, energyCapacityAvailable: 2300 } },
            built: { road: 0, extension: 40, container: 5, storage: 1, spawn: 1, link: 3, tower: 2 },
            openSites: [],
            nodes: { spawn, ctrl, "src:near": rs },
            sourceNodes: [rs],
            controllerNode: ctrl,
            spawnNode: spawn,
            hasStorage: true,
            roadPositions: new Set<number>(),
            containerPositions: new Set<number>(),
            occupiedPositions: new Set<number>()
          },
          placement: {
            extensions: [],
            sourceContainers: {},
            controllerContainer: null,
            controllerLink: null,
            sourceLinks: {},
            spawnLink: null,
            storage: null,
            spawns: [],
            towers: []
          },
          ops: makeHaulOps("haul", "src:near", "spawn", crewEt, 3),
          budget: 2300
        } as unknown as Survey;

        const offers = offeredSites(survey).filter(s => s.structureType === C.STRUCTURE_ROAD);
        assert.equal(offers.length, 1);
        assert.closeTo(offers[0].gainEt, (1 * 6 * 0.25 * crewEt) / 2, 1e-6);
      } finally {
        restore();
      }
    });
  });
});
