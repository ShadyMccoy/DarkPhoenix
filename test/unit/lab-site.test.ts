/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { Survey, bestSite, offeredSites, paybackTicks, propose } from "../../src/ops/sites";
import { computeLabSite } from "../../src/ops/labSite";
import { Bid, Market } from "../../src/ops/worth";
import { chooseGoal } from "../../src/ops/chemistry";
import { labTenderBody } from "../../src/sizing";
import { scoreReact, scoreSpawn } from "../../src/ops/ops";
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

const tileKey = (p: { x: number; y: number }): number => p.x * 50 + p.y;

const makeMarket = (usual: Record<string, number | null>, bids: Record<string, Bid[]> = {}): Market => ({
  usual: r => usual[r] ?? null,
  bids: r => bids[r] ?? []
});

function installGlobals(roomName: string, structuresAt?: (x: number, y: number) => any[]) {
  const g = global as any;
  const saved: Record<string, any> = {};
  for (const [k, v] of Object.entries(constants)) {
    saved[k] = g[k];
    g[k] = v;
  }
  saved.Game = g.Game;
  saved.RoomPosition = g.RoomPosition;
  saved.BOOSTS = g.BOOSTS;
  saved.LAB_BOOST_ENERGY = g.LAB_BOOST_ENERGY;
  saved.LAB_BOOST_MINERAL = g.LAB_BOOST_MINERAL;
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  g.Game = {
    time: 1000,
    rooms: {
      [roomName]: {
        name: roomName,
        controller: { my: true, level: 6 },
        lookForAt: (_type: string, x: number, y: number) => (structuresAt ? structuresAt(x, y) : [])
      }
    },
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      getRoomLinearDistance: () => 0
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  };
}

let roomSeq = 0;
const nextRoom = (): string => `W${10 + roomSeq++}N10`;

const PROFITABLE_MARKET = makeMarket({ energy: 1, O: 1, H: 1, OH: 20 });
const MODEST_MARKET = makeMarket({ energy: 1, O: 1, H: 1, OH: 3 });
const UNPROFITABLE_MARKET = makeMarket({ energy: 1, O: 1, H: 1, OH: 1.5 });
const PLENTY_OH = { O: 10000, H: 10000 };

function makeSurvey(opts: {
  roomName: string;
  rcl?: number;
  extensions?: number;
  hasStorage?: boolean;
  hasTerminal?: boolean;
  terminalPos?: { x: number; y: number };
  terminalStore?: Record<string, number>;
  storageStore?: Record<string, number>;
  builtLabs?: number;
  labPositions?: { x: number; y: number }[];
  occupied?: number[];
  roads?: number[];
  standingTowers?: number;
  withContainers?: boolean;
  haulCostEt?: number;
  upgradeEt?: number;
  market?: Market;
}): Survey {
  const {
    roomName,
    rcl = 6,
    extensions = constants.CONTROLLER_STRUCTURES.extension[rcl],
    hasStorage = true,
    hasTerminal = true,
    terminalPos = { x: 28, y: 25 },
    terminalStore = {},
    storageStore = PLENTY_OH,
    builtLabs = 0,
    labPositions = [],
    occupied = [],
    roads = [],
    standingTowers = 2,
    withContainers = true,
    haulCostEt = 0,
    upgradeEt = 0
  } = opts;
  const market = "market" in opts ? opts.market : PROFITABLE_MARKET;
  const cap = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : rcl >= 6 ? 2300 : 1800;
  const storageObj = hasStorage
    ? {
        structureType: "storage",
        pos: { x: 25, y: 23, roomName },
        store: { energy: 100000, ...storageStore, getFreeCapacity: () => 500000 }
      }
    : undefined;
  const terminalObj = hasTerminal
    ? {
        id: `term-${roomName}`,
        structureType: "terminal",
        pos: { x: terminalPos.x, y: terminalPos.y, roomName },
        store: { energy: 10000, ...terminalStore, getFreeCapacity: () => 200000 }
      }
    : undefined;
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    bufferedEnergy: 100000,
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
    id: `src:${roomName}`,
    kind: "source",
    room: roomName,
    x: 14,
    y: 21,
    edges: {},
    stores: withContainers ? [{ structureType: "container", pos: { x: 15, y: 21, roomName } }] : [],
    link: null,
    sourceCapEt: 10
  };
  const terminalNode: any = terminalObj
    ? {
        id: `terminal:${terminalObj.id}`,
        kind: "terminal",
        room: roomName,
        x: terminalPos.x,
        y: terminalPos.y,
        edges: {},
        bufferedEnergy: 10000,
        stores: [terminalObj],
        terminal: terminalObj
      }
    : null;
  spawnNode.edges[srcNode.id] = { to: srcNode.id, dist: 11, steps: 11, roaded: false, swampTiles: 0 };
  srcNode.edges[spawnNode.id] = { to: spawnNode.id, dist: 11, steps: 11, roaded: false, swampTiles: 0 };
  if (terminalNode) {
    const d = Math.max(Math.abs(terminalPos.x - spawnNode.x), Math.abs(terminalPos.y - spawnNode.y));
    spawnNode.edges[terminalNode.id] = { to: terminalNode.id, dist: d, steps: d };
  }
  const ops: any[] = [
    {
      id: `mine:${srcNode.id}`,
      kind: "mine",
      inputs: { sourceNodeId: srcNode.id },
      score: { ok: true, energyEt: 0, spawnPartsEt: 0, gives: [{ good: "energy", at: srcNode.id, rate: 20 }] }
    }
  ];
  if (haulCostEt > 0) {
    ops.push(
      {
        id: `haul:${srcNode.id}->${spawnNode.id}`,
        kind: "haul",
        inputs: { supply: { at: srcNode.id }, toNodeId: spawnNode.id },
        score: {
          ok: true,
          energyEt: 0,
          outputEt: 10,
          spawnPartsEt: 0,
          gives: [{ good: "energy", at: spawnNode.id, rate: 10 }]
        }
      },
      {
        id: `spawn:haul:${srcNode.id}->${spawnNode.id}`,
        kind: "spawn",
        inputs: {},
        score: { ok: true, energyEt: haulCostEt, spawnPartsEt: 0, gives: [] }
      }
    );
  }
  if (upgradeEt > 0) {
    ops.push({
      id: `upgrade:${ctrlNode.id}`,
      kind: "upgrade",
      inputs: { toNodeId: ctrlNode.id },
      score: { ok: true, energyEt: 0, spawnPartsEt: 0, gives: [{ good: "control", at: ctrlNode.id, rate: upgradeEt }] }
    });
  }
  const nodes: Record<string, any> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [srcNode.id]: srcNode
  };
  if (terminalNode) nodes[terminalNode.id] = terminalNode;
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
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: null,
    terminalNode,
    labNode: null,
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
      terminal: hasTerminal ? 1 : 0,
      lab: builtLabs,
      link: 2,
      container: withContainers ? 2 : 0
    },
    hasStorage,
    terminalPosition: hasTerminal ? terminalPos : undefined,
    labPositions,
    containerPositions: new Set(withContainers ? [25 * 50 + 12, 15 * 50 + 21] : []),
    occupiedPositions: new Set(occupied),
    obstaclePositions: new Set(),
    roadPositions: new Set(roads),
    damagedRoads: [],
    market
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
    terminal: { structureType: "terminal", x: terminalPos.x, y: terminalPos.y, score: 1, forNodeId: spawnNode.id },
    spawns: [],
    towers: [
      { structureType: "tower", x: 27, y: 27, score: 1, forNodeId: spawnNode.id },
      { structureType: "tower", x: 28, y: 27, score: 1, forNodeId: spawnNode.id }
    ],
    computeCpu: 0
  };
  return { graph, placement, ops, budget: cap } as Survey;
}

describe("lab site strategy (MIN-BUILD)", () => {
  it("prices a lab at its real 50,000 construction cost", () => {
    const site = propose("W1N1", {
      structureType: "lab" as BuildableStructureConstant,
      x: 30,
      y: 25,
      forNodeId: "terminal:t1",
      gainEt: 2,
      why: "react profitable compounds"
    });
    assert.equal(site.cost, C.CONSTRUCTION_COST.lab);
    assert.equal(site.cost, 50000);
    assert.equal(paybackTicks(site), 25000);
  });

  it("offers no lab below RCL6, without terminal/storage, while extensions grow, or when market is empty", () => {
    const cases: [string, Partial<Parameters<typeof makeSurvey>[0]>][] = [
      ["below RCL6", { rcl: 5 }],
      ["without terminal", { hasTerminal: false }],
      ["without storage", { hasStorage: false }],
      ["while extensions grow", { extensions: 39 }],
      ["empty market (undefined)", { market: undefined }],
      ["market without energy price", { market: makeMarket({ energy: null, O: 1, H: 1, OH: 20 }) }],
      ["unprofitable reaction", { market: UNPROFITABLE_MARKET }],
      ["no product price", { market: makeMarket({ energy: 1, O: 1, H: 1 }) }],
      ["no ingredients in stock", { storageStore: {}, terminalStore: {} }],
      ["buyer bids up raw ingredient", { market: makeMarket({ energy: 1, O: 1, H: 1, OH: 20 }, { O: [{ id: "b1", price: 30, amount: 50000, range: 1 }] }) }],
      ["at RCL6 cap (3 labs)", { rcl: 6, builtLabs: 3 }],
      ["at RCL7 cap (6 labs)", { rcl: 7, builtLabs: 6 }],
      ["at RCL8 cap (10 labs)", { rcl: 8, builtLabs: 10 }]
    ];
    for (const [label, opts] of cases) {
      const roomName = nextRoom();
      const restore = installGlobals(roomName);
      try {
        const s = makeSurvey({ roomName, ...opts });
        assert.isFalse(
          offeredSites(s).some(o => o.structureType === "lab"),
          label
        );
      } finally {
        restore();
      }
    }
  });

  it("offers the first 3 labs in computeLabSite.labs order with honest 3-lab cluster payback, then marginal gain at RCL7", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const base = makeSurvey({ roomName, rcl: 6, builtLabs: 0 });
      const site = computeLabSite(base.graph, base.placement)!;
      assert.isOk(site);
      assert.isAtLeast(site.labs.length, 6);

      const tender3 = labTenderBody(base.budget, 3)!;
      const walk = Math.max(Math.abs(28 - 25), Math.abs(25 - 25));
      const hire3 = scoreSpawn(tender3, walk);
      const upkeep3 = scoreReact(tender3, hire3.arrivalTtl!, 1).consumes.energyEt;
      const net3 = chooseGoal(3, PLENTY_OH, PLENTY_OH, upkeep3, 300, PROFITABLE_MARKET)!.gainEt - upkeep3;

      const lab0 = offeredSites(base).find(o => o.structureType === "lab")!;
      assert.isOk(lab0);
      assert.deepEqual([lab0.x, lab0.y], [site.labs[0].x, site.labs[0].y]);
      assert.equal(lab0.cost, 50000);
      assert.closeTo(lab0.gainEt, net3 / 3, 1e-6);
      assert.closeTo(paybackTicks(lab0), 150000 / net3, 1e-3);

      const s1 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 1,
        labPositions: [site.labs[0]],
        occupied: [tileKey(site.labs[0])]
      });
      const lab1 = offeredSites(s1).find(o => o.structureType === "lab")!;
      assert.deepEqual([lab1.x, lab1.y], [site.labs[1].x, site.labs[1].y]);
      assert.closeTo(lab1.gainEt, net3 / 2, 1e-6);

      const s2 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 2,
        labPositions: site.labs.slice(0, 2),
        occupied: [tileKey(site.labs[0]), tileKey(site.labs[1])]
      });
      const lab2 = offeredSites(s2).find(o => o.structureType === "lab")!;
      assert.deepEqual([lab2.x, lab2.y], [site.labs[2].x, site.labs[2].y]);
      assert.closeTo(lab2.gainEt, net3, 1e-6);

      const s3r6 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 3,
        labPositions: site.labs.slice(0, 3),
        occupied: site.labs.slice(0, 3).map(tileKey)
      });
      assert.isFalse(offeredSites(s3r6).some(o => o.structureType === "lab"));

      const s3r7 = makeSurvey({
        roomName,
        rcl: 7,
        builtLabs: 3,
        labPositions: site.labs.slice(0, 3),
        occupied: site.labs.slice(0, 3).map(tileKey)
      });
      const lab3 = offeredSites(s3r7).find(o => o.structureType === "lab")!;
      assert.isOk(lab3);
      assert.deepEqual([lab3.x, lab3.y], [site.labs[3].x, site.labs[3].y]);
      assert.equal(lab3.cost, 50000);
      assert.isAbove(lab3.gainEt, 0);
      assert.isBelow(lab3.gainEt, net3);
    } finally {
      restore();
    }
  });

  it("refuses to place orphaned labs when computeLabSite terminal does not match the standing terminal", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const first = makeSurvey({ roomName, rcl: 6, hasTerminal: false });
      const planned = computeLabSite(first.graph, first.placement)!;
      assert.isOk(planned);
      const wrongPos = { x: planned.terminal.x + 5, y: planned.terminal.y + 5 };
      const mismatch = makeSurvey({ roomName, rcl: 6, terminalPos: wrongPos });
      mismatch.graph.terminalPosition = undefined;
      assert.isFalse(offeredSites(mismatch).some(o => o.structureType === "lab"));
    } finally {
      restore();
    }
  });

  it("ranks labs honestly on payback against towers, containers, and roads", () => {
    const rTower = nextRoom();
    let restore = installGlobals(rTower);
    try {
      const s = makeSurvey({ roomName: rTower, standingTowers: 0 });
      assert.equal(bestSite(s)?.structureType, "tower");
    } finally {
      restore();
    }

    const rContainer = nextRoom();
    restore = installGlobals(rContainer);
    try {
      const s = makeSurvey({ roomName: rContainer, withContainers: false });
      assert.equal(bestSite(s)?.structureType, "container");
    } finally {
      restore();
    }

    const rFast = nextRoom();
    restore = installGlobals(rFast);
    try {
      const s = makeSurvey({ roomName: rFast, market: PROFITABLE_MARKET, haulCostEt: 0.3 });
      const offers = offeredSites(s);
      const lab = offers.find(o => o.structureType === "lab")!;
      const road = offers.find(o => o.structureType === "road")!;
      assert.isOk(lab);
      assert.isOk(road);
      assert.isBelow(paybackTicks(lab), paybackTicks(road));
      assert.equal(bestSite(s, offers)?.structureType, "lab");
    } finally {
      restore();
    }

    const rSlow = nextRoom();
    restore = installGlobals(rSlow);
    try {
      const s = makeSurvey({ roomName: rSlow, market: MODEST_MARKET, haulCostEt: 2 });
      const offers = offeredSites(s);
      const lab = offers.find(o => o.structureType === "lab")!;
      const road = offers.find(o => o.structureType === "road")!;
      assert.isOk(lab);
      assert.isOk(road);
      assert.isAbove(paybackTicks(lab), paybackTicks(road));
      assert.equal(bestSite(s, offers)?.structureType, "road");
    } finally {
      restore();
    }
  });

  it("reads ingredients held in the terminal as well as storage", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const s = makeSurvey({ roomName, storageStore: {}, terminalStore: PLENTY_OH });
      assert.isTrue(offeredSites(s).some(o => o.structureType === "lab"));
    } finally {
      restore();
    }
  });

  it("does not offer a 4th+ lab on dust or sub-batch stock when standing >= 3", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const base = makeSurvey({ roomName, rcl: 7, builtLabs: 0 });
      const site = computeLabSite(base.graph, base.placement)!;
      const standing = site.labs.slice(0, 3);
      const occupied = standing.map(tileKey);

      const dust = makeSurvey({
        roomName,
        rcl: 7,
        builtLabs: 3,
        labPositions: standing,
        occupied,
        storageStore: { O: 5, H: 5 }
      });
      assert.isFalse(offeredSites(dust).some(o => o.structureType === "lab"), "5 O + 5 H dust");

      const small = makeSurvey({
        roomName,
        rcl: 7,
        builtLabs: 3,
        labPositions: standing,
        occupied,
        storageStore: { O: 100, H: 100 }
      });
      assert.isFalse(offeredSites(small).some(o => o.structureType === "lab"), "100 O + 100 H sub-batch");

      const full = makeSurvey({
        roomName,
        rcl: 7,
        builtLabs: 3,
        labPositions: standing,
        occupied,
        storageStore: { O: 1000, H: 1000 }
      });
      const fullLab = offeredSites(full).find(o => o.structureType === "lab")!;
      assert.isOk(fullLab, "full BATCH stock offers lab 4");

      const mixed = makeSurvey({
        roomName,
        rcl: 7,
        builtLabs: 3,
        labPositions: standing,
        occupied,
        storageStore: { O: 1000, H: 1000, Z: 100, K: 100 },
        market: makeMarket({ energy: 1, O: 1, H: 1, Z: 1, K: 1, OH: 20, ZK: 50 })
      });
      const mixedLab = offeredSites(mixed).find(o => o.structureType === "lab")!;
      assert.isOk(mixedLab, "full OH batch still offers lab 4 despite dust ZK");
      assert.closeTo(mixedLab.gainEt, fullLab.gainEt, 1e-6);
    } finally {
      restore();
    }
  });

  it("refuses to skip an occupied non-lab feeder slot [0] or [1], while offering lab [2] when feeders are standing labs", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const base = makeSurvey({ roomName, rcl: 6, builtLabs: 0 });
      const site = computeLabSite(base.graph, base.placement)!;

      const blocked0 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 0,
        labPositions: [],
        occupied: [tileKey(site.labs[0])]
      });
      assert.isFalse(offeredSites(blocked0).some(o => o.structureType === "lab"), "feeder [0] blocked");

      const blocked1 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 0,
        labPositions: [],
        occupied: [tileKey(site.labs[1])]
      });
      assert.isFalse(offeredSites(blocked1).some(o => o.structureType === "lab"), "feeder [1] blocked");

      const stood0Blocked1 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 1,
        labPositions: [site.labs[0]],
        occupied: [tileKey(site.labs[0]), tileKey(site.labs[1])]
      });
      assert.isFalse(offeredSites(stood0Blocked1).some(o => o.structureType === "lab"), "feeder [0] lab, [1] blocked");

      const feedersBuilt = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 2,
        labPositions: site.labs.slice(0, 2),
        occupied: site.labs.slice(0, 2).map(tileKey)
      });
      const lab2 = offeredSites(feedersBuilt).find(o => o.structureType === "lab")!;
      assert.isOk(lab2);
      assert.deepEqual([lab2.x, lab2.y], [site.labs[2].x, site.labs[2].y]);
    } finally {
      restore();
    }
  });

  it("allows placing labs and a lab-aligned terminal over a road, while still rejecting non-road structures on a road tile", () => {
    const roomName = nextRoom();
    let roadTile = { x: -1, y: -1 };
    let extra: any[] = [];
    const restore = installGlobals(roomName, (x, y) => (x === roadTile.x && y === roadTile.y ? [{ structureType: "road" }, ...extra] : []));
    try {
      const base = makeSurvey({ roomName, rcl: 6, builtLabs: 0 });
      const site = computeLabSite(base.graph, base.placement)!;
      assert.isOk(site);
      assert.isAtLeast(site.labs.length, 3);

      roadTile = site.labs[1];
      const rk = tileKey(roadTile);

      const withRoad0 = makeSurvey({ roomName, rcl: 6, builtLabs: 0, occupied: [rk], roads: [rk] });
      const lab0 = offeredSites(withRoad0).find(o => o.structureType === "lab")!;
      assert.isOk(lab0, "road on lab[1] must not block lab[0]");
      assert.deepEqual([lab0.x, lab0.y], [site.labs[0].x, site.labs[0].y]);

      const withRoad1 = makeSurvey({
        roomName,
        rcl: 6,
        builtLabs: 1,
        labPositions: [site.labs[0]],
        occupied: [tileKey(site.labs[0]), rk],
        roads: [rk]
      });
      const lab1 = offeredSites(withRoad1).find(o => o.structureType === "lab")!;
      assert.isOk(lab1, "road on lab[1] must not block placing lab[1]");
      assert.deepEqual([lab1.x, lab1.y], [site.labs[1].x, site.labs[1].y]);

      extra = [{ structureType: "extension" }];
      assert.isFalse(offeredSites(withRoad0).some(o => o.structureType === "lab"), "extension + road on lab[1] must block");
      extra = [];

      const preTerm = makeSurvey({ roomName, rcl: 6, hasTerminal: false });
      const termPlan = computeLabSite(preTerm.graph, preTerm.placement)!;
      assert.isOk(termPlan);
      assert.notDeepEqual(termPlan.terminal, { x: 28, y: 25 });
      roadTile = termPlan.terminal;
      const trk = tileKey(roadTile);
      const termSurvey = makeSurvey({
        roomName,
        rcl: 6,
        hasTerminal: false,
        terminalPos: { x: 28, y: 25 },
        occupied: [trk],
        roads: [trk]
      });
      const term = offeredSites(termSurvey).find(o => o.structureType === "terminal")!;
      assert.isOk(term, "terminal offer missing");
      assert.deepEqual([term.x, term.y], [termPlan.terminal.x, termPlan.terminal.y], "road on lab-aligned terminal must not force fallback");
    } finally {
      restore();
    }
  });

  it("prices labGainEt for own-use boosts on a market-open room with no starting mineral stock, without triggering on sell-only or overpriced markets", () => {
    const raws: Record<string, { bid: number; ask: number; from: number }> = {
      H: { bid: 354, ask: 481, from: 36 },
      K: { bid: 80, ask: 66, from: 27 },
      U: { bid: 60, ask: 58, from: 10 },
      L: { bid: 18, ask: 466, from: 29 },
      Z: { bid: 3.5, ask: 1.4, from: 22 },
      O: { bid: 221, ask: 305, from: 27 },
      X: { bid: 700, ask: 1096, from: 27 }
    };
    const makeBoostMarket = (scale: number, withMinerals = true): Market => ({
      usual: r => (r === "energy" ? 148 : withMinerals && raws[r] ? ((raws[r].bid + raws[r].ask) / 2) * scale : null),
      bids: r =>
        r === "energy"
          ? [{ id: "e-bid", price: 148, amount: 100000, range: 34 }]
          : withMinerals && raws[r]
          ? [{ id: `${r}-bid`, price: raws[r].bid * scale, amount: 100000, range: 20 }]
          : [],
      asks: r =>
        withMinerals && raws[r] ? [{ id: `${r}-ask`, price: raws[r].ask * scale, amount: 100000, range: raws[r].from }] : [],
      credits: 100000
    });

    const installBoosts = () => {
      const g = global as any;
      g.BOOSTS = C.BOOSTS;
      g.LAB_BOOST_ENERGY = C.LAB_BOOST_ENERGY;
      g.LAB_BOOST_MINERAL = C.LAB_BOOST_MINERAL;
    };

    const rCheap = nextRoom();
    let restore = installGlobals(rCheap);
    try {
      installBoosts();
      const s = makeSurvey({
        roomName: rCheap,
        rcl: 6,
        storageStore: {},
        terminalStore: {},
        upgradeEt: 15,
        market: makeBoostMarket(0.01)
      });
      const lab = offeredSites(s).find(o => o.structureType === "lab")!;
      assert.isOk(lab, "cheap market with no stock should offer lab 1 for own-use boosts");
      assert.isAbove(lab.gainEt, 1, "own-use labGainEt should reflect boost savings");
    } finally {
      restore();
    }

    const rReal = nextRoom();
    restore = installGlobals(rReal);
    try {
      installBoosts();
      const s = makeSurvey({
        roomName: rReal,
        rcl: 6,
        storageStore: {},
        terminalStore: {},
        upgradeEt: 15,
        market: makeBoostMarket(1)
      });
      const lab = offeredSites(s).find(o => o.structureType === "lab")!;
      assert.isOk(lab, "real-price market with no stock should offer lab 1 for own-use boosts");
      assert.isAbove(lab.gainEt, 1);
    } finally {
      restore();
    }

    const rSellOnly = nextRoom();
    restore = installGlobals(rSellOnly);
    try {
      installBoosts();
      const s = makeSurvey({
        roomName: rSellOnly,
        rcl: 6,
        storageStore: {},
        terminalStore: {},
        upgradeEt: 15,
        market: makeBoostMarket(1, false)
      });
      assert.isFalse(offeredSites(s).some(o => o.structureType === "lab"), "sell-only market without mineral orders must offer 0 labs");
    } finally {
      restore();
    }

    const rExpensive = nextRoom();
    restore = installGlobals(rExpensive);
    try {
      installBoosts();
      const s = makeSurvey({
        roomName: rExpensive,
        rcl: 6,
        storageStore: {},
        terminalStore: {},
        upgradeEt: 15,
        market: makeBoostMarket(100)
      });
      assert.isFalse(offeredSites(s).some(o => o.structureType === "lab"), "overpriced minerals must offer 0 labs");
    } finally {
      restore();
    }

    const rNoMarket = nextRoom();
    restore = installGlobals(rNoMarket);
    try {
      installBoosts();
      const s = makeSurvey({
        roomName: rNoMarket,
        rcl: 6,
        storageStore: {},
        terminalStore: {},
        upgradeEt: 15,
        market: undefined
      });
      assert.isFalse(offeredSites(s).some(o => o.structureType === "lab"), "closed market must offer 0 labs");
    } finally {
      restore();
    }

    const rStocked = nextRoom();
    restore = installGlobals(rStocked);
    try {
      installBoosts();
      const base = makeSurvey({ roomName: rStocked, rcl: 7, builtLabs: 0 });
      const site = computeLabSite(base.graph, base.placement)!;
      const s = makeSurvey({
        roomName: rStocked,
        rcl: 7,
        builtLabs: 3,
        labPositions: site.labs.slice(0, 3),
        occupied: site.labs.slice(0, 3).map(tileKey),
        storageStore: { GH: 1200 },
        terminalStore: {},
        upgradeEt: 15,
        market: makeBoostMarket(0.01)
      });
      assert.isFalse(offeredSites(s).some(o => o.structureType === "lab"), "2 lives of GH already stocked should not add a 4th lab");
    } finally {
      restore();
    }
  });
});
