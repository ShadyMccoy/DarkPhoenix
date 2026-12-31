/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { Bid, Market } from "../../src/ops/worth";

const C = require("@screeps/common/lib/constants");

const HOME = "W1N1";
const SK = "W0N1";

function installGlobals(memory: Record<string, any> = {}): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = memory;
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

const makeMarket = (): Market => {
  const usual: Record<string, number> = { energy: 148, H: 417.5, K: 73, U: 59, L: 242, Z: 2.45, O: 263, X: 898 };
  const bids: Record<string, number> = { energy: 148, H: 354, K: 80, U: 60, L: 18, Z: 3.5, O: 221, X: 700 };
  const asks: Record<string, number> = { H: 481, K: 66, U: 58, L: 466, Z: 1.4, O: 305, X: 1096 };
  const toBid = (id: string, price: number, range = 5): Bid => ({ id, price, amount: 1e6, range });
  return {
    credits: 1e6,
    usual: r => usual[r] ?? null,
    bids: r => (bids[r] === undefined ? [] : [toBid(`b-${r}`, bids[r], r === "energy" ? 20 : 5)]),
    asks: r => (asks[r] === undefined ? [] : [toBid(`a-${r}`, asks[r], 5)])
  };
};

function buildGraph(opts: {
  rcl: 6 | 7;
  budget: number;
  labCount: number;
  termStore: Record<string, number>;
  withDens?: boolean;
}): OpPlan {
  const { rcl, budget, labCount, termStore, withDens = false } = opts;
  const stor = {
    id: `stor_${HOME}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: HOME },
    store: makeStore({ energy: 50000 }, 1000000)
  } as unknown as StructureStorage;
  const term = {
    id: `term_${HOME}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: HOME },
    cooldown: 0,
    store: makeStore({ energy: 20000, ...termStore }, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const coords = [
    [23, 19],
    [24, 19],
    [25, 19],
    [23, 20],
    [23, 21],
    [24, 21]
  ].slice(0, labCount);
  const labs = coords.map(([x, y], i) => ({
    id: `lab_${i}`,
    structureType: "lab",
    pos: { x, y, roomName: HOME },
    mineralType: null,
    cooldown: 0,
    store: makeStore({}, 5000),
    isActive: () => true
  }));
  const spawnNode: WorldNode = {
    id: `spawn:${HOME}`,
    kind: "spawn",
    room: HOME,
    x: 25,
    y: 25,
    bufferedEnergy: 50000,
    piles: [],
    stores: [stor],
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
    piles: [],
    stores: [term],
    terminal: term,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const labNode: WorldNode = {
    id: `lab:${HOME}`,
    kind: "lab",
    room: HOME,
    x: 24,
    y: 20,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    terminal: term,
    labs,
    posts: [
      { x: 24, y: 20 },
      { x: 25, y: 20 }
    ],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const homeSrcs: WorldNode[] = [0, 1].map(i => ({
    id: `src${i}:${HOME}`,
    kind: "source",
    room: HOME,
    x: 15 + i * 20,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${HOME}`,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 } }
  })) as unknown as WorldNode[];
  const skSrcs: WorldNode[] = withDens
    ? ([0, 1, 2].map(i => ({
        id: `sk${i}:${SK}`,
        kind: "source",
        room: SK,
        x: 20 + i * 5,
        y: 20,
        spots: 3,
        sourceCapEt: 4000 / 300,
        bufferedEnergy: 0,
        piles: [],
        stores: [],
        walks: {},
        edges: { [spawnNode.id]: { dist: 35, steps: 35, roaded: false, tiles: 0 } }
      })) as unknown as WorldNode[])
    : [];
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
      id: "ctrl1",
      level: rcl,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: HOME }
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;

  const walks: Record<string, number> = {
    [spawnNode.id]: 1,
    [terminalNode.id]: 2,
    [labNode.id]: 3,
    [ctrlNode.id]: 13
  };
  const edges: Record<string, any> = {
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  const miningRoomOf: Record<string, string> = {};
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [terminalNode.id]: terminalNode,
    [labNode.id]: labNode
  };
  for (const s of homeSrcs) {
    walks[s.id] = 10;
    edges[s.id] = { dist: 10, steps: 10, roaded: true, tiles: 0 };
    miningRoomOf[s.id] = HOME;
    nodes[s.id] = s;
  }
  for (const s of skSrcs) {
    walks[s.id] = 35;
    edges[s.id] = { dist: 35, steps: 35, roaded: false, tiles: 0 };
    miningRoomOf[s.id] = HOME;
    nodes[s.id] = s;
  }
  spawnNode.walks = { s1: walks };
  spawnNode.edges = edges;
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
  labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

  const miner = {
    id: "miner1",
    name: "miner1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 15, y: 25, roomName: HOME },
    room: { name: HOME },
    body: [
      ...Array.from({ length: 5 }, () => ({ type: "work", hits: 100 })),
      { type: "move", hits: 100 }
    ],
    store: makeStore({}, 0),
    getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 1 : 0),
    memory: { role: "ops", home: HOME, job: `mine:${homeSrcs[0].id}` }
  } as unknown as Creep;
  const hauler = {
    id: "hauler1",
    name: "hauler1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 20, y: 25, roomName: HOME },
    room: { name: HOME },
    body: [
      ...Array.from({ length: 4 }, () => ({ type: "carry", hits: 100 })),
      ...Array.from({ length: 4 }, () => ({ type: "move", hits: 100 }))
    ],
    store: makeStore({}, 200),
    getActiveBodyparts: (t: string) => (t === "carry" ? 4 : t === "move" ? 4 : 0),
    memory: { role: "ops", home: HOME, job: `roadHaul:${homeSrcs[0].id}->${spawnNode.id}` }
  } as unknown as Creep;

  (global as any).Game.rooms[HOME] = {
    name: HOME,
    energyCapacityAvailable: budget,
    controller: { my: true, level: rcl },
    storage: stor,
    terminal: term,
    find: (t: number) => (t === C.FIND_STRUCTURES ? [...labs, term, stor] : t === C.FIND_MY_STRUCTURES ? [...labs, term, stor] : [])
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: HOME,
    rooms: { [HOME]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps: [miner, hauler] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    labNode,
    sourceNodes: [...homeSrcs, ...skSrcs],
    miningRoomOf,
    controllerNodes: [ctrlNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes,
    built: { extension: rcl === 6 ? 40 : 50, storage: 1, terminal: 1, lab: labCount, tower: 2, container: 2, link: 0 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    dens: withDens ? { [SK]: { lairs: [], keepers: [], sources: 3, walk: 35, lap: 120, hops: {} } } : {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: rcl === 6 ? 1 : 2,
    market: makeMarket()
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("BOOST-DEMAND-INVERSION: hunterGainEt only when plain hunterBody is null", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals({
      opsRooms: {
        [SK]: { guards: [{ x: 20, y: 20 }], seen: 1000 }
      },
      opsWorld: {
        [`sk0:${SK}`]: { id: `sk0:${SK}`, kind: "source", room: SK, x: 20, y: 20 },
        [`sk1:${SK}`]: { id: `sk1:${SK}`, kind: "source", room: SK, x: 25, y: 20 },
        [`sk2:${SK}`]: { id: `sk2:${SK}`, kind: "source", room: SK, x: 30, y: 20 }
      }
    });
  });
  afterEach(() => restore());

  it("RCL6 with 0 UH and an adjacent SK room evaluates and reacts UH instead of GH", () => {
    const plan = buildGraph({
      rcl: 6,
      budget: 2300,
      labCount: 3,
      termStore: { U: 2000, H: 2000, G: 2000, Z: 2000, K: 2000, L: 2000 },
      withDens: false
    });
    const react = plan.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.isDefined(react);
    assert.equal(react!.inputs.goal?.target, "UH");
  });

  it("RCL7 with an affordable unboosted hunt does not waste labs reacting unapplied UH", () => {
    const plan = buildGraph({
      rcl: 7,
      budget: 5600,
      labCount: 6,
      termStore: { U: 2000, H: 2000, G: 2000, O: 2000 },
      withDens: true
    });
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt");
    assert.isDefined(hunt, "RCL7 should already emit an unboosted hunt op");
    assert.isUndefined(hunt!.inputs.boost);
    const react = plan.ops.find((o): o is OpOf<"react"> => o.kind === "react");
    assert.notEqual(react?.inputs.goal?.target, "UH", "RCL7 must not fabricate UH for an already-hunted SK room");
  });
});
