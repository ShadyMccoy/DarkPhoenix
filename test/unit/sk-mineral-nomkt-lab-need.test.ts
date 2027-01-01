/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";

const C = require("@screeps/common/lib/constants");

const HOME = "W1N2";
const SK = "W0N2";

function installGlobals(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    market: { getAllOrders: () => [], getHistory: () => [], calcTransactionCost: () => 0 },
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
      getRoomLinearDistance: () => 1
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeStore(contents: Record<string, number>, cap: number): any {
  const used = Object.values(contents).reduce((s, v) => s + v, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used),
    getCapacity: () => cap
  };
}

function planNoMarketX(opts: {
  labCount: number;
  xStock?: number;
  termStore?: Record<string, number>;
  empireLabPartners?: Partial<Record<ResourceConstant, number>>;
}): OpPlan {
  const { labCount, xStock = 0, termStore = {}, empireLabPartners } = opts;
  const stor = {
    id: "stor_home",
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: HOME },
    store: makeStore({ energy: 50000 }, 1000000)
  } as unknown as StructureStorage;
  const termContents: Record<string, number> = { energy: 20000, ...termStore };
  if (xStock > 0) termContents.X = xStock;
  const term = {
    id: "term_home",
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: HOME },
    cooldown: 0,
    store: makeStore(termContents, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const labs = Array.from({ length: labCount }, (_, i) => ({
    id: `lab_${i}`,
    structureType: "lab",
    pos: { x: 23 + (i % 3), y: 19 + Math.floor(i / 3), roomName: HOME },
    mineralType: null,
    cooldown: 0,
    store: makeStore({}, 5000),
    isActive: () => true
  }));
  const spawn = {
    id: "sp_1",
    name: "Spawn1",
    structureType: "spawn",
    pos: { x: 25, y: 25, roomName: HOME },
    spawning: null,
    isActive: () => true,
    store: makeStore({ energy: 300 }, 300)
  };
  const spawn2 = { ...spawn, id: "sp_2", name: "Spawn2", pos: { x: 23, y: 25, roomName: HOME } };
  const spawnNode: WorldNode = {
    id: `spawn:${HOME}`,
    kind: "spawn",
    room: HOME,
    x: 25,
    y: 25,
    bufferedEnergy: 50000,
    piles: [],
    stores: [stor],
    spawns: [spawn, spawn2],
    filler: true,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const terminalNode: WorldNode = {
    id: `term:${HOME}`,
    kind: "terminal",
    room: HOME,
    x: 25,
    y: 21,
    bufferedEnergy: 20000,
    terminal: term,
    stores: [term],
    piles: [],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const labNode: WorldNode | null =
    labCount >= 3
      ? ({
          id: `lab:${term.id}`,
          kind: "lab",
          room: HOME,
          x: 24,
          y: 20,
          bufferedEnergy: 0,
          terminal: term,
          labs,
          posts: [
            { x: 25, y: 20 },
            { x: 24, y: 20 }
          ],
          piles: [],
          stores: [],
          walks: {},
          edges: {}
        } as unknown as WorldNode)
      : null;
  const ctrlNode: WorldNode = {
    id: `ctrl:${HOME}`,
    kind: "controller",
    room: HOME,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: {
      id: "ctrl_id",
      level: 7,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 150000,
      pos: { x: 25, y: 10, roomName: HOME }
    },
    spots: 3,
    walks: {},
    edges: { [spawnNode.id]: { dist: 15, steps: 15, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;
  const srcNode: WorldNode = {
    id: `src:${HOME}:1`,
    kind: "source",
    room: HOME,
    x: 10,
    y: 25,
    bufferedEnergy: 1000,
    piles: [],
    stores: [],
    source: { id: "src_1", energy: 3000, energyCapacity: 3000, pos: { x: 10, y: 25, roomName: HOME } },
    spots: 2,
    walks: {},
    edges: { [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 } }
  } as unknown as WorldNode;
  const skSrcs: WorldNode[] = [0, 1, 2].map(i => ({
    id: `src:${SK}:${i}`,
    kind: "source",
    room: SK,
    x: 10 + i * 10,
    y: 10 + (i === 2 ? 20 : 0),
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    source: { id: `sk_s_${i}`, energy: 4000, energyCapacity: 4000, pos: { x: 10 + i * 10, y: 10 + (i === 2 ? 20 : 0), roomName: SK } },
    spots: 2,
    walks: {},
    edges: { [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
  })) as unknown as WorldNode[];
  const remoteMinNode: WorldNode = { bufferedMineral: 0,
    id: `min:${SK}:X`,
    kind: "mineral",
    room: SK,
    x: 20,
    y: 17,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    extractor: { id: "ext_x", cooldown: 0, pos: { x: 20, y: 17, roomName: SK } },
    mineral: { id: "min_x", mineralType: "X", density: 3, mineralAmount: 70000, pos: { x: 20, y: 17, roomName: SK } },
    edges: {
      [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 },
      [terminalNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;
  const walks: Record<string, number> = {
    [spawnNode.id]: 1,
    [terminalNode.id]: 2,
    ...(labNode ? { [labNode.id]: 3 } : {}),
    [ctrlNode.id]: 15,
    [srcNode.id]: 10,
    [remoteMinNode.id]: 35,
    ...Object.fromEntries(skSrcs.map(s => [s.id, 35]))
  };
  spawnNode.walks = { sp_1: walks, sp_2: walks };
  spawnNode.edges = {
    [srcNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [ctrlNode.id]: { dist: 15, steps: 15, roaded: false, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    ...(labNode ? { [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } } : {}),
    [remoteMinNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 },
    ...Object.fromEntries(skSrcs.map(s => [s.id, { dist: 35, steps: 35, roaded: false, tiles: 0 }]))
  };
  terminalNode.edges = {
    [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [remoteMinNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 }
  };
  const minerCreep = {
    name: "miner_1",
    spawning: false,
    hits: 600,
    hitsMax: 600,
    ticksToLive: 1200,
    pos: { x: 10, y: 25, roomName: HOME },
    memory: { job: `mine:${srcNode.id}`, opRoom: HOME },
    body: Array.from({ length: 5 }, () => ({ type: C.WORK, hits: 100 })).concat([{ type: C.MOVE, hits: 100 }]),
    getActiveBodyparts: (t: string) => (t === C.WORK ? 5 : t === C.MOVE ? 1 : 0),
    store: makeStore({}, 0)
  };
  const haulerCreep = {
    name: "hauler_1",
    spawning: false,
    hits: 900,
    hitsMax: 900,
    ticksToLive: 1200,
    pos: { x: 18, y: 25, roomName: HOME },
    memory: { job: `roadHaul:${srcNode.id}->${spawnNode.id}`, opRoom: HOME },
    body: Array.from({ length: 6 }, () => ({ type: C.CARRY, hits: 100 })).concat(
      Array.from({ length: 3 }, () => ({ type: C.MOVE, hits: 100 }))
    ),
    getActiveBodyparts: (t: string) => (t === C.CARRY ? 6 : t === C.MOVE ? 3 : 0),
    store: makeStore({}, 300)
  };
  const graph: NodeGraph = {
    tick: 1000,
    roomName: HOME,
    unseen: [],
    rooms: {
      [HOME]: {
        name: HOME,
        level: 7,
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        creeps: [minerCreep, haulerCreep] as any,
        hostiles: [],
        towers: [],
        sites: [],
        owned: true,
        reserve: false,
        safe: true
      } as any
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [srcNode.id]: srcNode,
      [terminalNode.id]: terminalNode,
      [remoteMinNode.id]: remoteMinNode,
      ...Object.fromEntries(skSrcs.map(s => [s.id, s])),
      ...(labNode ? { [labNode.id]: labNode } : {})
    },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode, ...skSrcs],
    miningRoomOf: {
      [srcNode.id]: HOME,
      ...Object.fromEntries(skSrcs.map(s => [s.id, HOME]))
    },
    relayNodes: [],
    mineralNode: null,
    remoteMinerals: [remoteMinNode],
    terminalNode,
    labNode,
    ...(empireLabPartners ? { empireLabPartners } : {}),
    dens: {
      [SK]: {
        lairs: [
          { id: "l1", pos: { x: 10, y: 10, roomName: SK }, ticksToSpawn: 0 },
          { id: "l2", pos: { x: 30, y: 10, roomName: SK }, ticksToSpawn: 75 },
          { id: "l3", pos: { x: 20, y: 30, roomName: SK }, ticksToSpawn: 150 }
        ] as any,
        mineralLairs: [{ id: "l4", pos: { x: 20, y: 17, roomName: SK }, ticksToSpawn: 225 }] as any,
        keepers: [],
        sources: 3,
        lap: 61,
        mineralLap: 79,
        walk: 35,
        hops: [[0]]
      } as any
    },
    openSites: [],
    sitesById: {},
    raids: {},
    towers: [],
    built: { storage: 1, terminal: 1, lab: labCount, spawn: 2, extension: 50, tower: 3 },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  return planRoom(graph);
}

describe("no-market SK catalyst mining gate (SK-MINERAL-NOMKT-LAB-NEED)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => restore());

  it("refuses no-market X when 6-lab room holds only T1 boosts and 0 empire T2 partners", () => {
    const plan = planNoMarketX({ labCount: 6, termStore: { KH: 500, ZO: 500, UO: 500, H: 1000 } });
    assert.isFalse(plan.ops.some(o => o.kind === "mineMineral" && o.id === `mineMineral:min:${SK}:X`));
  });

  it("mines no-market X when empireLabPartners holds >= MIN_LOT of GH2O, and stops at >= 5000", () => {
    const below = planNoMarketX({ labCount: 6, xStock: 0, empireLabPartners: { GH2O: 500 } });
    assert.isTrue(below.ops.some(o => o.kind === "mineMineral" && o.id === `mineMineral:min:${SK}:X`));
    const capped = planNoMarketX({ labCount: 6, xStock: 5000, empireLabPartners: { GH2O: 500 } });
    assert.isFalse(capped.ops.some(o => o.kind === "mineMineral" && o.id === `mineMineral:min:${SK}:X`));
  });

  it("refuses no-market X when the room has 0 labs even if empire holds GH2O", () => {
    const plan = planNoMarketX({ labCount: 0, empireLabPartners: { GH2O: 500 } });
    assert.isFalse(plan.ops.some(o => o.kind === "mineMineral" && o.id === `mineMineral:min:${SK}:X`));
  });

  it("excludes combat hunter UH2O from empireLabPartners so RCL6 UH2O does not trigger premature X mining", () => {
    const g = global as any;
    const savedCreep = g.Creep;
    const savedRaw = g.RawMemory;
    if (!g.Creep) g.Creep = class {};
    if (!g.RawMemory) g.RawMemory = { get: () => "{}" };
    try {
      const { collectEmpireLabPartners } = require("../../src/ops/main");
      const uh2oOnly = {
        W1N2: { controller: { my: true }, terminal: { store: { UH2O: 155 } } }
      } as unknown as Record<string, Room>;
      assert.isUndefined(collectEmpireLabPartners(uh2oOnly));

      const withEcoT2 = {
        W1N2: { controller: { my: true }, terminal: { store: { UH2O: 155, GH2O: 155 } } }
      } as unknown as Record<string, Room>;
      assert.deepEqual(collectEmpireLabPartners(withEcoT2), { GH2O: 155 });
    } finally {
      if (savedCreep === undefined) delete g.Creep;
      else g.Creep = savedCreep;
      if (savedRaw === undefined) delete g.RawMemory;
      else g.RawMemory = savedRaw;
    }
  });
});
