/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { Survey, offeredSites } from "../../src/ops/sites";
import { computeLabSite } from "../../src/ops/labSite";
import { computeRoomPlacement } from "../../src/ops/placement";
import { Bid, Market } from "../../src/ops/worth";
import * as fs from "fs";
import * as path from "path";
const C = require("@screeps/common/lib/constants");

const constants: Record<string, any> = {
  OK: 0,
  ERR_NO_PATH: -2,
  ERR_INVALID_ARGS: -10,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  STRUCTURE_SPAWN: "spawn",
  STRUCTURE_EXTENSION: "extension",
  STRUCTURE_ROAD: "road",
  STRUCTURE_CONTAINER: "container",
  STRUCTURE_STORAGE: "storage",
  STRUCTURE_TOWER: "tower",
  STRUCTURE_LINK: "link",
  STRUCTURE_EXTRACTOR: "extractor",
  STRUCTURE_TERMINAL: "terminal",
  STRUCTURE_LAB: "lab",
  RESOURCE_ENERGY: "energy",
  EXTENSION_ENERGY_CAPACITY: { 0: 50, 1: 50, 2: 50, 3: 50, 4: 50, 5: 50, 6: 50, 7: 100, 8: 200 },
  CONTROLLER_STRUCTURES: {
    spawn: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 2, 8: 3 },
    extension: { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 },
    road: { 1: 2500, 2: 2500, 3: 2500, 4: 2500, 5: 2500, 6: 2500, 7: 2500, 8: 2500 },
    container: { 1: 5, 2: 5, 3: 5, 4: 5, 5: 5, 6: 5, 7: 5, 8: 5 },
    storage: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1, 6: 1, 7: 1, 8: 1 },
    tower: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2, 7: 3, 8: 6 },
    link: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 2, 6: 3, 7: 4, 8: 6 },
    extractor: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1, 7: 1, 8: 1 },
    terminal: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1, 7: 1, 8: 1 },
    lab: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 3, 7: 6, 8: 10 }
  },
  CREEP_LIFE_TIME: 1500,
  INVADERS_ENERGY_GOAL: 100000,
  SOURCE_ENERGY_CAPACITY: 3000,
  ENERGY_REGEN_TIME: 300,
  BODYPART_COST: { move: 50, work: 100, carry: 50, attack: 80, ranged_attack: 150, heal: 250, tough: 10, claim: 600 },
  CONSTRUCTION_COST: C.CONSTRUCTION_COST,
  REACTIONS: C.REACTIONS,
  REACTION_TIME: C.REACTION_TIME,
  LOOK_STRUCTURES: "structure",
  MOVE: "move",
  WORK: "work",
  CARRY: "carry"
};

const makeMarket = (usual: Record<string, number | null>, bids: Record<string, Bid[]> = {}): Market => ({
  usual: r => usual[r] ?? null,
  bids: r => bids[r] ?? []
});

const PROFITABLE_MARKET = makeMarket({ energy: 1, O: 1, H: 1, OH: 20 });

function installGlobals(roomName: string, terrainAt: (x: number, y: number) => number = () => 0, withPartner = false) {
  const g = global as any;
  const saved: Record<string, any> = {};
  for (const [k, v] of Object.entries(constants)) {
    saved[k] = g[k];
    g[k] = v;
  }
  saved.Game = g.Game;
  saved.RoomPosition = g.RoomPosition;
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  const rooms: Record<string, any> = {
    [roomName]: { name: roomName, controller: { my: true, level: 8 }, lookForAt: () => [] }
  };
  if (withPartner) {
    rooms.W90N90 = {
      name: "W90N90",
      controller: { my: true, level: 6 },
      storage: { store: { energy: 0 } },
      lookForAt: () => []
    };
  }
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms,
    map: {
      getRoomTerrain: () => ({ get: terrainAt }),
      getRoomLinearDistance: (a: string, b: string) => (a === b ? 0 : 4)
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) g[k] = v;
  };
}

let roomSeq = 0;
const nextRoom = (): string => `W${60 + roomSeq++}N60`;

function makeSurvey(
  roomName: string,
  opts: {
    rcl?: number;
    market?: Market;
    terminalSpot?: { x: number; y: number } | null;
    terminalPos?: { x: number; y: number };
    occupied?: number[];
    obstacle?: number[];
    placementOverride?: any;
    spawn?: { x: number; y: number };
    ctrl?: { x: number; y: number };
    sources?: { x: number; y: number }[];
    storage?: { x: number; y: number } | null;
  } = {}
): Survey {
  const {
    rcl = 8,
    terminalSpot = { x: 23, y: 23 },
    terminalPos,
    occupied = [],
    obstacle = [],
    spawn = { x: 25, y: 25 },
    ctrl = { x: 25, y: 10 },
    sources = [{ x: 14, y: 21 }],
    storage = { x: 25, y: 23 }
  } = opts;
  const market = "market" in opts ? opts.market : PROFITABLE_MARKET;
  const cap = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : 2300;
  const hasTerminal = Boolean(terminalPos);
  const storageObj = storage
    ? {
        structureType: "storage",
        pos: { x: storage.x, y: storage.y, roomName },
        store: { energy: 100000, O: 10000, H: 10000, getFreeCapacity: () => 500000 }
      }
    : undefined;
  const terminalObj = terminalPos
    ? {
        id: `term-${roomName}`,
        structureType: "terminal",
        pos: { x: terminalPos.x, y: terminalPos.y, roomName },
        store: { energy: 10000, getFreeCapacity: () => 200000 }
      }
    : undefined;
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: spawn.x,
    y: spawn.y,
    bufferedEnergy: 100000,
    edges: {},
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: spawn.x, y: spawn.y, roomName } }],
    stores: storageObj ? [storageObj] : [],
    link: { id: "lnkSpawn", pos: { x: spawn.x, y: spawn.y - 2, roomName } }
  };
  const ctrlNode: any = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: ctrl.x,
    y: ctrl.y,
    edges: {},
    stores: [],
    link: null
  };
  const sourceNodes = sources.map((s, i) => ({
    id: `src:${roomName}:${i}`,
    kind: "source",
    room: roomName,
    x: s.x,
    y: s.y,
    edges: {},
    stores: [],
    link: null,
    sourceCapEt: 10
  }));
  const terminalNode: any = terminalObj
    ? {
        id: `terminal:${terminalObj.id}`,
        kind: "terminal",
        room: roomName,
        x: terminalPos!.x,
        y: terminalPos!.y,
        edges: {},
        bufferedEnergy: 10000,
        stores: [terminalObj],
        terminal: terminalObj
      }
    : null;
  const nodes: Record<string, any> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode
  };
  for (const s of sourceNodes) nodes[s.id] = s;
  if (terminalNode) nodes[terminalNode.id] = terminalNode;
  const graph: any = {
    tick: 1000,
    roomName,
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: Object.fromEntries(sourceNodes.map(s => [s.id, roomName])),
    rooms: {
      [roomName]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: cap,
        energyCapacityAvailable: cap,
        creeps: []
      }
    },
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: null,
    terminalNode,
    labNode: null,
    controllerNodes: [ctrlNode],
    sourceNodes,
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      spawn: 1,
      extension: constants.CONTROLLER_STRUCTURES.extension[rcl],
      tower: 2,
      storage: storage ? 1 : 0,
      terminal: hasTerminal ? 1 : 0,
      lab: 0,
      link: 1,
      container: 0
    },
    hasStorage: Boolean(storage),
    terminalPosition: terminalPos,
    labPositions: [],
    containerPositions: new Set(),
    occupiedPositions: new Set(occupied),
    obstaclePositions: new Set(obstacle),
    roadPositions: new Set(),
    damagedRoads: [],
    market
  };
  const placement: any = opts.placementOverride ?? {
    extensions: [],
    sacs: [],
    sourceContainers: {},
    controllerContainer: null,
    controllerLink: null,
    sourceLinks: {},
    spawnLink: null,
    storage: storage ? { structureType: "storage", x: storage.x, y: storage.y, score: 1, forNodeId: spawnNode.id } : null,
    tellerPost: { x: spawn.x - 1, y: spawn.y - 1 },
    terminal: terminalSpot
      ? { structureType: "terminal", x: terminalSpot.x, y: terminalSpot.y, score: 1, forNodeId: spawnNode.id }
      : null,
    spawns: [],
    towers: [
      { structureType: "tower", x: spawn.x + 2, y: spawn.y + 2, score: 1, forNodeId: spawnNode.id },
      { structureType: "tower", x: spawn.x + 3, y: spawn.y + 2, score: 1, forNodeId: spawnNode.id }
    ],
    computeCpu: 0
  };
  return { graph, placement, ops: [], budget: cap } as Survey;
}

describe("terminalSite and labSite alignment (TERM-LAB-ALIGN)", () => {
  it("picks computeLabSite.terminal when market is open so labSite offers labs and all 10 fit", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const pre = makeSurvey(roomName, { rcl: 8, terminalSpot: { x: 23, y: 23 } });
      const planned = computeLabSite(pre.graph, pre.placement)!;
      assert.isOk(planned);
      assert.equal(planned.labs.length, 10);
      assert.notDeepEqual(planned.terminal, { x: 23, y: 23 });

      const term = offeredSites(pre).find(o => o.structureType === "terminal");
      assert.isOk(term, "expected terminal offer");
      assert.deepEqual([term!.x, term!.y], [planned.terminal.x, planned.terminal.y]);

      const built = makeSurvey(roomName, {
        rcl: 8,
        terminalSpot: { x: 23, y: 23 },
        terminalPos: { x: term!.x, y: term!.y }
      });
      const after = computeLabSite(built.graph, built.placement)!;
      assert.isOk(after);
      assert.equal(after.labs.length, 10);
      assert.deepEqual(after.terminal, { x: term!.x, y: term!.y });
      const lab = offeredSites(built).find(o => o.structureType === "lab");
      assert.isOk(lab, "expected labSite to offer a lab once terminal is built at planned site");
      assert.deepEqual([lab!.x, lab!.y], [after.labs[0].x, after.labs[0].y]);
    } finally {
      restore();
    }
  });

  it("aligns terminal with lab cluster on real captured room W2S28 even when placement.terminal disagrees", () => {
    const fixturePath = path.resolve(__dirname, "../fixtures/real-rooms/shard0-W2S28.json");
    const room = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
    const at = (x: number, y: number) =>
      x < 0 || y < 0 || x > 49 || y > 49 ? 1 : room.terrain[y][x] === "#" ? 1 : room.terrain[y][x] === "~" ? 2 : 0;
    const roomName = nextRoom();
    const restore = installGlobals(roomName, at);
    try {
      const sources = room.objects.filter((o: any) => o.type === "source");
      const ctrl = room.objects.find((o: any) => o.type === "controller");
      const spawn = { x: 25, y: 24 };
      const preGraph: any = makeSurvey(roomName, { rcl: 8, spawn, ctrl, sources }).graph;
      const placement = computeRoomPlacement(preGraph);
      assert.isOk(placement.storage);
      assert.isOk(placement.terminal);

      const pre = makeSurvey(roomName, {
        rcl: 8,
        spawn,
        ctrl,
        sources,
        storage: { x: placement.storage!.x, y: placement.storage!.y },
        placementOverride: placement,
        occupied: sources.map((s: any) => s.x * 50 + s.y)
      });
      const planned = computeLabSite(pre.graph, pre.placement)!;
      assert.isOk(planned);
      assert.equal(planned.labs.length, 10);
      assert.notDeepEqual(planned.terminal, { x: placement.terminal!.x, y: placement.terminal!.y });

      const term = offeredSites(pre).find(o => o.structureType === "terminal");
      assert.isOk(term);
      assert.deepEqual([term!.x, term!.y], [planned.terminal.x, planned.terminal.y]);

      const built = makeSurvey(roomName, {
        rcl: 8,
        spawn,
        ctrl,
        sources,
        storage: { x: placement.storage!.x, y: placement.storage!.y },
        terminalPos: { x: term!.x, y: term!.y },
        placementOverride: placement,
        occupied: [...sources.map((s: any) => s.x * 50 + s.y), term!.x * 50 + term!.y]
      });
      const after = computeLabSite(built.graph, built.placement)!;
      assert.isOk(after);
      assert.equal(after.labs.length, 10);
      assert.isTrue(offeredSites(built).some(o => o.structureType === "lab"));
    } finally {
      restore();
    }
  });

  it("offers computeLabSite.terminal when market is open even if placement.terminal is null", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const s = makeSurvey(roomName, { rcl: 6, terminalSpot: null });
      const planned = computeLabSite(s.graph, s.placement)!;
      assert.isOk(planned);
      const term = offeredSites(s).find(o => o.structureType === "terminal");
      assert.isOk(term, "expected terminal offer from computeLabSite even when placement.terminal is null");
      assert.deepEqual([term!.x, term!.y], [planned.terminal.x, planned.terminal.y]);
    } finally {
      restore();
    }
  });

  it("falls back to placement.terminal when computeLabSite returns null or its terminal tile is occupied", () => {
    const wallRoom = nextRoom();
    let restore = installGlobals(wallRoom, () => 1);
    try {
      const s = makeSurvey(wallRoom, { rcl: 6, terminalSpot: { x: 23, y: 23 } });
      assert.isNull(computeLabSite(s.graph, s.placement));
      const term = offeredSites(s).find(o => o.structureType === "terminal");
      assert.isOk(term, "expected fallback to placement.terminal when computeLabSite is null");
      assert.deepEqual([term!.x, term!.y], [23, 23]);
    } finally {
      restore();
    }

    const occRoom = nextRoom();
    restore = installGlobals(occRoom);
    try {
      const probe = makeSurvey(occRoom, { rcl: 6, terminalSpot: { x: 23, y: 23 } });
      const planned = computeLabSite(probe.graph, probe.placement)!;
      assert.isOk(planned);
      const occ = makeSurvey(occRoom, {
        rcl: 6,
        terminalSpot: { x: 23, y: 23 },
        occupied: [planned.terminal.x * 50 + planned.terminal.y]
      });
      const term = offeredSites(occ).find(o => o.structureType === "terminal");
      assert.isOk(term, "expected fallback to placement.terminal when labSite.terminal is occupied");
      assert.deepEqual([term!.x, term!.y], [23, 23]);
    } finally {
      restore();
    }
  });

  it("keeps placement.terminal when market is closed and only room-to-room shipping matters", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName, () => 0, true);
    try {
      const s = makeSurvey(roomName, { rcl: 6, market: undefined, terminalSpot: { x: 23, y: 23 } });
      const term = offeredSites(s).find(o => o.structureType === "terminal");
      assert.isOk(term, "expected core terminal offer for room-to-room shipping without market");
      assert.deepEqual([term!.x, term!.y], [23, 23]);
    } finally {
      restore();
    }
  });
});
