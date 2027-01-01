/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph } from "../../src/ops/types";
import { OpOf } from "../../src/ops/contract";
import { Bid, Market, MyOrder, ORE_CAP } from "../../src/ops/worth";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const HOME = "W1N1";
const SK = "W0N1";

const makeStore = (contents: Record<string, number>, cap: number): any => {
  const used = Object.values(contents).reduce((s, n) => s + n, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getCapacity: () => cap,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used)
  };
};

const makeMarket = (opts: {
  usual?: Record<string, number | null>;
  traded?: Record<string, number | null>;
  bids?: Record<string, Bid[]>;
  asks?: Record<string, Bid[]>;
  credits?: number;
  myOrders?: MyOrder[];
}): Market => ({
  usual: (r: string) => (opts.usual && r in opts.usual ? opts.usual[r] : r === "energy" ? 100 : r === "X" ? 900 : null),
  traded: (r: string) => (opts.traded && r in opts.traded ? opts.traded[r] : 500_000),
  bids: (r: string) => opts.bids?.[r] ?? [],
  asks: (r: string) => opts.asks?.[r] ?? [],
  credits: opts.credits ?? 1_000_000,
  myOrders: opts.myOrders ?? []
});

function makeSkGraph(opts: {
  storage?: Record<string, number>;
  terminal?: Record<string, number>;
  market: Market;
  storageCap?: number;
  termCap?: number;
  withRemoteMineral?: boolean;
  withSources?: number;
  labCount?: number;
  creeps?: any[];
}): NodeGraph {
  const storage = makeStore(opts.storage ?? { energy: 100_000 }, opts.storageCap ?? 1_000_000);
  const terminal = makeStore(opts.terminal ?? { energy: 50_000 }, opts.termCap ?? 300_000);
  const edge = (to: string, dist: number) => ({ to, dist, steps: dist });
  const spawnNode: any = {
    id: `spawn:${HOME}`,
    kind: "spawn",
    room: HOME,
    x: 25,
    y: 25,
    bufferedEnergy: opts.storage?.energy ?? 100_000,
    edges: {
      [`ctrl:${HOME}`]: edge(`ctrl:${HOME}`, 5),
      [`src:${HOME}:0`]: edge(`src:${HOME}:0`, 10),
      [`term:${HOME}`]: edge(`term:${HOME}`, 2)
    },
    spawns: [
      { id: "sp1", name: "Spawn1", pos: { x: 25, y: 25, roomName: HOME }, store: makeStore({ energy: 300 }, 300) },
      { id: "sp2", name: "Spawn2", pos: { x: 23, y: 25, roomName: HOME }, store: makeStore({ energy: 300 }, 300) }
    ],
    walks: {
      sp1: {
        [`spawn:${HOME}`]: 0,
        [`term:${HOME}`]: 2,
        [`ctrl:${HOME}`]: 5,
        [`src:${HOME}:0`]: 10,
        [`min:${SK}:0`]: 32
      }
    },
    stores: [{ id: "stor1", structureType: C.STRUCTURE_STORAGE, pos: { x: 25, y: 23, roomName: HOME }, store: storage }],
    filler: true
  };
  const termNode: any = {
    id: `term:${HOME}`,
    kind: "terminal",
    room: HOME,
    x: 25,
    y: 21,
    bufferedEnergy: 0,
    edges: { [`spawn:${HOME}`]: edge(`spawn:${HOME}`, 2) },
    terminal: { id: "term1", structureType: C.STRUCTURE_TERMINAL, pos: { x: 25, y: 21, roomName: HOME }, store: terminal }
  };
  const ctrlNode: any = {
    id: `ctrl:${HOME}`,
    kind: "controller",
    room: HOME,
    x: 25,
    y: 10,
    bufferedEnergy: 0,
    edges: { [`spawn:${HOME}`]: edge(`spawn:${HOME}`, 5) },
    controller: { id: "c1", level: 8, my: true, ticksToDowngrade: 20_000, progress: 0, progressTotal: 1_000_000 }
  };
  const homeSrc: any = {
    id: `src:${HOME}:0`,
    kind: "source",
    room: HOME,
    x: 15,
    y: 25,
    bufferedEnergy: 100,
    spots: 2,
    sourceCapEt: 10,
    edges: { [`spawn:${HOME}`]: edge(`spawn:${HOME}`, 10) },
    source: { id: "s1", energy: 3000, energyCapacity: 3000 }
  };
  const skMin: any = {
    id: `min:${SK}:0`,
    kind: "mineral",
    room: SK,
    x: 28,
    y: 25,
    spots: 2,
    bufferedMineral: 0,
    edges: { [`term:${HOME}`]: edge(`term:${HOME}`, 30), [`spawn:${HOME}`]: edge(`spawn:${HOME}`, 32) },
    mineral: { id: "m1", mineralType: "X", density: 3, mineralAmount: 50_000 },
    extractor: { id: "e1", cooldown: 0 }
  };
  const nodes: Record<string, any> = {
    [spawnNode.id]: spawnNode,
    [termNode.id]: termNode,
    [ctrlNode.id]: ctrlNode,
    [homeSrc.id]: homeSrc
  };
  if (opts.withRemoteMineral !== false) {
    nodes[skMin.id] = skMin;
    spawnNode.edges[skMin.id] = edge(skMin.id, 32);
    termNode.edges[skMin.id] = edge(skMin.id, 30);
  }
  const sourceNodes = [homeSrc];
  const srcCount = opts.withSources ?? 3;
  for (let i = 0; i < srcCount; i++) {
    const s: any = {
      id: `src:${SK}:${i}`,
      kind: "source",
      room: SK,
      x: 30 + i,
      y: 20,
      bufferedEnergy: 0,
      spots: 2,
      sourceCapEt: 4000 / 300,
      edges: { [`spawn:${HOME}`]: edge(`spawn:${HOME}`, 35) },
      source: { id: `sks${i}`, energy: 4000, energyCapacity: 4000 }
    };
    nodes[s.id] = s;
    spawnNode.edges[s.id] = edge(s.id, 35);
    sourceNodes.push(s);
  }
  const labs = Array.from({ length: opts.labCount ?? 0 }, (_, i) => ({
    id: `lab${i}`,
    pos: { x: 20 + i, y: 20, roomName: HOME },
    store: makeStore({}, 5000),
    mineralType: undefined,
    cooldown: 0
  }));
  const labNode =
    labs.length > 0
      ? {
          id: `lab:${HOME}`,
          kind: "lab",
          room: HOME,
          x: 20,
          y: 20,
          edges: { [`term:${HOME}`]: edge(`term:${HOME}`, 5), [`spawn:${HOME}`]: edge(`spawn:${HOME}`, 5) },
          labs
        }
      : undefined;
  if (labNode) nodes[labNode.id] = labNode;

  return {
    tick: 1000,
    roomName: HOME,
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes,
    relayNodes: [],
    mineralNode: null,
    terminalNode: termNode,
    labNode: labNode ?? null,
    remoteMinerals: opts.withRemoteMineral === false ? [] : [skMin],
    hasStorage: true,
    built: { extension: 60, spawn: 3, storage: 1, terminal: 1, tower: 6 },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    openSites: [],
    sitesById: {},
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: [],
    dens: {
      [SK]: {
        sources: srcCount,
        lap: 120,
        walk: 30,
        mineralLairs: ["ml1"],
        mineralLap: 140
      }
    },
    market: opts.market,
    miningRoomOf: Object.fromEntries(sourceNodes.map(s => [s.id, HOME])),
    rooms: {
      [HOME]: {
        creeps: opts.creeps ?? [
          {
            id: "h1",
            name: "hunter1",
            spawning: false,
            ticksToLive: 1000,
            memory: { job: `hunt:${SK}` },
            pos: { x: 25, y: 25, roomName: SK },
            room: { name: SK },
            body: Array(19)
              .fill({ type: "attack", hits: 100 })
              .concat(Array(6).fill({ type: "heal", hits: 100 }))
              .concat(Array(25).fill({ type: "move", hits: 100 })),
            store: makeStore({}, 0),
            getActiveBodyparts: (t: string) => (t === "attack" ? 19 : t === "heal" ? 6 : t === "move" ? 25 : 0)
          },
          {
            id: "m1c",
            name: "miner1",
            spawning: false,
            ticksToLive: 1000,
            memory: { job: `mine:src:${HOME}:0` },
            pos: { x: 15, y: 25, roomName: HOME },
            room: { name: HOME },
            body: Array(5).fill({ type: "work", hits: 100 }).concat(Array(3).fill({ type: "move", hits: 100 })),
            store: makeStore({}, 0),
            getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 3 : 0)
          },
          {
            id: "h1c",
            name: "hauler1",
            spawning: false,
            ticksToLive: 1000,
            memory: { job: `haul:src:${HOME}:0->spawn:${HOME}` },
            pos: { x: 20, y: 25, roomName: HOME },
            room: { name: HOME },
            body: Array(5).fill({ type: "carry", hits: 100 }).concat(Array(3).fill({ type: "move", hits: 100 })),
            store: makeStore({}, 250),
            getActiveBodyparts: (t: string) => (t === "carry" ? 5 : t === "move" ? 3 : 0)
          }
        ],
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        rcl: 8
      }
    }
  };
}

describe("ORE_CAP active-offer deduction and thin surplus resale alignment", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(C)) setGlobal(k, v);
    setGlobal("Game", {
      time: 1000,
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => ({ get: () => 0 }) },
      rooms: {}
    });
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("keeps SK planMineralFor and skMineralPays active at ORE_CAP when liquid stock is committed to an active sell offer", () => {
    const market = makeMarket({
      usual: { energy: 100, X: 900 },
      traded: { X: 500_000 },
      myOrders: [
        {
          id: "ordX",
          type: "sell",
          resourceType: "X",
          roomName: HOME,
          price: 900,
          remainingAmount: 5000,
          active: true
        }
      ]
    });
    const plan = planRoom(
      makeSkGraph({
        storage: { energy: 100_000, X: ORE_CAP - 5000 },
        terminal: { energy: 50_000, X: 5000 },
        market
      })
    );
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === SK);
    const mine = plan.ops.find((o): o is OpOf<"mineMineral"> => o.kind === "mineMineral");
    assert.isDefined(hunt);
    assert.equal(hunt!.inputs.lairs, 4, "expected 4-lair hunt while 5k of 50k liquid X is offered");
    assert.isDefined(mine, "expected SK mineMineral while uncommitted liquid X is 45k < 50k");
  });

  it("caps active sell offer deduction at terminal stock so stale/oversized offers never create phantom headroom", () => {
    const staleOffer: MyOrder[] = [
      {
        id: "ordXstale",
        type: "sell",
        resourceType: "X",
        roomName: HOME,
        price: 900,
        remainingAmount: 10_000,
        active: true
      }
    ];
    const market = makeMarket({
      usual: { energy: 100, X: 900 },
      traded: { X: 500_000 },
      myOrders: staleOffer
    });
    const planNoTerm = planRoom(
      makeSkGraph({
        storage: { energy: 100_000, X: ORE_CAP },
        terminal: { energy: 50_000 },
        market
      })
    );
    const planSmallTerm = planRoom(
      makeSkGraph({
        storage: { energy: 100_000, X: ORE_CAP },
        terminal: { energy: 50_000, X: 500 },
        market
      })
    );
    for (const [label, plan] of [
      ["terminal=0", planNoTerm],
      ["terminal=500", planSmallTerm]
    ] as const) {
      const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === SK);
      const mine = plan.ops.find((o): o is OpOf<"mineMineral"> => o.kind === "mineMineral");
      assert.equal(hunt?.inputs.lairs, 3, `${label}: oversized offer must not reopen 4th lair`);
      assert.isUndefined(mine, `${label}: oversized offer must not reopen mineMineral`);
    }
  });

  it("ignores inactive, buy, wrong-room, and wrong-resource orders when deducting ORE_CAP", () => {
    const orders: MyOrder[] = [
      { id: "o1", type: "sell", resourceType: "X", roomName: HOME, price: 900, remainingAmount: 5000, active: false },
      { id: "o2", type: "buy", resourceType: "X", roomName: HOME, price: 900, remainingAmount: 5000, active: true },
      { id: "o3", type: "sell", resourceType: "X", roomName: "W9N9", price: 900, remainingAmount: 5000, active: true },
      { id: "o4", type: "sell", resourceType: "H", roomName: HOME, price: 900, remainingAmount: 5000, active: true }
    ];
    const market = makeMarket({
      usual: { energy: 100, X: 900 },
      traded: { X: 500_000 },
      myOrders: orders
    });
    const plan = planRoom(
      makeSkGraph({
        storage: { energy: 100_000, X: ORE_CAP - 5000 },
        terminal: { energy: 50_000, X: 5000 },
        market
      })
    );
    const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === SK);
    const mine = plan.ops.find((o): o is OpOf<"mineMineral"> => o.kind === "mineMineral");
    assert.equal(hunt?.inputs.lairs, 3);
    assert.isUndefined(mine);
  });

  it("stops thin or unsold SK mineral at ORE_CAP even with an active sell offer", () => {
    const thinMarket = makeMarket({
      usual: { energy: 100, X: 900 },
      traded: { X: 5_000 },
      myOrders: [
        { id: "ordX", type: "sell", resourceType: "X", roomName: HOME, price: 900, remainingAmount: 5000, active: true }
      ]
    });
    const unsoldMarket = makeMarket({
      usual: { energy: 100, X: 900 },
      traded: { X: 500_000 },
      myOrders: []
    });
    for (const [label, market] of [
      ["thin", thinMarket],
      ["unsold", unsoldMarket]
    ] as const) {
      const plan = planRoom(
        makeSkGraph({
          storage: { energy: 100_000, X: ORE_CAP - 5000 },
          terminal: { energy: 50_000, X: 5000 },
          market
        })
      );
      const hunt = plan.ops.find((o): o is OpOf<"hunt"> => o.kind === "hunt" && o.inputs.room === SK);
      const mine = plan.ops.find((o): o is OpOf<"mineMineral"> => o.kind === "mineMineral");
      assert.equal(hunt?.inputs.lairs, 3, `${label}: expected 3-lair hunt at ORE_CAP`);
      assert.isUndefined(mine, `${label}: expected no mineMineral at ORE_CAP`);
    }
  });

  it("sells and hauls thin surplus with a live net-positive bid even when usualWorth is zero", () => {
    const market = makeMarket({
      usual: { energy: 100, GH: null },
      traded: { GH: 3_000 },
      bids: { GH: [{ id: "bGH", price: 500, amount: 500, range: 5 }] }
    });
    const sellPlan = planRoom(
      makeSkGraph({
        storage: { energy: 100_000 },
        terminal: { energy: 50_000, GH: 500 },
        market,
        withRemoteMineral: false,
        withSources: 0
      })
    );
    const sell = sellPlan.ops.find((o): o is OpOf<"sell"> => o.kind === "sell" && o.inputs.resource === "GH");
    assert.isDefined(sell, "expected planSale to sell thin GH into live net-positive bid");
    assert.equal(sell!.inputs.orderId, "bGH");

    const haulPlan = planRoom(
      makeSkGraph({
        storage: { energy: 100_000, GH: 500 },
        terminal: { energy: 50_000 },
        market,
        withRemoteMineral: false,
        withSources: 0
      })
    );
    const minHaul = haulPlan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isDefined(minHaul, "expected wouldSell to trigger minHaul for thin GH with a live bid");
    assert.include(minHaul!.inputs.resources, "GH");
  });

  it("skips thin surplus with sparse usual price and no live bids in both planSale and wouldSell", () => {
    const noBidMarket = makeMarket({
      usual: { energy: 100, GH: 2800 },
      traded: { GH: 3_000 },
      bids: { GH: [] },
      asks: { GH: [{ id: "aGH", price: 3000, amount: 1000, range: 5 }] }
    });
    const plan = planRoom(
      makeSkGraph({
        storage: { energy: 100_000, GH: 1000 },
        terminal: { energy: 50_000, GH: 500 },
        market: noBidMarket,
        withRemoteMineral: false,
        withSources: 0
      })
    );
    assert.isUndefined(plan.ops.find(o => o.kind === "sell" && o.inputs.resource === "GH"));
    assert.isUndefined(plan.ops.find(o => o.kind === "offer" && o.inputs.resource === "GH"));
    const minHaul = plan.ops.find((o): o is OpOf<"minHaul"> => o.kind === "minHaul");
    assert.isUndefined(minHaul, "expected no minHaul for thin GH with zero live bids");
  });

  it("keeps liquid surplus with usualWorth > 0 and no live bids eligible for passive sell offers", () => {
    const liquidMarket = makeMarket({
      usual: { energy: 100, H: 500 },
      traded: { H: 500_000 },
      bids: { H: [] },
      asks: { H: [{ id: "aH", price: 520, amount: 10_000, range: 5 }] }
    });
    const plan = planRoom(
      makeSkGraph({
        storage: { energy: 100_000 },
        terminal: { energy: 50_000, H: 5000 },
        market: liquidMarket,
        withRemoteMineral: false,
        withSources: 0
      })
    );
    const offer = plan.ops.find((o): o is OpOf<"offer"> => o.kind === "offer" && o.inputs.resource === "H");
    assert.isDefined(offer, "expected liquid H with usualWorth > 0 and no bids to remain eligible for offer:");
  });
});
