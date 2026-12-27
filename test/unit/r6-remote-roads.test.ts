/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Survey, offeredSites } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function setupGlobals(
  terrains: Record<string, (x: number, y: number) => number>,
  rooms: Record<string, any>
) {
  const g = global as any;
  const saved = {
    Game: g.Game,
    RoomPosition: g.RoomPosition,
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

function makeRemoteHaul(fromId: string, spawnEnergyEt: number, dist: number): [Op, Op] {
  const [hire, op]: [Op, Op] = makeCrewedOp(
    "haul",
    "W1N1",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", fromId, 10),
      toNodeId: "spawn",
      body: { work: 0, carry: 12, move: 12 },
      count: 1,
      walk: 0,
      dist
    },
    { priority: 1, replaceLead: 0 }
  );
  (hire as any).score = { ...hire.score, energyEt: spawnEnergyEt };
  return [hire, op];
}

function remoteSurvey(remoteRoom: string, srcId: string, sx: number, sy: number, ops: Op[]): Survey {
  const spawn = { id: "spawn", kind: "spawn", room: "W1N1", x: 25, y: 25, stores: [], spawns: [{}] };
  const rs = { id: srcId, kind: "source", room: remoteRoom, x: sx, y: sy };
  const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10 };
  return {
    graph: {
      roomName: "W1N1",
      rooms: { W1N1: { rcl: 6, energyCapacityAvailable: 2300 } },
      built: { road: 0, extension: 40, container: 5, storage: 1, spawn: 1, link: 3 },
      openSites: [],
      nodes: { spawn, [srcId]: rs, ctrl },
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
    ops,
    budget: 2300
  } as unknown as Survey;
}

describe("remoteRoads uses walked corridorTiles (V2-R6-REMOTE-ROADS)", () => {
  it("emits no road offer when the straight line crosses walls and phantom swamps but findPath walks plain", () => {
    const walked: Array<{ x: number; y: number }> = [];
    for (let x = 33; x >= 1; x--) walked.push({ x, y: 31 });
    const remoteRoom = {
      findExitTo: () => C.FIND_EXIT_LEFT,
      find: () => [{ x: 0, y: 34 }],
      lookForAt: () => [],
      findPath: () => walked
    };
    const terrain = (x: number, y: number): number => {
      if (y === 34 && x >= 21 && x <= 24) return C.TERRAIN_MASK_WALL;
      if (y === 34 && x >= 12 && x <= 20) return C.TERRAIN_MASK_SWAMP;
      return 0;
    };
    const restore = setupGlobals({ W1N1: () => 0, W0N1: terrain }, { W0N1: remoteRoom });
    try {
      const crewEt = 1.6632;
      const ops = makeRemoteHaul("src:0005", crewEt, 34);
      const offers = offeredSites(remoteSurvey("W0N1", "src:0005", 34, 34, ops));
      const roadOffers = offers.filter(s => s.structureType === C.STRUCTURE_ROAD);
      assert.deepEqual(
        roadOffers,
        [],
        `expected no remote road offer on plain walked detour, got: ${roadOffers
          .map(o => `${o.id}(${o.tiles?.length ?? 0}t,cost=${o.cost})`)
          .join(", ")}`
      );
    } finally {
      restore();
    }
  });

  it("offers only walked real swamps when the straight line hits walls and different phantom swamps", () => {
    const walked: Array<{ x: number; y: number }> = [
      { x: 30, y: 30 },
      { x: 29, y: 29 }
    ];
    for (let y = 28; y >= 1; y--) walked.push({ x: 28, y });
    walked.push({ x: 30, y: 1 });
    const remoteRoom = {
      findExitTo: () => C.FIND_EXIT_TOP,
      find: () => [{ x: 31, y: 0 }],
      lookForAt: () => [],
      findPath: () => walked
    };
    const terrain = (x: number, y: number): number => {
      if (x === 31 && y >= 22 && y <= 25) return C.TERRAIN_MASK_WALL;
      if (x === 31 && (y === 27 || (y >= 13 && y <= 15))) return C.TERRAIN_MASK_SWAMP;
      if ((x === 30 && y === 30) || (x === 29 && y === 29)) return C.TERRAIN_MASK_SWAMP;
      return 0;
    };
    const restore = setupGlobals({ W1N1: () => 0, W43N22: terrain }, { W43N22: remoteRoom });
    try {
      const crewEt = 1.5;
      const ops = makeRemoteHaul("src:0007", crewEt, 31);
      const offers = offeredSites(remoteSurvey("W43N22", "src:0007", 31, 31, ops));
      const roadOffers = offers.filter(s => s.structureType === C.STRUCTURE_ROAD);
      assert.equal(roadOffers.length, 1);
      const offer = roadOffers[0];
      assert.deepEqual(
        offer.tiles?.map(t => [t.x, t.y]),
        [
          [30, 30],
          [29, 29]
        ],
        "expected only the walked swamps, not straight-line phantom swamps"
      );
      const expectedLength = Math.max(walked.length, 31);
      assert.equal(offer.cost, 2 * 1500);
      assert.closeTo(offer.gainEt, (2 * 6 * 0.25 * crewEt) / expectedLength, 1e-9);
    } finally {
      restore();
    }
  });

  it("drops exit border tiles if findPath walks along a room edge", () => {
    const walked: Array<{ x: number; y: number }> = [
      { x: 10, y: 2 },
      { x: 10, y: 1 },
      { x: 10, y: 0 }
    ];
    const remoteRoom = {
      findExitTo: () => C.FIND_EXIT_TOP,
      find: () => [{ x: 10, y: 0 }],
      lookForAt: () => [],
      findPath: () => walked
    };
    const terrain = (x: number, y: number): number => (x === 10 && (y === 0 || y === 1) ? C.TERRAIN_MASK_SWAMP : 0);
    const restore = setupGlobals({ W1N1: () => 0, W0N1: terrain }, { W0N1: remoteRoom });
    try {
      const ops = makeRemoteHaul("src:edge", 2.0, 5);
      const offers = offeredSites(remoteSurvey("W0N1", "src:edge", 10, 3, ops));
      const roadOffers = offers.filter(s => s.structureType === C.STRUCTURE_ROAD);
      assert.equal(roadOffers.length, 1);
      assert.deepEqual(
        roadOffers[0].tiles?.map(t => [t.x, t.y]),
        [[10, 1]],
        "exit border tile (10,0) must not be offered as a road site"
      );
    } finally {
      restore();
    }
  });
});
