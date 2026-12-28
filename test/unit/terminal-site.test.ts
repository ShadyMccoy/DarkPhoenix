/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Survey, bestSite, offeredSites, paybackTicks, propose } from "../../src/ops/sites";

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
  LOOK_STRUCTURES: "structure",
  MOVE: "move",
  WORK: "work",
  CARRY: "carry"
};

function installGlobals() {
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
  g.Game = {
    time: 1000,
    rooms: {
      W1N1: { name: "W1N1", controller: { my: true, level: 6 }, lookForAt: () => [] },
      W5N1: { name: "W5N1", controller: { my: true, level: 6 }, storage: { store: { energy: 0 } }, lookForAt: () => [] }
    },
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      getRoomLinearDistance: (a: string, b: string) => {
        const p = (r: string) => {
          const m = /^([WE])(\d+)([NS])(\d+)$/.exec(r)!;
          return { x: m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]), y: m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4]) };
        };
        const pa = p(a);
        const pb = p(b);
        return Math.max(Math.abs(pa.x - pb.x), Math.abs(pa.y - pb.y));
      }
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) g[k] = v;
  };
}

function makeSurvey(opts: {
  rcl?: number;
  extensions?: number;
  storageEnergy?: number;
  hasStorage?: boolean;
  builtTerminal?: number;
  terminalPosition?: { x: number; y: number };
  terminalSpot?: { x: number; y: number } | null;
  occupied?: number[];
  standingTowers?: number;
  income?: number;
  haulCostEt?: number;
  withContainers?: boolean;
}): Survey {
  const {
    rcl = 6,
    extensions = constants.CONTROLLER_STRUCTURES.extension[rcl],
    storageEnergy = 100000,
    hasStorage = true,
    builtTerminal = 0,
    terminalPosition,
    terminalSpot = { x: 23, y: 23 },
    occupied = [],
    standingTowers = 2,
    income = 20,
    haulCostEt = 0,
    withContainers = true
  } = opts;
  const roomName = "W1N1";
  const cap = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : rcl >= 6 ? 2300 : 1800;
  const storageObj = hasStorage
    ? {
        structureType: "storage",
        pos: { x: 25, y: 23, roomName },
        store: { energy: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
      }
    : undefined;
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    bufferedEnergy: storageEnergy,
    edges: {},
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: 25, y: 25, roomName } }],
    stores: storageObj ? [storageObj] : [],
    link: { id: "lnkSpawn", pos: { x: 25, y: 23, roomName } }
  };
  const ctrlNode: any = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    edges: {},
    stores: withContainers ? [{ structureType: "container", pos: { x: 25, y: 12, roomName } }] : [],
    link: { id: "lnkCtrl", pos: { x: 23, y: 12, roomName } }
  };
  const srcNode: any = {
    id: "src:s1",
    kind: "source",
    room: roomName,
    x: 14,
    y: 21,
    edges: {},
    stores: withContainers ? [{ structureType: "container", pos: { x: 15, y: 21, roomName } }] : [],
    link: null,
    sourceCapEt: 10
  };
  spawnNode.edges[srcNode.id] = { to: srcNode.id, dist: 11, steps: 11, roaded: false, swampTiles: 0 };
  srcNode.edges[spawnNode.id] = { to: spawnNode.id, dist: 11, steps: 11, roaded: false, swampTiles: 0 };
  const ops: any[] = [
    {
      id: `mine:${srcNode.id}`,
      kind: "mine",
      inputs: { sourceNodeId: srcNode.id },
      score: { ok: true, energyEt: 0, spawnPartsEt: 0, gives: [{ good: "energy", at: srcNode.id, rate: income }] }
    }
  ];
  if (haulCostEt > 0) {
    ops.push(
      {
        id: `haul:${srcNode.id}->${spawnNode.id}`,
        kind: "haul",
        inputs: { supply: { at: srcNode.id }, toNodeId: spawnNode.id },
        score: { ok: true, energyEt: 0, outputEt: 10, spawnPartsEt: 0, gives: [{ good: "energy", at: spawnNode.id, rate: 10 }] }
      },
      {
        id: `spawn:haul:${srcNode.id}->${spawnNode.id}`,
        kind: "spawn",
        inputs: {},
        score: { ok: true, energyEt: haulCostEt, spawnPartsEt: 0, gives: [] }
      }
    );
  }
  const graph: any = {
    tick: 1000,
    roomName,
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [srcNode.id]: roomName },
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
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [srcNode.id]: srcNode },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: null,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode],
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      spawn: 1,
      extension: extensions,
      tower: standingTowers,
      storage: hasStorage ? 1 : 0,
      terminal: builtTerminal,
      link: 2,
      container: withContainers ? 2 : 0
    },
    hasStorage,
    terminalPosition,
    containerPositions: new Set(withContainers ? [25 * 50 + 12, 15 * 50 + 21] : []),
    occupiedPositions: new Set(occupied),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  const placement: any = {
    extensions:
      extensions < constants.CONTROLLER_STRUCTURES.extension[rcl]
        ? [{ structureType: "extension", x: 24, y: 24, score: 1, forNodeId: spawnNode.id }]
        : [],
    sacs: [],
    sourceContainers: withContainers
      ? {}
      : { [srcNode.id]: { structureType: "container", x: 15, y: 21, score: 1, forNodeId: srcNode.id } },
    controllerContainer: null,
    controllerLink: null,
    sourceLinks: {},
    spawnLink: null,
    storage: { structureType: "storage", x: 25, y: 23, score: 1, forNodeId: spawnNode.id },
    tellerPost: { x: 24, y: 24 },
    terminal: terminalSpot
      ? { structureType: "terminal", x: terminalSpot.x, y: terminalSpot.y, score: 1, forNodeId: spawnNode.id }
      : null,
    spawns: [],
    towers: [
      { structureType: "tower", x: 27, y: 27, score: 1, forNodeId: spawnNode.id },
      { structureType: "tower", x: 28, y: 27, score: 1, forNodeId: spawnNode.id }
    ],
    computeCpu: 0
  };
  return { graph, placement, ops, budget: cap } as Survey;
}

describe("terminal site strategy (TERMINAL-BUILD)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => {
    restore();
  });

  it("prices a terminal at its real 100,000 construction cost", () => {
    const site = propose("W1N1", {
      structureType: "terminal" as BuildableStructureConstant,
      x: 23,
      y: 23,
      forNodeId: "spawn:W1N1",
      gainEt: 5,
      why: "shipping and market"
    });
    assert.equal(site.cost, 100000);
    assert.equal(paybackTicks(site), 20000);
  });

  it("offers placement.terminal at RCL6 with storage surplus and full extensions, beating slow plain roads", () => {
    const s = makeSurvey({ rcl: 6, storageEnergy: 100000, haulCostEt: 0.3 });
    const offers = offeredSites(s);
    const term = offers.find(o => o.structureType === "terminal");
    assert.isOk(term, "expected terminal offer for rich finished RCL6 room");
    assert.deepEqual([term!.x, term!.y], [23, 23]);
    assert.equal(term!.cost, 100000);
    assert.equal(paybackTicks(term!), 20000);
    const road = offers.find(o => o.structureType === "road");
    assert.isOk(road, "expected slow road offer to compare against");
    assert.isBelow(paybackTicks(term!), paybackTicks(road!));
    assert.equal(bestSite(s, offers)?.structureType, "terminal");
  });

  it("never offers a terminal below RCL6, without storage, when solo, while extensions grow, or when already built/blocked", () => {
    assert.isFalse(offeredSites(makeSurvey({ rcl: 5 })).some(o => o.structureType === "terminal"));
    assert.isFalse(offeredSites(makeSurvey({ hasStorage: false })).some(o => o.structureType === "terminal"));
    assert.isFalse(offeredSites(makeSurvey({ extensions: 39 })).some(o => o.structureType === "terminal"));
    assert.isFalse(offeredSites(makeSurvey({ builtTerminal: 1 })).some(o => o.structureType === "terminal"));
    assert.isFalse(
      offeredSites(makeSurvey({ terminalPosition: { x: 23, y: 23 } })).some(o => o.structureType === "terminal")
    );
    assert.isFalse(offeredSites(makeSurvey({ terminalSpot: null })).some(o => o.structureType === "terminal"));
    assert.isFalse(
      offeredSites(makeSurvey({ occupied: [23 * 50 + 23] })).some(o => o.structureType === "terminal")
    );
    assert.isFalse(
      offeredSites(makeSurvey({ storageEnergy: 0 })).some(o => o.structureType === "terminal"),
      "RCL6 0k <-> RCL6 0k has no energy to ship"
    );
    (global as any).Game.rooms.W5N1.controller.level = 8;
    assert.isTrue(
      offeredSites(makeSurvey({ storageEnergy: 0 })).some(o => o.structureType === "terminal"),
      "RCL6 0k <-> RCL8 0k should offer a terminal"
    );
    (global as any).Game.rooms.W5N1.controller.level = 6;
    delete (global as any).Game.rooms.W5N1;
    assert.isFalse(offeredSites(makeSurvey({ rcl: 6, storageEnergy: 126000 })).some(o => o.structureType === "terminal"));
    assert.isFalse(offeredSites(makeSurvey({ rcl: 8, storageEnergy: 126000 })).some(o => o.structureType === "terminal"));
  });

  it("does not jump ahead of towers or source containers on payback", () => {
    const noTowers = makeSurvey({ standingTowers: 0 });
    assert.equal(bestSite(noTowers)?.structureType, "tower", "tower #1 must beat terminal on payback");
    const oneTower = makeSurvey({ standingTowers: 1 });
    assert.equal(bestSite(oneTower)?.structureType, "tower", "tower #2 must beat terminal on payback");
    const noContainers = makeSurvey({ withContainers: false });
    assert.equal(bestSite(noContainers)?.structureType, "container", "source container must beat terminal on payback");
  });

  it("skips adjacent connected lin=1 neighbors (2x2) but builds for disconnected or lin>=2 partners", () => {
    const g = global as any;
    delete g.Game.rooms.W5N1;
    g.Game.rooms.W0N0 = { name: "W0N0", controller: { my: true, level: 6 }, storage: { store: { energy: 0 } }, lookForAt: () => [] };
    const connected = makeSurvey({ rcl: 6, storageEnergy: 100000 });
    (connected.graph as any).banks = [{ id: "bank:W0N0", room: "W0N0" }];
    assert.isFalse(
      offeredSites(connected).some(o => o.structureType === "terminal"),
      "adjacent connected lin=1 room should not trigger a 100k terminal"
    );
    const disconnected = makeSurvey({ rcl: 6, storageEnergy: 100000 });
    (disconnected.graph as any).banks = [];
    assert.isTrue(
      offeredSites(disconnected).some(o => o.structureType === "terminal"),
      "disconnected lin=1 room should still trigger a terminal"
    );
  });

  it("gates terminals on partner RCL>=6 and energy imbalance or RCL8<->climbing need", () => {
    const g = global as any;
    g.Game.rooms.W5N1.controller.level = 5;
    assert.isFalse(
      offeredSites(makeSurvey({ rcl: 6, storageEnergy: 100000 })).some(o => o.structureType === "terminal"),
      "RCL5 partner cannot build a terminal yet"
    );
    g.Game.rooms.W5N1.controller.level = 6;
    g.Game.rooms.W5N1.storage.store.energy = 100000;
    assert.isFalse(
      offeredSites(makeSurvey({ rcl: 6, storageEnergy: 100000 })).some(o => o.structureType === "terminal"),
      "100k <-> 100k pair without terminals has no imbalance"
    );
    g.Game.rooms.W5N1.storage.store.energy = 0;
    assert.isTrue(
      offeredSites(makeSurvey({ rcl: 6, storageEnergy: 100000 })).some(o => o.structureType === "terminal"),
      "100k <-> 0 pair should offer a terminal"
    );
    assert.isTrue(
      offeredSites(makeSurvey({ rcl: 8, storageEnergy: 0 })).some(o => o.structureType === "terminal"),
      "RCL8 0k <-> RCL6 0k should offer a terminal"
    );
  });

  it("allows an RCL8 room (not RCL6) to build a terminal for an adjacent lin=1 partner that already has one", () => {
    const g = global as any;
    delete g.Game.rooms.W5N1;
    g.Game.rooms.W0N0 = {
      name: "W0N0",
      controller: { my: true, level: 6 },
      storage: { store: { energy: 0 } },
      terminal: { store: { energy: 0 } },
      lookForAt: () => []
    };
    const r6 = makeSurvey({ rcl: 6, storageEnergy: 100000 });
    (r6.graph as any).banks = [{ id: "bank:W0N0", room: "W0N0" }];
    assert.isFalse(
      offeredSites(r6).some(o => o.structureType === "terminal"),
      "RCL6 must still skip terminal for adjacent lin=1 reachable partner"
    );
    const r8 = makeSurvey({ rcl: 8, storageEnergy: 0 });
    (r8.graph as any).banks = [{ id: "bank:W0N0", room: "W0N0" }];
    assert.isTrue(
      offeredSites(r8).some(o => o.structureType === "terminal"),
      "RCL8 should build terminal to beam into adjacent lin=1 terminal partner"
    );
  });

  it("offers a lone room a terminal once energy has a market price, and not before", () => {
    delete (global as any).Game.rooms.W5N1;
    const offered = (opts: Parameters<typeof makeSurvey>[0], energyPrice: number | null) => {
      const survey = makeSurvey(opts);
      survey.graph.market = { usual: () => energyPrice, bids: () => [] };
      return offeredSites(survey).some(o => o.structureType === "terminal");
    };
    for (const rcl of [6, 7, 8]) assert.isTrue(offered({ rcl }, 0.02), `level ${rcl}`);
    assert.isFalse(offered({ rcl: 8 }, null), "a market with no energy price earns nothing");
    assert.isFalse(offered({ rcl: 5 }, 0.02), "level 5 cannot build one");
    assert.isFalse(offered({ extensions: 39 }, 0.02), "extensions come first");
  });
});
