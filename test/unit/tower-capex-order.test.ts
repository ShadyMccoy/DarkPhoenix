/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Survey, bestSite, offeredSites, paybackTicks } from "../../src/ops/sites";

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
  RESOURCE_HYDROGEN: "H",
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
      W1N1: {
        name: "W1N1",
        lookForAt: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({ get: () => 0 })
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) g[k] = v;
  };
}

function makeSurvey(opts: {
  rcl: number;
  standingTowers: number;
  extensions?: number;
  raided?: boolean;
  income?: number;
  haulCostEt?: number;
  withContainers?: boolean;
  withStorage?: boolean;
  withExtractor?: boolean;
  spawns?: number;
  sourceLinkBuilt?: boolean;
  ctrlLinkBuilt?: boolean;
  spawnLinkBuilt?: boolean;
}): Survey {
  const {
    rcl,
    standingTowers,
    extensions = constants.CONTROLLER_STRUCTURES.extension[rcl],
    raided = false,
    income = 140,
    haulCostEt = 2.5,
    withContainers = true,
    withStorage = rcl >= 4,
    withExtractor = false,
    spawns = rcl >= 7 ? 2 : 1,
    sourceLinkBuilt = true,
    ctrlLinkBuilt = true,
    spawnLinkBuilt = true
  } = opts;
  const roomName = "W1N1";
  const cap = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : rcl >= 6 ? 2300 : rcl >= 5 ? 1800 : rcl >= 4 ? 1300 : 800;

  const storageObj = withStorage
    ? {
        structureType: "storage",
        pos: { x: 25, y: 23, roomName },
        store: { energy: 50000, getFreeCapacity: () => 950000 }
      }
    : undefined;
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    edges: {},
    spawns: Array.from({ length: spawns }, (_, i) => ({ id: `sp${i}`, name: `Spawn${i + 1}`, pos: { x: 25 + i, y: 25, roomName } })),
    stores: storageObj ? [storageObj] : withContainers ? [{ structureType: "container", pos: { x: 25, y: 23, roomName } }] : [],
    link: spawnLinkBuilt && rcl >= 5 ? { id: "lnkSpawn" } : null
  };
  const ctrlNode: any = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    edges: {},
    stores: withContainers ? [{ structureType: "container", pos: { x: 25, y: 11, roomName } }] : [],
    link: ctrlLinkBuilt && rcl >= 5 ? { id: "lnkCtrl" } : null
  };
  const srcNode: any = {
    id: `src:s1`,
    kind: "source",
    room: roomName,
    x: 15,
    y: 25,
    edges: {},
    stores: withContainers ? [{ structureType: "container", pos: { x: 16, y: 25, roomName } }] : [],
    link: sourceLinkBuilt && rcl >= 5 ? { id: "lnkSrc" } : null,
    sourceCapEt: 10
  };
  const minNode: any = {
    id: `min:m1`,
    kind: "mineral",
    room: roomName,
    x: 37,
    y: 13,
    mineralType: "H",
    mineralAmount: 50000,
    mineralStock: 0,
    extractor: withExtractor ? { id: "ext1" } : null,
    stores: [],
    edges: {}
  };

  spawnNode.edges[srcNode.id] = { to: srcNode.id, dist: 10, steps: 10, roaded: false, swampTiles: 0 };
  srcNode.edges[spawnNode.id] = { to: spawnNode.id, dist: 10, steps: 10, roaded: false, swampTiles: 0 };
  spawnNode.edges[ctrlNode.id] = { to: ctrlNode.id, dist: 15, steps: 15, roaded: false, swampTiles: 0 };
  ctrlNode.edges[spawnNode.id] = { to: spawnNode.id, dist: 15, steps: 15, roaded: false, swampTiles: 0 };

  const towerSpots = [
    { structureType: "tower", x: 27, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 28, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 29, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 30, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 31, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 32, y: 27, score: 1, forNodeId: spawnNode.id }
  ];
  const occupied = new Set<number>(
    towerSpots.slice(0, standingTowers).map(t => t.x * 50 + t.y)
  );
  const containers = new Set<number>(withContainers ? [25 * 50 + 23, 25 * 50 + 11, 16 * 50 + 25] : []);

  const ops: any[] = [
    {
      id: `mine:${srcNode.id}`,
      kind: "mine",
      inputs: { sourceNodeId: srcNode.id },
      score: { ok: true, energyEt: 0, spawnPartsEt: 0, gives: [{ good: "energy", at: srcNode.id, rate: income }] }
    },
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
  ];

  const graph: any = {
    tick: 1000,
    roomName,
    raids: raided ? { [roomName]: { hostiles: 1, dps: 30, hp: 1000 } } : {},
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
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [srcNode.id]: srcNode,
      [minNode.id]: minNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: rcl >= 6 ? minNode : null,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode],
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      spawn: spawns,
      extension: extensions,
      tower: standingTowers,
      storage: withStorage ? 1 : 0,
      extractor: withExtractor ? 1 : 0,
      container: withContainers ? 3 : 0
    },
    hasStorage: withStorage,
    containerPositions: containers,
    occupiedPositions: occupied,
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };

  const placement: any = {
    extensions: [{ structureType: "extension", x: 24, y: 24, score: 1, forNodeId: spawnNode.id }],
    sacs: [],
    sourceContainers: {},
    controllerContainer: null,
    controllerLink: { structureType: "link", x: 26, y: 10, score: 1, forNodeId: ctrlNode.id },
    sourceLinks: { [srcNode.id]: { structureType: "link", x: 16, y: 24, score: 1, forNodeId: srcNode.id } },
    spawnLink: { structureType: "link", x: 26, y: 24, score: 1, forNodeId: spawnNode.id },
    storage: { structureType: "storage", x: 25, y: 23, score: 1, forNodeId: spawnNode.id },
    tellerPost: null,
    terminal: null,
    spawns: [],
    towers: towerSpots,
    computeCpu: 0
  };

  return { graph, placement, ops, budget: cap } as Survey;
}

describe("tower capex ordering (TOWER-CAPEX-ORDER)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => {
    restore();
  });

  it("offers no extra towers in unraided RCL6, RCL7, and RCL8 rooms with standing >= 2, while still offering Tower #2 when standing === 1", () => {
    for (const rcl of [6, 7, 8]) {
      const atCap = makeSurvey({ rcl, standingTowers: 2, raided: false, income: 140 });
      assert.isFalse(
        offeredSites(atCap).some(s => s.structureType === "tower"),
        `unraided RCL${rcl} with 2 standing towers must not offer extra towers`
      );
      const belowCap = makeSurvey({ rcl, standingTowers: 1, raided: false, income: 140 });
      const tower = offeredSites(belowCap).find(s => s.structureType === "tower");
      assert.isOk(tower, `unraided RCL${rcl} with 1 standing tower must still offer Tower #2`);
      assert.isAtMost(tower!.gainEt, 4.0, "unraided Tower #2 gainEt must be capped at <= 4.0");
    }
    const rcl8Three = makeSurvey({ rcl: 8, standingTowers: 3, raided: false, income: 140 });
    assert.isFalse(offeredSites(rcl8Three).some(s => s.structureType === "tower"));
  });

  it("defers Tower #1 while unraided room is growing, and caps unraided RCL3 Tower #1 at <= 4.0 beating plain roads", () => {
    const growingExt = makeSurvey({ rcl: 3, standingTowers: 0, extensions: 5, raided: false, income: 20 });
    assert.isFalse(
      offeredSites(growingExt).some(s => s.structureType === "tower"),
      "unraided growing room with incomplete extensions must defer Tower #1"
    );

    const finishedRcl3 = makeSurvey({
      rcl: 3,
      standingTowers: 0,
      extensions: 10,
      raided: false,
      income: 20,
      haulCostEt: 2.5
    });
    const offers = offeredSites(finishedRcl3);
    const tower = offers.find(s => s.structureType === "tower");
    const road = offers.find(s => s.structureType === "road");
    assert.isOk(tower, "finished unraided RCL3 room must still offer Tower #1");
    assert.isAtMost(tower!.gainEt, 4.0, "unraided Tower #1 gainEt must be capped at <= 4.0");
    assert.isOk(road, "expected a plain road offer to compare against");
    assert.isBelow(paybackTicks(tower!), paybackTicks(road!), "Tower #1 must still beat plain roads at RCL3");
    assert.equal(bestSite(finishedRcl3, offers)?.structureType, "tower");

    const finishedHighIncome = makeSurvey({
      rcl: 8,
      standingTowers: 0,
      raided: false,
      income: 140
    });
    const highTower = offeredSites(finishedHighIncome).find(s => s.structureType === "tower");
    assert.isOk(highTower);
    assert.isAtMost(highTower!.gainEt, 4.0);
  });

  it("immediately offers additional towers at full priority when raided", () => {
    const raidedGrowing = makeSurvey({
      rcl: 3,
      standingTowers: 0,
      extensions: 5,
      raided: true,
      income: 20
    });
    const first = offeredSites(raidedGrowing).find(s => s.structureType === "tower");
    assert.isOk(first, "raided growing room must immediately offer Tower #1");
    const expectedFirst = (20 * Math.min(1, (1500 * 20) / 100000)) / 1;
    assert.closeTo(first!.gainEt, expectedFirst, 1e-6);

    const raidedRcl8 = makeSurvey({
      rcl: 8,
      standingTowers: 2,
      raided: true,
      income: 140,
      withExtractor: false
    });
    const offers = offeredSites(raidedRcl8);
    const extra = offers.find(s => s.structureType === "tower");
    assert.isOk(extra, "raided RCL8 room with 2 towers must immediately offer Tower #3");
    assert.closeTo(extra!.gainEt, 140 / 9, 1e-6);
    assert.equal(bestSite(raidedRcl8, offers)?.structureType, "tower");
  });

  it("lets extractor beat tower ordering in unraided RCL8 with standing >= 2", () => {
    const survey = makeSurvey({
      rcl: 8,
      standingTowers: 2,
      raided: false,
      income: 140,
      withExtractor: false
    });
    const offers = offeredSites(survey);
    assert.isTrue(offers.some(s => s.structureType === "extractor"));
    assert.isFalse(offers.some(s => s.structureType === "tower"));
    assert.equal(bestSite(survey, offers)?.structureType, "extractor");
  });
});
