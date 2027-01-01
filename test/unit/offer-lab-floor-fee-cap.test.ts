/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { Bid, Market } from "../../src/ops/worth";

const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";

function installConstants(): () => void {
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

function makeMarket(credits: number): Market {
  const usual: Record<string, number> = { energy: 148, H: 417.5, K: 73, U: 59, L: 242, Z: 2.45, O: 263, X: 898 };
  const bids: Record<string, number> = { energy: 148, H: 354, K: 80, U: 60, L: 18, Z: 3.5, O: 221, X: 700 };
  const asks: Record<string, number> = { H: 481, K: 66, U: 58, L: 466, Z: 1.4, O: 305, X: 1096 };
  const toBid = (id: string, price: number, range = 5): Bid => ({ id, price, amount: 1e6, range });
  return {
    credits,
    usual: r => usual[r] ?? null,
    bids: r => (bids[r] === undefined ? [] : [toBid(`b-${r}`, bids[r], r === "energy" ? 20 : 5)]),
    asks: r => (asks[r] === undefined ? [] : [toBid(`a-${r}`, asks[r], 5)])
  };
}

function planWith(termStore: Record<string, number>, credits: number): OpPlan {
  const stor = {
    id: `stor_${ROOM}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: ROOM },
    store: makeStore({ energy: 50000 }, 1000000)
  } as unknown as StructureStorage;
  const term = {
    id: `term_${ROOM}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: ROOM },
    cooldown: 0,
    store: makeStore({ energy: 5000, ...termStore }, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const coords = [
    [23, 19],
    [24, 19],
    [25, 19],
    [23, 20],
    [23, 21],
    [24, 21]
  ];
  const labs = coords.map(([x, y], i) => ({
    id: `lab_${i}`,
    structureType: "lab",
    pos: { x, y, roomName: ROOM },
    mineralType: null,
    cooldown: 0,
    store: makeStore({ energy: 2000 }, 5000),
    isActive: () => true
  }));
  const spawnNode: WorldNode = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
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
    id: `term:${ROOM}`,
    kind: "terminal",
    room: ROOM,
    x: 25,
    y: 21,
    bufferedEnergy: 5000,
    piles: [],
    stores: [term],
    terminal: term,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const labNode: WorldNode = {
    id: `lab:${ROOM}`,
    kind: "lab",
    room: ROOM,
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
  const sourceNode: WorldNode = {
    id: `src1:${ROOM}`,
    kind: "source",
    room: ROOM,
    x: 35,
    y: 25,
    spots: 3,
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${ROOM}`,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    walks: {},
    edges: { [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 } }
  } as unknown as WorldNode;
  const ctrlNode: WorldNode = {
    id: `ctrl:${ROOM}`,
    kind: "controller",
    room: ROOM,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: {
      id: "ctrl1",
      level: 7,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 50000,
      my: true
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 15, steps: 15, roaded: true, tiles: 0 } }
  } as unknown as WorldNode;
  spawnNode.walks = {
    sp1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [labNode.id]: 3,
      [sourceNode.id]: 10,
      [ctrlNode.id]: 13
    }
  };
  spawnNode.edges = {
    [sourceNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
  labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

  const miner = {
    id: "miner1",
    name: "miner1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 34, y: 25, roomName: ROOM },
    room: { name: ROOM },
    body: [...Array.from({ length: 5 }, () => ({ type: "work", hits: 100 })), { type: "move", hits: 100 }],
    store: makeStore({}, 0),
    getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 1 : 0),
    memory: { role: "ops", home: ROOM, job: `mine:${sourceNode.id}` }
  } as unknown as Creep;
  const hauler = {
    id: "hauler1",
    name: "hauler1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 30, y: 25, roomName: ROOM },
    room: { name: ROOM },
    body: [
      ...Array.from({ length: 4 }, () => ({ type: "carry", hits: 100 })),
      ...Array.from({ length: 4 }, () => ({ type: "move", hits: 100 }))
    ],
    store: makeStore({}, 200),
    getActiveBodyparts: (t: string) => (t === "carry" ? 4 : t === "move" ? 4 : 0),
    memory: { role: "ops", home: ROOM, job: `haul:${sourceNode.id}->${spawnNode.id}` }
  } as unknown as Creep;

  (global as any).Game.rooms[ROOM] = {
    name: ROOM,
    controller: { my: true, level: 7 },
    storage: stor,
    terminal: term
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: ROOM,
    rooms: {
      [ROOM]: {
        rcl: 7,
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        creeps: [miner, hauler]
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [sourceNode.id]: sourceNode,
      [ctrlNode.id]: ctrlNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [sourceNode],
    miningRoomOf: { [sourceNode.id]: ROOM },
    banks: [],
    terminalTargets: [],
    terminalNode,
    labNode,
    built: { extension: 50, storage: 1, terminal: 1, lab: 6, tower: 2, container: 2, link: 0 },
    openSites: [],
    relayNodes: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: 2,
    market: makeMarket(credits)
  } as unknown as NodeGraph;
  return planRoom(graph);
}

describe("offer lab keep floor and upfront 5% fee cap (OFFER-LAB-FLOOR-AND-FEE-CAP)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installConstants();
  });
  afterEach(() => restore());

  it("lists offer:X for W1N2-like X=23192 even when inUse.X > 0 (instead of waiting for ORE_CAP/2=25000)", () => {
    const plan = planWith({ X: 23192, GH2O: 5000 }, 2_000_000);
    const offerX = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "X");
    assert.isOk(offerX, `expected offer:X at X=23192, got ${plan.ops.filter(o => o.kind === "offer").map(o => o.id)}`);
    assert.equal(offerX!.inputs.amount, 5000);
    assert.equal(offerX!.inputs.price, 1095.999);
  });

  it("caps offer:X tranche to what credits can pay for the 5% upfront fee instead of silently skipping", () => {
    const plan = planWith({ X: 23192, GH2O: 5000 }, 200_000);
    const offerX = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "X");
    assert.isOk(offerX, "expected affordable offer:X tranche at credits=200k");
    assert.equal(offerX!.inputs.price, 1095.999);
    const expectedCap = Math.floor(200_000 / (1095.999 * 0.05));
    assert.equal(offerX!.inputs.amount, expectedCap);
    assert.equal(expectedCap, 3649);
  });

  it("never inflates offer:U price above 2x market usual from high lab inUse", () => {
    const plan = planWith({ U: 15000, L: 15000, H: 15000, O: 15000, Z: 15000, K: 15000 }, 1_000_000);
    const offerU = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "U");
    if (offerU) {
      assert.isAtMost(offerU.inputs.price, 59 * 2, `offer:U price inflated: ${offerU.inputs.price}`);
    }
    for (const op of plan.ops) {
      if (op.kind !== "offer" || op.inputs.resource === "energy") continue;
      const usual: Record<string, number> = { H: 417.5, K: 73, U: 59, L: 242, Z: 2.45, O: 263, X: 898 };
      const u = usual[op.inputs.resource];
      if (u) assert.isAtMost(op.inputs.price, u * 2.5, `offer:${op.inputs.resource} inflated: ${op.inputs.price}`);
    }
  });

  it("still holds active-lab X when stock <= 5000 and raw boost crumbs when stock <= 1000", () => {
    const heldX = planWith({ X: 5000, GH2O: 5000 }, 1_000_000);
    assert.isUndefined(heldX.ops.find(o => o.kind === "offer" && o.inputs.resource === "X"));

    const heldCrumb = planWith({ H: 1000, O: 1000 }, 1_000_000);
    assert.isUndefined(
      heldCrumb.ops.find(o => o.kind === "offer" && (o.inputs.resource === "H" || o.inputs.resource === "O"))
    );
  });
});
