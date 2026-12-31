/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { shopFor } from "../../src/ops/trade";
import { buildNodeGraph } from "../../src/ops/nodes";
import type { Bid, Market, MyOrder } from "../../src/ops/worth";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

const BIDS: Record<string, Bid[]> = {
  energy: [{ id: "e0", price: 100, amount: 100000, range: 0 }],
  K: [{ id: "k0", price: 100, amount: 100000, range: 10 }],
  H: [{ id: "h0", price: 100, amount: 100000, range: 10 }]
};

const billOf = (bids: { price: number; amount: number }[]): number =>
  bids.reduce((sum, b) => sum + b.amount * b.price * 1.05, 0);

function makeMarket(
  credits: number,
  extra: { buyingRooms?: number; myOrders?: MyOrder[] } = {}
): Market & { buyingRooms?: number } {
  return {
    credits,
    usual: () => 100,
    bids: r => BIDS[r] ?? [],
    asks: () => [],
    ...extra
  };
}

describe("multi-room credit partitioning in shopFor and marketFor", () => {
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

  it("partitions BID_SHARE across buyingRooms so 6 rooms combined commit <= 25% of credits", () => {
    const credits = 1_200_000;
    const single = shopFor("KH", 5000, 24, {}, makeMarket(credits));
    const perRoom = shopFor("KH", 5000, 24, {}, makeMarket(credits, { buyingRooms: 6 }));
    assert.isAbove(billOf(single.bids), 0);
    assert.isAbove(billOf(perRoom.bids), 0);
    assert.isAtMost(billOf(perRoom.bids) * 6, credits * 0.25 + 1e-6);
    assert.isBelow(billOf(perRoom.bids), billOf(single.bids));
  });

  it("computes shopping.short and broke against shared available credits rather than roomCap", () => {
    const credits = 600_000;
    const res = shopFor("KH", 5000, 24, {}, makeMarket(credits, { buyingRooms: 6 }));
    assert.equal(res.short, 0);
    assert.isFalse(res.broke);
    assert.isAtMost(billOf(res.bids) * 6, credits * 0.25 + 1e-6);

    const trulyShort = shopFor("KH", 5000, 24, {}, makeMarket(50_000, { buyingRooms: 6 }));
    assert.isAbove(trulyShort.short, 0);
    assert.isTrue(trulyShort.broke);
  });

  it("subtracts active buy order commitments from available credits while ignoring sell/dead/inactive orders", () => {
    const orders: MyOrder[] = [
      { id: "b1", type: "buy", resourceType: "K", roomName: "W1N1", price: 100, remainingAmount: 1500, active: true },
      { id: "bDead", type: "buy", resourceType: "H", roomName: "W1N1", price: 100, remainingAmount: 0, active: false },
      { id: "bOff", type: "buy", resourceType: "H", roomName: "W1N1", price: 100, remainingAmount: 500, active: false },
      { id: "s1", type: "sell", resourceType: "O", roomName: "W1N1", price: 200, remainingAmount: 2000, active: true }
    ];
    const committed = 1500 * 100;
    const largeAvail = 600_000 - committed;
    const scaled = shopFor("KH", 5000, 24, {}, makeMarket(600_000, { myOrders: orders }));
    assert.isAbove(billOf(scaled.bids), 0);
    assert.isAtMost(billOf(scaled.bids), largeAvail * 0.25 + 1e-6);

    const floor = shopFor("KH", 5000, 24, {}, makeMarket(200_000, { myOrders: orders }));
    assert.isAtMost(billOf(floor.bids), 200_000 - committed + 1e-6);

    const exactAvail = shopFor("KH", 5000, 24, {}, makeMarket(155_000, { myOrders: orders }));
    assert.isBelow(exactAvail.short, 150_000 * 1.05, "should reflect 5,000 liquid credits without 5% double-count");
    const withOldFee = shopFor("KH", 5000, 24, {}, makeMarket(150_000, { myOrders: orders }));
    assert.isBelow(exactAvail.short, withOldFee.short);

    const exhausted = shopFor("KH", 5000, 24, {}, makeMarket(150_000, { myOrders: orders }));
    assert.isEmpty(exhausted.bids);
    assert.isTrue(exhausted.broke);
  });

  it("buildNodeGraph populates market.buyingRooms from owned terminal+lab rooms and market.myOrders", () => {
    const makeStore = (c: Record<string, number>) => ({
      ...c,
      getFreeCapacity: () => 50000,
      getUsedCapacity: (r?: string) => (r ? c[r] ?? 0 : Object.values(c).reduce((s, n) => s + n, 0))
    });
    const makeLabRoom = (name: string) => {
      const pos = (x: number, y: number) => ({ x, y, roomName: name });
      const sp = {
        id: `sp_${name}`,
        name: `Spawn_${name}`,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(25, 25),
        store: makeStore({ energy: 300 }),
        my: true,
        isActive: () => true
      };
      const term = {
        id: `term_${name}`,
        structureType: "terminal",
        pos: pos(27, 23),
        store: makeStore({ energy: 10000 }),
        my: true,
        isActive: () => true
      };
      const stor = {
        id: `stor_${name}`,
        structureType: "storage",
        pos: pos(25, 23),
        store: makeStore({ energy: 50000 }),
        my: true,
        isActive: () => true
      };
      const labs = [
        { id: `l1_${name}`, structureType: "lab", pos: pos(28, 23), store: makeStore({ energy: 2000 }), my: true, isActive: () => true },
        { id: `l2_${name}`, structureType: "lab", pos: pos(28, 25), store: makeStore({ energy: 2000 }), my: true, isActive: () => true },
        { id: `l3_${name}`, structureType: "lab", pos: pos(27, 24), store: makeStore({ energy: 2000 }), my: true, isActive: () => true }
      ];
      const mine = [sp, term, stor, ...labs];
      const ctrl = { id: `c_${name}`, pos: pos(20, 15), my: true, level: 7, progress: 0, progressTotal: 1 };
      return {
        name,
        controller: ctrl,
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        find: (t: number) => {
          if (t === constants.FIND_STRUCTURES || t === constants.FIND_MY_STRUCTURES) return mine;
          if (t === constants.FIND_MY_SPAWNS) return [sp];
          if (t === constants.FIND_SOURCES) return [{ id: `s_${name}`, pos: pos(15, 25), energy: 3000, energyCapacity: 3000 }];
          return [];
        },
        lookForAt: () => []
      };
    };
    const rA = makeLabRoom("W1N1");
    const rB = makeLabRoom("W1N2");
    const spA = rA.find(constants.FIND_MY_SPAWNS)[0];
    const spB = rB.find(constants.FIND_MY_SPAWNS)[0];
    const marketOrders: Record<string, any> = {
      o1: { id: "o1", type: "buy", resourceType: "K", roomName: "W1N1", price: 80, remainingAmount: 500, active: true }
    };
    setGlobal("Game", {
      time: 5001,
      rooms: { W1N1: rA, W1N2: rB },
      spawns: { [spA.name]: spA, [spB.name]: spB },
      gcl: { level: 2, progress: 0, progressTotal: 1 },
      creeps: {},
      cpu: { getUsed: () => 0, limit: 100, tickLimit: 500, bucket: 10000 },
      market: {
        credits: 100000,
        orders: marketOrders,
        getAllOrders: () => [],
        getHistory: () => []
      },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
        describeExits: () => ({}),
        getRoomLinearDistance: () => 1,
        getRoomStatus: () => ({ status: "normal", timestamp: null }),
        findRoute: () => []
      }
    });
    setGlobal("Memory", { opsRooms: {}, opsWorld: {}, opsPlans: {}, creeps: {} });
    setGlobal("PathFinder", {
      CostMatrix: class {
        public d = new Uint8Array(2500);
        public set(x: number, y: number, v: number) {
          this.d[y * 50 + x] = v;
        }
        public get(x: number, y: number) {
          return this.d[y * 50 + x];
        }
      },
      search: () => ({ path: [], incomplete: true })
    });
    const graph = buildNodeGraph(rA as any, { atOnce: true });
    const mkt = graph.market as (Market & { buyingRooms?: number }) | undefined;
    assert.equal(mkt?.buyingRooms, 2);
    assert.lengthOf(mkt?.myOrders ?? [], 1);
    assert.equal(mkt?.myOrders?.[0].id, "o1");
    assert.equal(mkt?.myOrders?.[0].remainingAmount, 500);
  });
});
