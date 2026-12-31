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

function planRoomWithLabs(termStore: Record<string, number>, labCount: number, withoutPosts = false): OpPlan {
  const rcl = 7;
  const budget = 5600;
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
  ].slice(0, labCount);
  const labs = coords.map(([x, y], i) => ({
    id: `lab_${i}`,
    structureType: "lab",
    pos: { x, y, roomName: ROOM },
    mineralType: null,
    cooldown: 0,
    store: makeStore({}, 5000),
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
  const labNode: WorldNode | null =
    labCount > 0
      ? ({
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
          ...(withoutPosts
            ? {}
            : {
                posts: [
                  { x: 24, y: 20 },
                  { x: 25, y: 20 }
                ]
              }),
          walks: {},
          edges: {}
        } as unknown as WorldNode)
      : null;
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
      level: rcl,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: ROOM }
    },
    walks: {},
    edges: { [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 } }
  } as unknown as WorldNode;

  spawnNode.walks = {
    s1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      ...(labNode ? { [labNode.id]: 3 } : {}),
      [sourceNode.id]: 10,
      [ctrlNode.id]: 13
    }
  };
  spawnNode.edges = {
    [sourceNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    ...(labNode ? { [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } } : {}),
    [ctrlNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  terminalNode.edges = { [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 } };
  if (labNode) labNode.edges = { [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 } };

  const miner = {
    id: "miner1",
    name: "miner1",
    my: true,
    spawning: false,
    ticksToLive: 1000,
    pos: { x: 34, y: 25, roomName: ROOM },
    room: { name: ROOM },
    body: [
      ...Array.from({ length: 5 }, () => ({ type: "work", hits: 100 })),
      { type: "move", hits: 100 }
    ],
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
    memory: { role: "ops", home: ROOM, job: `roadHaul:${sourceNode.id}->${spawnNode.id}` }
  } as unknown as Creep;

  (global as any).Game.rooms[ROOM] = {
    name: ROOM,
    controller: { my: true, level: rcl },
    storage: stor,
    terminal: term
  };

  const graph: NodeGraph = {
    tick: 1000,
    roomName: ROOM,
    rooms: { [ROOM]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps: [miner, hauler] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    labNode,
    sourceNodes: [sourceNode],
    miningRoomOf: { [sourceNode.id]: ROOM },
    controllerNodes: [ctrlNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [terminalNode.id]: terminalNode,
      ...(labNode ? { [labNode.id]: labNode } : {}),
      [sourceNode.id]: sourceNode
    },
    built: { extension: 50, storage: 1, terminal: 1, lab: labCount, tower: 2, container: 2, link: 0 },
    openSites: [],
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
    market: makeMarket()
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("W2-SYNTH-ZERO: protect raw boost starter stock in active lab rooms", () => {
  let restore: () => void;
  before(() => {
    restore = installConstants();
  });
  after(() => restore());

  it("does not offer or sell <=1000 starter raw boost crumbs in an active 6-lab room", () => {
    const plan = planRoomWithLabs({ X: 5000, L: 431, Z: 394, U: 151, K: 218, O: 525 }, 6);
    for (const ore of ["L", "Z", "U", "K", "O"]) {
      assert.isUndefined(
        plan.ops.find(o => (o.kind === "offer" || o.kind === "sell") && o.inputs.resource === ore),
        `must not sell/offer ${ore} starter stock in an active lab room`
      );
    }
    const xOffer = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "X");
    assert.isDefined(xOffer, "surplus X above starter batch should still be offered");
    assert.isAtMost(xOffer!.inputs.amount, 4000, "must retain 1000 X for labs when offering surplus");
  });

  it("retains <=1000 raw boost crumbs even when labState is null (idle react / missing posts)", () => {
    const plan = planRoomWithLabs({ Z: 507, K: 300, O: 500, L: 219 }, 6, true);
    for (const ore of ["Z", "K", "O", "L"]) {
      assert.isUndefined(
        plan.ops.find(o => (o.kind === "offer" || o.kind === "sell") && o.inputs.resource === ore),
        `must retain ${ore} even when labState is null`
      );
    }
  });

  it("leaves 0-lab rooms free to offer or sell small raw mineral stocks", () => {
    const plan = planRoomWithLabs({ L: 500, O: 500 }, 0);
    const soldOrOffered = plan.ops.filter(
      o => (o.kind === "offer" || o.kind === "sell") && (o.inputs.resource === "L" || o.inputs.resource === "O")
    );
    assert.isAbove(soldOrOffered.length, 0);
  });
});
