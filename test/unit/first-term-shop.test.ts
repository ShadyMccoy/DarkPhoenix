/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import type { Inputs, OpOf } from "../../src/ops/contract";
import { runBuying } from "../../src/ops/defs/buy";
import { runOffering } from "../../src/ops/defs/offer";
import { planRoom } from "../../src/ops/planner";
import { bestBoostPlan, shopForBoost, upgraderUses } from "../../src/ops/trade";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { Bid, Market } from "../../src/ops/worth";

const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const BOOST_FUEL = 2000;
const BASE_USUAL: Record<string, number> = {
  energy: 145,
  H: 420,
  K: 85,
  U: 65,
  L: 250,
  Z: 15,
  O: 255,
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

function makeTerminalNode(energy: number, room = ROOM): WorldNode {
  return {
    id: `term:${room}`,
    room,
    kind: "terminal",
    x: 25,
    y: 25,
    terminal: {
      cooldown: 0,
      store: makeStore({ energy }, 300000)
    }
  } as unknown as WorldNode;
}

function makeMarket(opts: {
  credits?: number;
  myOrders?: any[];
  energyBids?: Bid[];
  energyAsks?: Bid[];
  bids?: Record<string, Bid[]>;
  asks?: Record<string, Bid[]>;
}): Market {
  return {
    credits: opts.credits ?? 1_000_000,
    myOrders: opts.myOrders ?? [],
    usual: r => BASE_USUAL[r] ?? null,
    bids: r => {
      if (r === "energy") return opts.energyBids ?? [{ id: "e-bid", price: 95, amount: 1e6, range: 3 }];
      if (opts.bids && r in opts.bids) return opts.bids[r];
      const defaults: Record<string, number> = { H: 375, K: 80, U: 60, L: 16, Z: 10, O: 260, X: 600 };
      const p = defaults[r];
      return p === undefined ? [] : [{ id: `b-${r}`, price: p, amount: 50000, range: 5 }];
    },
    asks: r => {
      if (r === "energy") return opts.energyAsks ?? [{ id: "e-ask", price: 145, amount: 50000, range: 5 }];
      if (opts.asks && r in opts.asks) return opts.asks[r];
      const defaults: Record<string, number> = { H: 490, K: 90, U: 70, L: 490, Z: 20, O: 250, X: 700 };
      const p = defaults[r];
      return p === undefined ? [] : [{ id: `a-${r}`, price: p, amount: 50000, range: 5 }];
    }
  };
}

function planFirstTermRoom(opts: {
  termStore: Record<string, number>;
  market: Market;
  mineral?: { type: ResourceConstant; amount: number; extractor: boolean; density?: number } | null;
  bank?: number;
  priorOps?: OpPlan["ops"];
}): OpPlan {
  const rcl = 6;
  const budget = 2300;
  const bank = opts.bank ?? 50000;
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
    store: makeStore(opts.termStore, 300000),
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
    bufferedEnergy: opts.termStore.energy ?? 0,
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

  const mineralNode: WorldNode | null = opts.mineral
    ? ({
        id: `min:${ROOM}`,
        kind: "mineral",
        room: ROOM,
        x: 34,
        y: 19,
        spots: 3,
        mineralType: opts.mineral.type,
        mineral: {
          id: "min_obj",
          mineralType: opts.mineral.type,
          mineralAmount: opts.mineral.amount,
          density: opts.mineral.density ?? C.DENSITY_MODERATE,
          pos: { x: 34, y: 19, roomName: ROOM }
        },
        extractor: opts.mineral.extractor ? { id: "ext_obj", cooldown: 0 } : undefined,
        bufferedMineral: 0,
        piles: [],
        stores: [],
        walks: {},
        edges: {
          [spawnNode.id]: { dist: 8, steps: 8, roaded: false, tiles: 0 },
          [terminalNode.id]: { dist: 10, steps: 10, roaded: false, tiles: 0 }
        }
      } as unknown as WorldNode)
    : null;

  spawnNode.walks = {
    s1: {
      [spawnNode.id]: 1,
      [terminalNode.id]: 2,
      [labNode.id]: 3,
      [sourceNode.id]: 10,
      [controllerNode.id]: 13,
      ...(mineralNode ? { [mineralNode.id]: 8 } : {})
    }
  };
  spawnNode.edges = {
    [sourceNode.id]: { dist: 10, steps: 10, roaded: true, tiles: 0 },
    [terminalNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 3, steps: 3, roaded: false, tiles: 0 },
    [controllerNode.id]: { dist: 13, steps: 13, roaded: false, tiles: 0 },
    ...(mineralNode ? { [mineralNode.id]: { dist: 8, steps: 8, roaded: false, tiles: 0 } } : {})
  };
  terminalNode.edges = {
    [spawnNode.id]: { dist: 2, steps: 2, roaded: false, tiles: 0 },
    [labNode.id]: { dist: 1, steps: 1, roaded: false, tiles: 0 },
    ...(mineralNode ? { [mineralNode.id]: { dist: 10, steps: 10, roaded: false, tiles: 0 } } : {})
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

  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [controllerNode.id]: controllerNode,
    [terminalNode.id]: terminalNode,
    [labNode.id]: labNode,
    [sourceNode.id]: sourceNode
  };
  if (mineralNode) nodes[mineralNode.id] = mineralNode;

  const graph: NodeGraph = {
    tick: 1000,
    roomName: ROOM,
    rooms: { [ROOM]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps: [miner, hauler] } },
    spawnNode,
    controllerNode,
    terminalNode,
    labNode,
    mineralNode,
    sourceNodes: [sourceNode],
    miningRoomOf: { [sourceNode.id]: ROOM },
    controllerNodes: [controllerNode],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes,
    built: {
      extension: 40,
      storage: 1,
      terminal: 1,
      lab: 3,
      tower: 2,
      container: 2,
      link: 0,
      extractor: opts.mineral?.extractor ? 1 : 0
    },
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
    market: opts.market
  } as unknown as NodeGraph;

  return planRoom(graph, opts.priorOps ? ({ tick: 975, ops: opts.priorOps, chains: [] } as OpPlan) : undefined);
}

describe("first-term-shop: BOOST_FUEL protection and home mineral cover", () => {
  let restore: () => void;
  before(() => {
    restore = installConstants();
  });
  after(() => restore());

  it("runBuying never lets floating-point Math.ceil overshoot leaveEnergy", () => {
    const deals: { id: string; amount: number; room: string }[] = [];
    const market = {
      credits: 1_000_000,
      getOrderById: () => ({ id: "ord1", type: C.ORDER_SELL, price: 10, amount: 5000 }),
      deal: (id: string, amount: number, room: string) => {
        deals.push({ id, amount, room });
        return C.OK;
      }
    } as unknown as typeof Game.market;

    const buy: Inputs["buy"] = {
      terminalNodeId: `term:${ROOM}`,
      resource: "O",
      orderId: "ord1",
      price: 10,
      amount: 5000,
      shipEach: 0.07,
      leaveEnergy: BOOST_FUEL
    };
    const rep = runBuying(makeTerminalNode(BOOST_FUEL + 77), buy, market);
    assert.lengthOf(deals, 1);
    assert.isAtMost(
      Math.ceil(deals[0].amount * buy.shipEach),
      77,
      `lot=${deals[0].amount} with shipEach=${buy.shipEach} overshoots spareEnergy=77`
    );
    assert.strictEqual(rep?.gave[0].amount, deals[0].amount);
  });

  it("runOffering cancels open energy ORDER_SELL when terminal energy <= BOOST_FUEL", () => {
    const calls: any[] = [];
    const orders = {
      e1: { id: "e1", type: C.ORDER_SELL, resourceType: "energy", roomName: ROOM, price: 145, remainingAmount: 50 }
    };
    const market = {
      credits: 10000,
      orders,
      outgoingTransactions: [],
      createOrder: (params: any) => calls.push({ fn: "createOrder", params }),
      changeOrderPrice: (id: string, price: number) => calls.push({ fn: "changeOrderPrice", id, price }),
      extendOrder: (id: string, amount: number) => calls.push({ fn: "extendOrder", id, amount }),
      cancelOrder: (id: string) => calls.push({ fn: "cancelOrder", id })
    } as unknown as typeof Game.market;

    runOffering(
      makeTerminalNode(BOOST_FUEL),
      { terminalNodeId: `term:${ROOM}`, resource: "energy", price: 145, amount: 100, rate: 1, planned: 990 },
      market,
      1000
    );
    assert.deepEqual(calls, [{ fn: "cancelOrder", id: "e1" }]);

    calls.length = 0;
    runOffering(
      makeTerminalNode(BOOST_FUEL - 50),
      { terminalNodeId: `term:${ROOM}`, resource: "energy", price: 0, amount: 0, rate: 0, planned: 1000 },
      market,
      1000
    );
    assert.deepEqual(calls, [{ fn: "cancelOrder", id: "e1" }]);

    calls.length = 0;
    const emptyMarket = { ...market, orders: {} } as unknown as typeof Game.market;
    runOffering(
      makeTerminalNode(BOOST_FUEL),
      { terminalNodeId: `term:${ROOM}`, resource: "energy", price: 145, amount: 500, rate: 1, planned: 1000 },
      emptyMarket,
      1000
    );
    assert.deepEqual(calls, []);
  });

  it("planRoom emits an energy offer cancel op when terminal energy <= BOOST_FUEL and an energy ORDER_SELL is open", () => {
    const market = makeMarket({
      credits: 5000,
      energyBids: [],
      myOrders: [
        {
          id: "openE",
          type: C.ORDER_SELL,
          resourceType: "energy",
          roomName: ROOM,
          price: 144.999,
          remainingAmount: 50,
          active: true
        }
      ]
    });
    const plan = planFirstTermRoom({ termStore: { energy: BOOST_FUEL }, market });
    const eOffer = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "energy");
    assert.isDefined(eOffer, "expected cancel offer op for open energy ORDER_SELL at <= BOOST_FUEL");
    assert.strictEqual(eOffer!.inputs.amount, 0);
  });

  it("does not bid or buy the home room's own raw mineral when a standing extractor covers the need", () => {
    const market = makeMarket({ credits: 1_000_000 });
    const withExt = planFirstTermRoom({
      termStore: { energy: 3000 },
      market,
      mineral: { type: "Z", amount: 50000, extractor: true }
    });
    const zBidWith = withExt.ops.find((o): o is OpOf<"bid"> => o.kind === "bid" && o.inputs.resource === "Z");
    const zBuyWith = withExt.ops.find((o): o is OpOf<"buy"> => o.kind === "buy" && o.inputs.resource === "Z");
    const hBidWith = withExt.ops.find((o): o is OpOf<"bid"> => o.kind === "bid" && o.inputs.resource === "H");
    const zMineWith = withExt.ops.find((o): o is OpOf<"mineMineral"> => o.kind === "mineMineral");
    assert.isDefined(hBidWith, "expected H bid when room only extracts Z");
    assert.isUndefined(zBidWith, "must not bid for home mineral Z covered by standing extractor");
    assert.isUndefined(zBuyWith, "must not buy home mineral Z covered by standing extractor");
    assert.isDefined(zMineWith, "must plan mineMineral for Z when skipping Z bids");

    const withoutExt = planFirstTermRoom({
      termStore: { energy: 3000 },
      market,
      mineral: { type: "Z", amount: 50000, extractor: false }
    });
    const zBidWithout = withoutExt.ops.find((o): o is OpOf<"bid"> => o.kind === "bid" && o.inputs.resource === "Z");
    assert.isDefined(zBidWithout, "must still bid for Z when there is no standing extractor");

    const scarce = planFirstTermRoom({
      termStore: { energy: 3000 },
      market,
      mineral: { type: "Z", amount: 200, extractor: true }
    });
    const zBidScarce = scarce.ops.find((o): o is OpOf<"bid"> => o.kind === "bid" && o.inputs.resource === "Z");
    assert.isDefined(zBidScarce, "must bid for Z shortfall when deposit is smaller than need");
    assert.isBelow(zBidScarce!.inputs.amount, zBidWithout!.inputs.amount);
  });

  it("keeps GH on 3 labs while shared intermediates or partial GH accumulate, and advances once GH is stocked", () => {
    const market = makeMarket({ credits: 1_000_000 });
    const midIntermediates = { Z: 2872, K: 479, L: 854, U: 854, H: 1413, UL: 235, ZK: 640, G: 280, O: 624 };
    assert.strictEqual(
      shopForBoost(3, upgraderUses(17, midIntermediates), midIntermediates, market)?.target,
      "GH"
    );
    assert.strictEqual(bestBoostPlan(3, { upgraderWork: 17 }, midIntermediates, midIntermediates, market).best?.target, "GH");

    const partialGH = { GH: 405, UL: 200, ZK: 200 };
    assert.strictEqual(shopForBoost(3, upgraderUses(17, partialGH), partialGH, market)?.target, "GH");
    assert.strictEqual(bestBoostPlan(3, { upgraderWork: 17 }, partialGH, partialGH, market).best?.target, "GH");

    const fullGH = { GH: 1020 };
    assert.strictEqual(shopForBoost(3, upgraderUses(17, fullGH), fullGH, market)?.target, "GH2O");
    assert.strictEqual(bestBoostPlan(3, { upgraderWork: 17 }, fullGH, fullGH, market).best?.target, "GH2O");

    const givenGH2O = { GH2O: 600 };
    assert.strictEqual(shopForBoost(3, upgraderUses(10, givenGH2O), givenGH2O, market)?.target, "XGH2O");
    assert.strictEqual(bestBoostPlan(3, { upgraderWork: 10 }, givenGH2O, givenGH2O, market).best?.target, "XGH2O");
  });
});
