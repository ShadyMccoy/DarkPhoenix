/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { OpOf } from "../../src/ops/contract";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { Bid, Market } from "../../src/ops/worth";

const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const BASE_USUAL: Record<string, number> = {
  energy: 148,
  H: 420,
  K: 85,
  U: 65,
  L: 250,
  Z: 4,
  O: 275,
  X: 650
};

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
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: () => 0
    },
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

const makeMarket = (opts: {
  credits?: number;
  energyBids?: Bid[];
  energyAsks?: Bid[];
  bids?: Record<string, Bid[]>;
  asks?: Record<string, Bid[]>;
  usual?: Record<string, number | null>;
  traded?: Record<string, number>;
}): Market => ({
  traded: r => opts.traded?.[r] ?? null,
  credits: opts.credits ?? 100000,
  usual: r => (opts.usual && r in opts.usual ? opts.usual[r] : BASE_USUAL[r] ?? null),
  bids: r => {
    if (r === "energy") return opts.energyBids ?? [];
    if (opts.bids && r in opts.bids) return opts.bids[r];
    const defaults: Record<string, number> = { H: 375, K: 80, U: 60, L: 16, Z: 2, O: 250, X: 600 };
    const p = defaults[r];
    return p === undefined ? [] : [{ id: `b-${r}`, price: p, amount: 50000, range: 5 }];
  },
  asks: r => {
    if (r === "energy") return opts.energyAsks ?? [];
    if (opts.asks && r in opts.asks) return opts.asks[r];
    const defaults: Record<string, number> = { H: 490, K: 90, U: 70, L: 490, Z: 5, O: 300, X: 700 };
    const p = defaults[r];
    return p === undefined ? [] : [{ id: `a-${r}`, price: p, amount: 50000, range: 5 }];
  }
});

function planLabRoom(termStore: Record<string, number>, market: Market, bank = 50000): OpPlan {
  const rcl = 6;
  const budget = 2300;
  const stor = {
    id: `stor_${ROOM}`,
    structureType: "storage",
    pos: { x: 25, y: 23, roomName: ROOM },
    store: makeStore({ energy: bank }, 1000000)
  } as unknown as StructureStorage;
  const term = {
    id: `term_${ROOM}`,
    structureType: "terminal",
    pos: { x: 25, y: 21, roomName: ROOM },
    cooldown: 0,
    store: makeStore(termStore, 300000),
    send: () => 0
  } as unknown as StructureTerminal;
  const labs = [
    [24, 20],
    [25, 20],
    [26, 20]
  ].map(([x, y], i) => ({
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
    bufferedEnergy: bank,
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
    bufferedEnergy: termStore.energy ?? 0,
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
    x: 25,
    y: 20,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    terminal: term,
    labs,
    posts: [
      { x: 25, y: 21 },
      { x: 24, y: 21 }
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
    stores: [
      {
        id: "cont1",
        structureType: "container",
        pos: { x: 34, y: 25, roomName: ROOM },
        store: makeStore({ energy: 0 }, 2000)
      }
    ],
    walks: {},
    edges: {
      [spawnNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
      [`ctrl:${ROOM}`]: { dist: 15, steps: 15, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;
  const controllerNode: WorldNode = {
    id: `ctrl:${ROOM}`,
    kind: "controller",
    room: ROOM,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [
      {
        id: "cont2",
        structureType: "container",
        pos: { x: 25, y: 12, roomName: ROOM },
        store: makeStore({ energy: 0 }, 2000)
      }
    ],
    controller: {
      id: "ctrl1",
      level: rcl,
      progress: 0,
      progressTotal: 1350000,
      ticksToDowngrade: 100000,
      pos: { x: 25, y: 10, roomName: ROOM }
    },
    walks: {},
    edges: {
      [spawnNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 },
      [sourceNode.id]: { dist: 15, steps: 15, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;

  spawnNode.walks = {
    s1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [labNode.id]: 3,
      [sourceNode.id]: 10,
      [controllerNode.id]: 13
    }
  };
  spawnNode.edges = {
    [sourceNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [controllerNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 }
  };
  terminalNode.edges = {
    [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 1, steps: 1, roaded: false, tiles: 0 }
  };
  labNode.edges = {
    [spawnNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [terminalNode.id]: { dist: 1, steps: 1, roaded: false, tiles: 0 }
  };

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
    controllerNode,
    terminalNode,
    labNode,
    sourceNodes: [sourceNode],
    miningRoomOf: { [sourceNode.id]: ROOM },
    controllerNodes: [controllerNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes: {
      [spawnNode.id]: spawnNode,
      [controllerNode.id]: controllerNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode,
      [sourceNode.id]: sourceNode
    },
    built: { extension: 40, storage: 1, terminal: 1, lab: 3, tower: 2, container: 2, link: 0 },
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
    spawnCount: 1,
    market
  } as unknown as NodeGraph;

  return planRoom(graph);
}

describe("OFFER-ENERGY-DRAIN: urgent energy sales, minHaul fuel, and self-sell guard", () => {
  let restore: () => void;
  before(() => {
    restore = installConstants();
  });
  after(() => restore());

  it("prefers immediate sell:energy over passive offer:energy when credits are short", () => {
    const market = makeMarket({
      credits: 100000,
      energyBids: [{ id: "e-bid", price: 148, amount: 1e6, range: 34 }],
      energyAsks: []
    });
    const plan = planLabRoom({ energy: 10000 }, market);
    const eSell = plan.ops.find((o): o is OpOf<"sell"> => o.kind === "sell" && o.inputs.resource === "energy");
    const eOffer = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "energy");
    assert.isDefined(eSell, "expected immediate sell:energy when shopping.short > 0");
    assert.isUndefined(eOffer, "must not post passive offer:energy when an immediate profitable bid exists");
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    const expectedFuel = Math.max(
      3000,
      2000 + Math.min(10000, Math.ceil(eSell!.inputs.amount * (1 + eSell!.inputs.shipEach)))
    );
    if (mh) assert.equal(mh.inputs.fuel, expectedFuel);
    assert.isBelow(expectedFuel, 12000, "small sell:energy must not demand full 12000 fuel");
  });

  it("sizes minHaul fuel proportionally for a 100e energy sale instead of draining to 12000", () => {
    const market = makeMarket({
      credits: 100000,
      energyBids: [{ id: "e-bid-100", price: 148, amount: 100, range: 34 }],
      energyAsks: []
    });
    const plan = planLabRoom({ energy: 2500 }, market);
    const eSell = plan.ops.find((o): o is OpOf<"sell"> => o.kind === "sell" && o.inputs.resource === "energy");
    assert.isDefined(eSell);
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(mh);
    assert.equal(mh!.inputs.fuel, 3000, "100e sale fuel (~2168) must stay at termPrimeFuel=3000, not 12000");
  });

  it("does not raise minHaul fuel to BOOST_FUEL + ENERGY_LOT for a passive offer:energy", () => {
    const market = makeMarket({
      credits: 100000,
      energyBids: [],
      energyAsks: [{ id: "e-ask", price: 160, amount: 1e6, range: 5 }]
    });
    const plan = planLabRoom({ energy: 10000 }, market);
    const eSell = plan.ops.find((o): o is OpOf<"sell"> => o.kind === "sell" && o.inputs.resource === "energy");
    const eOffer = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "energy");
    assert.isUndefined(eSell);
    assert.isDefined(eOffer);
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    if (mh) assert.isAtMost(mh.inputs.fuel, 3000, "passive offer:energy must not drain storage to 12000");
  });

  it("still primes minHaul to 12000 when terminal is empty and immediate sell:energy is profitable", () => {
    const market = makeMarket({
      credits: 0,
      energyBids: [{ id: "e-bid", price: 148, amount: 1e6, range: 10 }],
      energyAsks: []
    });
    const plan = planLabRoom({ energy: 0 }, market);
    const mh = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(mh, "minHaul must bring fuel so sell:energy can fire");
    assert.equal(mh!.inputs.fuel, 12000);
  });

  it("does not sell a raw mineral that has an active bid in the same room", () => {
    const market = makeMarket({
      credits: 12e6,
      energyBids: [{ id: "e-bid", price: 148, amount: 1e6, range: 10 }],
      bids: {
        H: [{ id: "h-bid-high", price: 1200, amount: 50000, range: 1 }],
        K: [{ id: "b-K", price: 80, amount: 50000, range: 5 }],
        U: [{ id: "b-U", price: 60, amount: 50000, range: 5 }],
        L: [{ id: "b-L", price: 16, amount: 50000, range: 5 }],
        Z: [{ id: "b-Z", price: 2, amount: 50000, range: 5 }]
      },
      asks: {
        H: [{ id: "a-H", price: 1050, amount: 50000, range: 5 }],
        K: [{ id: "a-K", price: 90, amount: 50000, range: 5 }],
        U: [{ id: "a-U", price: 70, amount: 50000, range: 5 }],
        L: [{ id: "a-L", price: 490, amount: 50000, range: 5 }],
        Z: [{ id: "a-Z", price: 5, amount: 50000, range: 5 }]
      }
    });
    const plan = planLabRoom({ energy: 10000, H: 1000, K: 2000, U: 2000, L: 2000, Z: 2000 }, market);
    const hBid = plan.ops.find((o): o is OpOf<"bid"> => o.kind === "bid" && o.inputs.resource === "H");
    const hSell = plan.ops.find((o): o is OpOf<"sell"> => o.kind === "sell" && o.inputs.resource === "H");
    const hOffer = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "H");
    assert.isDefined(hBid, "expected active bid for H");
    assert.isUndefined(hSell, "must not sell H while actively bidding to buy H");
    assert.isUndefined(hOffer, "must not offer H while actively bidding to buy H");
  });

  describe("a seller is patient while its store has room", () => {
    const offerOf = (stock: number, opts: { ask?: number; traded?: number } = {}): OpOf<"offer"> | undefined => {
      const market = makeMarket({
        credits: 10e6,
        bids: { X: [{ id: "b-X", price: 100, amount: 50000, range: 5 }] },
        asks: { X: [{ id: "a-X", price: opts.ask ?? 400, amount: 50000, range: 5 }] },
        traded: opts.traded === undefined ? {} : { X: opts.traded }
      });
      const { ops } = planLabRoom({ energy: 10000, X: stock }, market);
      return ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "X");
    };

    it("asks its usual price, after the fee, behind sellers who dump below it", () => {
      assert.closeTo(offerOf(10000)!.inputs.price, 650 / 0.95, 0.01);
    });

    it("undercuts them once its store is nearly full", () => {
      assert.closeTo(offerOf(45000)!.inputs.price, 399.999, 1e-6);
    });

    it("still takes the front of the queue where that pays more than usual", () => {
      assert.closeTo(offerOf(10000, { ask: 900 })!.inputs.price, 899.999, 1e-6);
    });

    it("posts nothing for a good that hardly trades", () => {
      assert.isUndefined(offerOf(10000, { traded: 3000 }));
      assert.isDefined(offerOf(10000, { traded: 430000 }));
    });
  });
});
