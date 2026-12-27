/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Survey, bestSite, paybackTicks } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function setupGlobals(terrains: Record<string, (x: number, y: number) => number>, rooms: Record<string, any> = {}) {
  const g = global as any;
  const saved = {
    Game: g.Game,
    CONTROLLER_STRUCTURES: g.CONTROLLER_STRUCTURES,
    EXTENSION_ENERGY_CAPACITY: g.EXTENSION_ENERGY_CAPACITY,
    STRUCTURE_ROAD: g.STRUCTURE_ROAD,
    STRUCTURE_EXTENSION: g.STRUCTURE_EXTENSION,
    STRUCTURE_CONTAINER: g.STRUCTURE_CONTAINER,
    STRUCTURE_STORAGE: g.STRUCTURE_STORAGE,
    STRUCTURE_LINK: g.STRUCTURE_LINK,
    STRUCTURE_SPAWN: g.STRUCTURE_SPAWN,
    TERRAIN_MASK_WALL: g.TERRAIN_MASK_WALL,
    TERRAIN_MASK_SWAMP: g.TERRAIN_MASK_SWAMP,
    ERR_NO_PATH: g.ERR_NO_PATH,
    ERR_INVALID_ARGS: g.ERR_INVALID_ARGS,
    LOOK_STRUCTURES: g.LOOK_STRUCTURES,
    SOURCE_ENERGY_CAPACITY: g.SOURCE_ENERGY_CAPACITY
  };
  g.CONTROLLER_STRUCTURES = C.CONTROLLER_STRUCTURES;
  g.EXTENSION_ENERGY_CAPACITY = C.EXTENSION_ENERGY_CAPACITY;
  g.STRUCTURE_ROAD = C.STRUCTURE_ROAD;
  g.STRUCTURE_EXTENSION = C.STRUCTURE_EXTENSION;
  g.STRUCTURE_CONTAINER = C.STRUCTURE_CONTAINER;
  g.STRUCTURE_STORAGE = C.STRUCTURE_STORAGE;
  g.STRUCTURE_LINK = C.STRUCTURE_LINK;
  g.STRUCTURE_SPAWN = C.STRUCTURE_SPAWN;
  g.TERRAIN_MASK_WALL = C.TERRAIN_MASK_WALL;
  g.TERRAIN_MASK_SWAMP = C.TERRAIN_MASK_SWAMP;
  g.ERR_NO_PATH = C.ERR_NO_PATH;
  g.ERR_INVALID_ARGS = C.ERR_INVALID_ARGS;
  g.LOOK_STRUCTURES = C.LOOK_STRUCTURES;
  g.SOURCE_ENERGY_CAPACITY = C.SOURCE_ENERGY_CAPACITY;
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

function makeHaulOps(
  kind: "haul" | "roadHaul",
  fromId: string,
  toId: string,
  spawnEnergyEt: number,
  dist = 15
): [Op, Op] {
  const base = {
    spawnNodeId: "spawn",
    supply: flow("energy", fromId, 10),
    toNodeId: toId,
    body: { work: 0, carry: 6, move: kind === "roadHaul" ? 3 : 6 },
    count: 1,
    walk: 0,
    dist
  };
  const [hire, op]: [Op, Op] =
    kind === "roadHaul"
      ? makeCrewedOp("roadHaul", "W0N0", { ...base, tiles: dist }, { priority: 1, replaceLead: 0 })
      : makeCrewedOp("haul", "W0N0", base, { priority: 1, replaceLead: 0 });
  (hire as any).score = { ...hire.score, energyEt: spawnEnergyEt };
  return [hire, op];
}

function homeSurvey(ops: Op[], builtRoads: Set<number> = new Set(), extPaybackGap = false): Survey {
  const spawn = { id: "spawn", kind: "spawn", room: "W0N0", x: 25, y: 25, stores: [], spawns: [{}] };
  const s1 = { id: "s1", kind: "source", room: "W0N0", x: 10, y: 20 };
  const s2 = { id: "s2", kind: "source", room: "W0N0", x: 10, y: 30 };
  const ctrl = { id: "ctrl", kind: "controller", room: "W0N0", x: 25, y: 5 };
  return {
    graph: {
      roomName: "W0N0",
      raids: {},
      rooms: { W0N0: { rcl: 4, energyCapacityAvailable: 1300 } },
      built: { road: builtRoads.size, extension: 0, container: 5, storage: 1, spawn: 1, link: 2 },
      openSites: [],
      nodes: { spawn, s1, s2, ctrl },
      sourceNodes: [s1, s2],
      controllerNode: ctrl,
      spawnNode: spawn,
      hasStorage: true,
      roadPositions: builtRoads,
      containerPositions: new Set<number>(),
      occupiedPositions: new Set<number>()
    },
    placement: {
      extensions: extPaybackGap ? [{ structureType: C.STRUCTURE_EXTENSION, x: 40, y: 40, score: 0, forNodeId: "spawn" }] : [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: null,
      sourceLinks: {},
      spawnLink: null,
      storage: null,
      towers: [],
      spawns: []
    },
    ops,
    budget: 800
  } as unknown as Survey;
}

describe("shared road tile pricing (W6-16)", () => {
  it("paves the trunk two home sources share first, and charges the second route only for its branch", () => {
    const restore = setupGlobals({ W0N0: () => 0 });
    try {
      const c1 = 1.2;
      const c2 = 1.0;
      const ops = [...makeHaulOps("haul", "s1", "spawn", c1), ...makeHaulOps("haul", "s2", "spawn", c2)];
      const first = bestSite(homeSurvey(ops))!;
      const tiles = first.tiles!;
      const trunk = tiles.filter(t => t.y === 25);
      assert.equal(trunk.length, 10);
      assert.deepEqual(tiles.slice(0, trunk.length), trunk, "a branch tile comes before the shared trunk");
      assert.closeTo(first.gainEt, (0.25 * (c1 * tiles.length + c2 * trunk.length)) / 15, 1e-9);

      const second = bestSite(homeSurvey(ops, new Set(tiles.map(t => t.x * 50 + t.y))))!;
      assert.notEqual(second.id, first.id);
      assert.isTrue(second.tiles!.every(t => t.y !== 25), "the shared trunk was charged twice");
      assert.equal(second.cost, 300 * (tiles.length - trunk.length));
    } finally {
      restore();
    }
  });

  it("lets a route with a shared trunk beat a competing structure when neither route alone can", () => {
    const restore = setupGlobals({ W0N0: () => 0 });
    try {
      const c = 1.5;
      const singleGain = (0.25 * c) / 15;
      const mine = {
        kind: "mine",
        id: "mine:s1",
        inputs: { sourceNodeId: "s1" },
        score: { gives: [{ good: "energy", at: "s1", rate: 10 }], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0 }
      } as unknown as Op;
      const ops1 = [mine, ...makeHaulOps("haul", "s1", "spawn", c)];
      const ops2 = [mine, ...makeHaulOps("haul", "s2", "spawn", c)];
      const opsBoth = [mine, ...makeHaulOps("haul", "s1", "spawn", c), ...makeHaulOps("haul", "s2", "spawn", c)];

      const extSite1 = bestSite(homeSurvey(ops1, new Set(), true))!;
      const extSite2 = bestSite(homeSurvey(ops2, new Set(), true))!;
      assert.equal(extSite1.structureType, C.STRUCTURE_EXTENSION, "single route s1 should lose to extension");
      assert.equal(extSite2.structureType, C.STRUCTURE_EXTENSION, "single route s2 should lose to extension");
      assert.isAbove(300 / singleGain, paybackTicks(extSite1));

      const sharedSite = bestSite(homeSurvey(opsBoth, new Set(), true))!;
      assert.equal(sharedSite.structureType, C.STRUCTURE_ROAD, "shared trunk should beat extension");
      assert.closeTo(sharedSite.gainEt, (sharedSite.tiles!.length + 10) * singleGain, 1e-9);
    } finally {
      restore();
    }
  });

  it("sums two remote routes sharing a swamp trunk inside the remote room", () => {
    const remoteRoom = {
      findExitTo: () => C.FIND_EXIT_RIGHT,
      find: () => [{ x: 49, y: 25 }],
      lookForAt: () => []
    };
    const restore = setupGlobals(
      { W0N0: () => 0, W1N0: () => C.TERRAIN_MASK_SWAMP },
      { W1N0: remoteRoom }
    );
    try {
      const c1 = 1.2;
      const c2 = 0.9;
      const ops = [...makeHaulOps("haul", "rs1", "spawn", c1, 30), ...makeHaulOps("haul", "rs2", "spawn", c2, 30)];
      const spawn = { id: "spawn", kind: "spawn", room: "W0N0", x: 25, y: 25, stores: [], spawns: [{}] };
      const rs1 = { id: "rs1", kind: "source", room: "W1N0", x: 34, y: 20 };
      const rs2 = { id: "rs2", kind: "source", room: "W1N0", x: 34, y: 30 };
      const ctrl = { id: "ctrl", kind: "controller", room: "W0N0", x: 25, y: 5 };
      const survey = {
        graph: {
          roomName: "W0N0",
          raids: {},
          rooms: { W0N0: { rcl: 4, energyCapacityAvailable: 1300 } },
          built: { road: 0, extension: 20, container: 5, storage: 1, spawn: 1, link: 2 },
          openSites: [],
          nodes: { spawn, rs1, rs2, ctrl },
          sourceNodes: [rs1, rs2],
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
          towers: [],
          spawns: []
        },
        ops,
        budget: 800
      } as unknown as Survey;

      const site = bestSite(survey)!;
      assert.equal(site.room, "W1N0");
      assert.equal(site.structureType, C.STRUCTURE_ROAD);
      const tiles = site.tiles!;
      const trunk = tiles.filter(t => t.y === 25);
      assert.isAbove(trunk.length, 0);
      assert.equal(site.cost, 1500 * tiles.length);
      assert.closeTo(site.gainEt, ((0.25 * (c1 * tiles.length + c2 * trunk.length)) / 15) * 6, 1e-9);
    } finally {
      restore();
    }
  });

  it("does not double-count two ops sharing the same leg", () => {
    const restore = setupGlobals({ W0N0: () => 0 });
    try {
      const c1 = 1.0;
      const c2 = 0.8;
      const ops = [...makeHaulOps("haul", "s1", "spawn", c1), ...makeHaulOps("roadHaul", "s1", "spawn", c2)];
      const site = bestSite(homeSurvey(ops))!;
      assert.equal(site.structureType, C.STRUCTURE_ROAD);
      assert.closeTo(site.gainEt, (site.tiles!.length * 0.25 * (c1 + c2)) / 15, 1e-9);
    } finally {
      restore();
    }
  });

  it("preserves single-route plain and swamp pricing", () => {
    const restore = setupGlobals({
      W0N0: (x, y) => (x === 15 && y === 25 ? C.TERRAIN_MASK_SWAMP : 0)
    });
    try {
      const c = 1.5;
      const ops = makeHaulOps("haul", "s1", "spawn", c);
      const site = bestSite(homeSurvey(ops))!;
      assert.equal(site.structureType, C.STRUCTURE_ROAD);
      const plainTiles = site.tiles!.length - 1;
      assert.equal(site.cost, 1500 + 300 * plainTiles);
      assert.closeTo(site.gainEt, ((0.25 * c) / 15) * (6 + plainTiles), 1e-9);

      const built = new Set([15 * 50 + 25]);
      const plain = bestSite(homeSurvey(ops, built))!;
      assert.equal(plain.cost, 300 * plainTiles);
      assert.closeTo(plain.gainEt, ((0.25 * c) / 15) * plainTiles, 1e-9);
    } finally {
      restore();
    }
  });
});
