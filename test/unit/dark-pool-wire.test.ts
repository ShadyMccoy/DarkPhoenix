/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  DEFAULT_DONOR_CEILING,
  DEFAULT_DONOR_RESERVE_FLOOR,
  DEFAULT_FOCUS_DRIP_WEIGHT,
  DEFAULT_GROWTH_DRIP_WEIGHT,
  DEFAULT_OVERDRAFT_FLOOR,
  OpsCreditMemory,
  applyDarkPoolSend,
  defaultRoomCreditPolicy,
  readCreditLedger,
  settleCreditLedger,
  writeCreditLedger
} from "../../src/ops/darkPool";
import { bestRawOfferBuy, shopFor } from "../../src/ops/trade";
import type { Bid, Market } from "../../src/ops/worth";
import type { Home } from "../../src/ops/planner";
import type { NodeGraph, Op, OpPlan } from "../../src/ops/types";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

const sumBalances = (ledger: { accounts: Record<string, { balance: number }> }): number =>
  Object.values(ledger.accounts).reduce((s, a) => s + a.balance, 0);

function makeStore(data: Record<string, number>, cap = 300000): any {
  const store: Record<string, any> = { ...data };
  store.getUsedCapacity = () =>
    Object.keys(data).reduce((sum, k) => sum + (typeof store[k] === "number" ? store[k] : 0), 0);
  store.getFreeCapacity = () => Math.max(0, cap - store.getUsedCapacity());
  store.getCapacity = () => cap;
  return store;
}

function makeHome(
  roomName: string,
  opts: {
    rcl?: number;
    terminal?: Record<string, number>;
    storage?: Record<string, number>;
    cooldown?: number;
    sendResult?: ScreepsReturnCode;
    focus?: string;
    ops?: Op[];
    creeps?: any[];
    labs?: { mineralType?: string; store: Record<string, number> }[];
    market?: Market;
  } = {}
): { home: Home; sent: [ResourceConstant, number, string][]; desk: any } {
  const rcl = opts.rcl ?? 7;
  const sent: [ResourceConstant, number, string][] = [];
  const termData: Record<string, number> = { ...(opts.terminal ?? {}) };
  const storData: Record<string, number> = { ...(opts.storage ?? {}) };
  const desk: any = {
    id: `t:${roomName}`,
    room: { name: roomName },
    cooldown: opts.cooldown ?? 0,
    store: makeStore(termData, 300000),
    send: (resource: ResourceConstant, amount: number, destination: string): ScreepsReturnCode => {
      const res = opts.sendResult ?? OK;
      if (res === OK) {
        sent.push([resource, amount, destination]);
        desk.store[resource] = (desk.store[resource] ?? 0) - amount;
        desk.cooldown = 10;
      }
      return res;
    }
  };
  const storageObj: any = {
    id: `s:${roomName}`,
    structureType: STRUCTURE_STORAGE,
    store: makeStore(storData, 1000000)
  };
  const termNode: any = {
    id: `term:${roomName}`,
    kind: "terminal",
    room: roomName,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: termData.energy ?? 0,
    terminal: desk
  };
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 24,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: storData.energy ?? 0,
    stores: [storageObj]
  };
  const labs = opts.labs ?? [];
  const labNode: any =
    labs.length > 0
      ? {
          id: `lab:${roomName}`,
          kind: "lab",
          room: roomName,
          x: 26,
          y: 25,
          spots: 8,
          edges: {},
          bufferedEnergy: 0,
          labs,
          terminal: desk
        }
      : null;
  const nodes: Record<string, any> = {
    [termNode.id]: termNode,
    [spawnNode.id]: spawnNode
  };
  if (labNode) nodes[labNode.id] = labNode;
  const graph: NodeGraph = {
    roomName,
    tick: 100,
    rooms: {
      [roomName]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 100000,
        energyAvailable: 300,
        energyCapacityAvailable: 5600,
        creeps: opts.creeps ?? []
      }
    },
    nodes,
    spawnNode,
    terminalNode: termNode,
    labNode,
    sourceNodes: [],
    controllerNode: null,
    openSites: [],
    raids: {},
    ...(opts.focus ? { focus: opts.focus } : {}),
    ...(opts.market ? { market: opts.market } : {})
  } as any;
  const plan: OpPlan = {
    room: roomName,
    tick: 100,
    ops: opts.ops ?? [],
    expectedCpEt: 0
  } as any;
  return { home: { graph, plan, idle: [] }, sent, desk };
}

function workCreep(job: string, workCount: number): any {
  return {
    name: `c_${job}_${workCount}`,
    spawning: false,
    memory: { job },
    body: Array.from({ length: workCount }, () => ({ type: WORK, hits: 100 }))
  };
}

function emptyLabs(count: number): { store: Record<string, number> }[] {
  return Array.from({ length: count }, () => ({ store: {} }));
}

function loadMain(): any {
  const g = globalThis as any;
  const prevCreep = g.Creep;
  const prevPos = g.RoomPosition;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move(): ScreepsReturnCode {
        return OK;
      }
      public moveTo(): ScreepsReturnCode {
        return OK;
      }
    };
  }
  if (g.RoomPosition === undefined) {
    g.RoomPosition = class MockPos {
      public constructor(public x: number, public y: number, public roomName: string) {}
    };
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("../../src/ops/main");
  } finally {
    if (prevCreep === undefined) delete g.Creep;
    else g.Creep = prevCreep;
    if (prevPos === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevPos;
  }
}

function makeMarket(
  usualPrices: Record<string, number>,
  bids: Record<string, Bid[]> = {},
  asks: Record<string, Bid[]> = {},
  credits = 500000
): Market {
  return {
    credits,
    usual: r => usualPrices[r] ?? null,
    bids: r => bids[r] ?? [],
    asks: r => asks[r] ?? []
  };
}

describe("dark-pool-wire: runtime ledger, settlement, atomic execution, and trade budget seam", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("conserves credits strictly across external fills, unattributed fees, sweeps, drips, and same-tick idempotency", () => {
    const host: { opsCredits?: OpsCreditMemory } = {};
    const rooms = ["W1N1", "W1N2", "W1N3"];
    const policies = {
      W1N1: defaultRoomCreditPolicy(8, false, true),
      W1N2: defaultRoomCreditPolicy(6, true, true),
      W1N3: defaultRoomCreditPolicy(6, false, true)
    };
    assert.equal(policies.W1N1.floor, DEFAULT_DONOR_RESERVE_FLOOR);
    assert.equal(policies.W1N1.ceiling, DEFAULT_DONOR_CEILING);
    assert.equal(policies.W1N1.dripWeight, 0);
    assert.equal(policies.W1N2.floor, DEFAULT_OVERDRAFT_FLOOR);
    assert.equal(policies.W1N2.dripWeight, DEFAULT_FOCUS_DRIP_WEIGHT);
    assert.equal(policies.W1N3.floor, DEFAULT_OVERDRAFT_FLOOR);
    assert.equal(policies.W1N3.dripWeight, DEFAULT_GROWTH_DRIP_WEIGHT);

    const totalW = DEFAULT_FOCUS_DRIP_WEIGHT + DEFAULT_GROWTH_DRIP_WEIGHT;
    const focusShare = DEFAULT_FOCUS_DRIP_WEIGHT / totalW;
    const growthShare = DEFAULT_GROWTH_DRIP_WEIGHT / totalW;
    let ledger = settleCreditLedger(undefined, { credits: 1_000_000 }, rooms, 10, policies);
    writeCreditLedger(host, ledger);
    assert.closeTo(readCreditLedger(host)!.treasury + sumBalances(ledger), 1_000_000, 1e-6);
    assert.closeTo(ledger.accounts.W1N2.balance, 1_000_000 * focusShare, 1e-6);
    assert.closeTo(ledger.accounts.W1N3.balance, 1_000_000 * growthShare, 1e-6);
    assert.equal(ledger.accounts.W1N1.balance, 0);

    // Tick 11: W1N1 sells 600k externally (exceeds 500k ceiling -> 100k sweeps to treasury; 10k unattributed fee leaves 90k to drip).
    // W1N3 buys 40k externally.
    const gameCreditsT11 = 1_000_000 + 600_000 - 40_000 - 10_000;
    const marketT11 = {
      credits: gameCreditsT11,
      outgoingTransactions: [
        { time: 10, from: "W1N1", to: "E5N5", resourceType: "energy", amount: 6000, order: { price: 100 } },
        { time: 9, from: "W1N1", to: "E5N5", resourceType: "energy", amount: 9999, order: { price: 100 } }
      ],
      incomingTransactions: [
        { time: 10, from: "E5N5", to: "W1N3", resourceType: "H", amount: 100, order: { price: 400 } }
      ]
    };
    ledger = settleCreditLedger(readCreditLedger(host), marketT11, rooms, 11, policies);
    assert.closeTo(ledger.treasury + sumBalances(ledger), gameCreditsT11, 1e-6);
    assert.equal(ledger.accounts.W1N1.balance, DEFAULT_DONOR_CEILING);
    assert.closeTo(ledger.accounts.W1N2.balance, 1_000_000 * focusShare + 90_000 * focusShare, 1e-6);
    assert.closeTo(ledger.accounts.W1N3.balance, 1_000_000 * growthShare - 40_000 + 90_000 * growthShare, 1e-6);

    // Calling again on the same tick 11 must be idempotent (no double-booking of tick 10 transactions).
    const repeat = settleCreditLedger(ledger, marketT11, rooms, 11, policies);
    assert.closeTo(repeat.treasury + sumBalances(repeat), gameCreditsT11, 1e-6);
    assert.closeTo(repeat.accounts.W1N1.balance, ledger.accounts.W1N1.balance, 1e-6);
    assert.closeTo(repeat.accounts.W1N2.balance, ledger.accounts.W1N2.balance, 1e-6);
    assert.closeTo(repeat.accounts.W1N3.balance, ledger.accounts.W1N3.balance, 1e-6);

    // Zero-sum internal dark-pool send preserves conservation exactly.
    const afterSend = applyDarkPoolSend(repeat, { fromRoom: "W1N1", toRoom: "W1N2", creditAmount: 50_000 });
    assert.closeTo(afterSend.treasury + sumBalances(afterSend), gameCreditsT11, 1e-6);
    assert.equal(afterSend.accounts.W1N1.balance, repeat.accounts.W1N1.balance + 50_000);
    assert.equal(afterSend.accounts.W1N2.balance, repeat.accounts.W1N2.balance - 50_000);
  });

  it("keeps treasury non-negative in settleCreditLedger after unattributed order-creation fees without sweeps", () => {
    const rooms = ["W1N1", "W1N2"];
    const policies = {
      W1N1: defaultRoomCreditPolicy(6, false, true),
      W1N2: defaultRoomCreditPolicy(6, false, true)
    };
    const t10 = settleCreditLedger(undefined, { credits: 100_000 }, rooms, 10, policies);
    assert.equal(t10.treasury, 0);
    const t11 = settleCreditLedger(t10, { credits: 100_000 - 8_873 }, rooms, 11, policies);
    assert.equal(t11.treasury, 0, "unattributed fee must not leave treasury negative");
    assert.closeTo(t11.treasury + sumBalances(t11), 91_127, 1e-6);
  });

  it("executes dark-pool sends in runMineralSharing, keeps Memory.opsCredits conserved, and ignores failed sends", () => {
    const donor = makeHome("W0N0", {
      rcl: 8,
      terminal: { energy: 50000, GH: 3000 },
      storage: { energy: 250000 }
    });
    const receiver = makeHome("W1N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: { energy: 10000 },
      storage: { energy: 200000 },
      creeps: [workCreep("upgrade:ctrl:W1N0", 12)]
    });
    const mem: any = {};
    setGlobal("Memory", mem);
    setGlobal("Game", {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {
        W0N0: { name: "W0N0", controller: { my: true, level: 8 }, terminal: donor.desk },
        W1N0: { name: "W1N0", controller: { my: true, level: 6 }, terminal: receiver.desk }
      },
      market: {
        credits: 200_000,
        orders: {},
        incomingTransactions: [],
        outgoingTransactions: [],
        getHistory: () => [],
        getAllOrders: () => [],
        calcTransactionCost: (amt: number, a: string, b: string) =>
          Math.ceil(amt * (1 - Math.exp(-Math.abs(Number(a[1]) - Number(b[1])) / 30)))
      },
      map: {
        getRoomLinearDistance: (a: string, b: string) => Math.abs(Number(a[1]) - Number(b[1]))
      }
    });

    const main = loadMain();
    const sent = main.runMineralSharing([donor.home, receiver.home]);
    assert.isAtLeast(sent.length, 1);
    const ghSend = sent.find((s: any) => s.resource === "GH");
    assert.isOk(ghSend);
    assert.equal(ghSend.fromRoom, "W0N0");
    assert.equal(ghSend.toRoom, "W1N0");
    assert.equal(ghSend.amount, 360);

    const ledger: OpsCreditMemory = mem.opsCredits;
    assert.isOk(ledger);
    assert.closeTo(ledger.treasury + sumBalances(ledger), 200_000, 1e-6);
    assert.isAbove(ledger.accounts.W0N0.balance, 0, "donor earned internal credits for GH send");
    assert.isBelow(ledger.accounts.W1N0.balance, 200_000, "receiver paid internal credits for GH send");

    const budgets = main.getDarkPoolExternalBudgets();
    assert.isOk(budgets);
    assert.closeTo(budgets.W0N0 + budgets.W1N0, 200_000, 1e-6);
    assert.equal(budgets.W0N0, 0, "RCL 8 donor below +500k reserve floor gets 0 external buy budget");
    assert.closeTo(budgets.W1N0, 200_000, 1e-6, "RCL 6 climbing room gets liquid external buy budget");

    // Failed terminal.send must NOT move credits in Memory.opsCredits.
    const failingDonor = makeHome("W0N0", {
      rcl: 8,
      terminal: { energy: 50000, GH: 3000 },
      storage: { energy: 250000 },
      sendResult: ERR_TIRED
    });
    const freshReceiver = makeHome("W1N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: { energy: 10000 },
      storage: { energy: 200000 },
      creeps: [workCreep("upgrade:ctrl:W1N0", 12)]
    });
    const memFail: any = {};
    setGlobal("Memory", memFail);
    (globalThis as any).Game.time = 101;
    const failedSent = main.runMineralSharing([failingDonor.home, freshReceiver.home]);
    assert.deepEqual(failedSent, []);
    assert.equal(memFail.opsCredits.accounts.W0N0.balance, 0);
    assert.closeTo(memFail.opsCredits.treasury + sumBalances(memFail.opsCredits), 200_000, 1e-6);
  });

  it("clears surplus GH and energy without ping-ponging across consecutive ticks", () => {
    const donor = makeHome("W0N0", {
      rcl: 8,
      terminal: { energy: 80000, GH: 1500 },
      storage: { energy: 250000 }
    });
    const receiver = makeHome("W1N0", {
      rcl: 6,
      labs: emptyLabs(3),
      terminal: { energy: 5000 },
      storage: { energy: 5000 },
      creeps: [workCreep("upgrade:ctrl:W1N0", 12)]
    });
    const mem: any = {};
    setGlobal("Memory", mem);
    setGlobal("Game", {
      time: 200,
      cpu: { getUsed: () => 0 },
      rooms: {
        W0N0: { name: "W0N0", controller: { my: true, level: 8 }, terminal: donor.desk },
        W1N0: { name: "W1N0", controller: { my: true, level: 6 }, terminal: receiver.desk }
      },
      market: {
        credits: 500_000,
        orders: {},
        incomingTransactions: [],
        outgoingTransactions: [],
        getHistory: () => [],
        getAllOrders: () => [],
        calcTransactionCost: (amt: number, a: string, b: string) =>
          Math.ceil(amt * (1 - Math.exp(-Math.abs(Number(a[1]) - Number(b[1])) / 30)))
      },
      map: {
        getRoomLinearDistance: (a: string, b: string) => Math.abs(Number(a[1]) - Number(b[1]))
      }
    });

    const main = loadMain();
    const tick1 = main.runMineralSharing([donor.home, receiver.home]);
    assert.lengthOf(tick1, 1);
    assert.equal(tick1[0].fromRoom, "W0N0");
    assert.equal(tick1[0].toRoom, "W1N0");
    const firstSentRes = tick1[0].resource;
    const firstSentAmt = tick1[0].amount;
    assert.isAbove(firstSentAmt, 0);

    // Move delivered goods into receiver store and clear cooldowns for next tick.
    receiver.desk.store[firstSentRes] = (receiver.desk.store[firstSentRes] ?? 0) + firstSentAmt;
    donor.desk.cooldown = 0;
    receiver.desk.cooldown = 0;
    (globalThis as any).Game.time = 211;
    const tick2 = main.runMineralSharing([donor.home, receiver.home]);
    const reversed = tick2.find(
      (s: any) => s.fromRoom === "W1N0" && s.toRoom === "W0N0" && s.resource === firstSentRes
    );
    assert.isUndefined(reversed, `must not ping-pong ${firstSentRes} back from W1N0 to W0N0`);
    assert.closeTo(mem.opsCredits.treasury + sumBalances(mem.opsCredits), 500_000, 1e-6);
  });

  it("honors optional market.roomBudget in shopFor and bestRawOfferBuy while preserving buyingRooms fallback", () => {
    const bids: Record<string, Bid[]> = {
      energy: [{ id: "e1", price: 100, amount: 1e6, range: 5 }],
      H: [{ id: "h1", price: 375, amount: 50000, range: 5 }],
      K: [{ id: "k1", price: 80, amount: 50000, range: 5 }],
      U: [{ id: "u1", price: 60, amount: 50000, range: 5 }],
      L: [{ id: "l1", price: 16, amount: 50000, range: 5 }],
      Z: [{ id: "z1", price: 2, amount: 50000, range: 5 }]
    };
    const asks: Record<string, Bid[]> = {
      H: [{ id: "ha", price: 350, amount: 5000, range: 2 }],
      K: [{ id: "ka", price: 90, amount: 5000, range: 2 }],
      U: [{ id: "ua", price: 70, amount: 5000, range: 2 }],
      L: [{ id: "la", price: 25, amount: 5000, range: 2 }],
      Z: [{ id: "za", price: 5, amount: 5000, range: 2 }]
    };
    const usual = { energy: 100, H: 400, K: 85, U: 65, L: 20, Z: 4 };
    const flatMarket: Market & { buyingRooms?: number } = {
      ...makeMarket(usual, bids, asks, 1_000_000),
      buyingRooms: 4
    };
    const focusedMarket: Market & { buyingRooms?: number; roomBudget?: number } = {
      ...flatMarket,
      roomBudget: 900_000
    };
    const starvedMarket: Market & { buyingRooms?: number; roomBudget?: number } = {
      ...flatMarket,
      roomBudget: 0
    };

    const flatShop = shopFor("GH", 2000, 24.33, {}, flatMarket);
    const focusShop = shopFor("GH", 2000, 24.33, {}, focusedMarket);
    const starvedShop = shopFor("GH", 2000, 24.33, {}, starvedMarket);
    const flatBidCost = flatShop.bids.reduce((s, b) => s + b.amount * b.price, 0);
    const focusBidCost = focusShop.bids.reduce((s, b) => s + b.amount * b.price, 0);
    assert.isAbove(focusBidCost, flatBidCost, "focused roomBudget expands bids beyond 1/buyingRooms");
    assert.isEmpty(starvedShop.bids, "0 roomBudget suppresses new bids");

    const focusOffer = bestRawOfferBuy(focusShop, "GH", focusedMarket, {}, 3000, () => true, 1000);
    const starvedOffer = bestRawOfferBuy(focusShop, "GH", starvedMarket, {}, 3000, () => true, 1000);
    assert.isNotNull(focusOffer);
    assert.isNull(starvedOffer, "0 roomBudget suppresses taking raw offers");
  });
});
