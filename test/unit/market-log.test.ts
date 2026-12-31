/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import {
  MARKET_DATA_START,
  MARKET_META_SEGMENT,
  MARKET_SEGMENT_MAX_BYTES,
  parseMarketLogSegments,
  recordMarketLog,
  resetMarketLogCache
} from "../../src/ops/marketLog";
import { assert } from "chai";
const C = require("@screeps/common/lib/constants");

function makeRawMemory(preloaded: Record<number, string> = {}) {
  const segments: Record<number, string | undefined> = { ...preloaded };
  const activated: number[][] = [];
  return {
    segments,
    activated,
    setActiveSegments: (ids: number[]) => {
      activated.push([...ids]);
    }
  };
}

function makeMarket(overrides: Partial<Record<string, any>> = {}) {
  return {
    credits: overrides.credits ?? 500000,
    orders: overrides.orders ?? {},
    incomingTransactions: overrides.incomingTransactions ?? [],
    outgoingTransactions: overrides.outgoingTransactions ?? [],
    getAllOrders: () => overrides.allOrders ?? [],
    getHistory: (res: string) => (overrides.history ?? {})[res] ?? []
  } as unknown as typeof Game.market;
}

describe("marketLog: RawMemory segment ring buffer", () => {
  const scope = global as any;
  const saved = { ORDER_BUY: scope.ORDER_BUY, ORDER_SELL: scope.ORDER_SELL };
  before(() => {
    scope.ORDER_BUY = C.ORDER_BUY;
    scope.ORDER_SELL = C.ORDER_SELL;
  });
  after(() => {
    scope.ORDER_BUY = saved.ORDER_BUY;
    scope.ORDER_SELL = saved.ORDER_SELL;
  });
  beforeEach(() => resetMarketLogCache());

  it("activates meta + head segment on first tick without writing before they load", () => {
    const rawMemory = makeRawMemory();
    const memory: { marketLog?: any } = {};
    const written = recordMarketLog({
      tick: 100,
      rawMemory,
      market: makeMarket(),
      memory,
      rooms: [{ name: "W0N0", termEnergy: 5000, storEnergy: 50000, termFree: 200000, storFree: 800000 }],
      allowSnap: true
    });
    assert.equal(written, 0);
    assert.deepEqual(rawMemory.activated, [[MARKET_META_SEGMENT, MARKET_DATA_START]]);
    assert.isUndefined(rawMemory.segments[MARKET_META_SEGMENT]);
  });

  it("records snapshots, fills, and order diffs once segments are loaded", () => {
    const rawMemory = makeRawMemory({ [MARKET_META_SEGMENT]: "", [MARKET_DATA_START]: "" });
    const memory: { marketLog?: any } = {};
    const rooms = [{ name: "W0N0", termEnergy: 5000, storEnergy: 50000, termFree: 200000, storFree: 800000 }];
    const map = { getRoomLinearDistance: () => 12 };
    const orders: Record<string, any> = {};
    const market = makeMarket({
      credits: 123456,
      orders,
      allOrders: [
        { id: "eb1", type: C.ORDER_BUY, resourceType: "energy", price: 140, amount: 10000, roomName: "W1N0" },
        { id: "ea1", type: C.ORDER_SELL, resourceType: "energy", price: 160, amount: 5000, roomName: "W2N0" },
        { id: "hb1", type: C.ORDER_BUY, resourceType: "H", price: 350, amount: 2000, roomName: "W3N0" }
      ],
      history: { energy: [{ avgPrice: 150 }], H: [{ avgPrice: 400 }] }
    });

    // Tick 100: seeds order cache and writes initial snapshot.
    const w1 = recordMarketLog({ tick: 100, rawMemory, market, map, memory, rooms, allowSnap: true });
    assert.equal(w1, 1);

    // Tick 101: new order + fill transaction.
    orders.my1 = { id: "my1", type: C.ORDER_SELL, resourceType: "energy", price: 155, remainingAmount: 10000, roomName: "W0N0", active: true };
    const market2 = makeMarket({
      credits: 123456,
      orders,
      outgoingTransactions: [
        { time: 100, from: "W0N0", to: "W4N0", resourceType: "energy", amount: 500, order: { price: 155 } }
      ]
    });
    const w2 = recordMarketLog({ tick: 101, rawMemory, market: market2, map, memory, rooms, allowSnap: true });
    assert.equal(w2, 2);

    const parsed = parseMarketLogSegments(rawMemory.segments);
    assert.equal(parsed.length, 3);
    const snap = parsed.find(r => r.k === "s") as any;
    const fill = parsed.find(r => r.k === "f") as any;
    const ord = parsed.find(r => r.k === "o") as any;
    assert.equal(snap.c, 123456);
    assert.deepEqual(snap.b.energy, [140, 12, 10000, 10000, 160, 12, 5000, 5000, 150]);
    assert.equal(fill.d, "out");
    assert.equal(fill.a, 500);
    assert.equal(fill.rng, 12);
    assert.equal(ord.act, "new");
    assert.equal(ord.ty, "s");
    assert.equal(ord.r, "energy");

    const meta = JSON.parse(rawMemory.segments[MARKET_META_SEGMENT]!);
    assert.deepEqual(meta.counts, { s: 1, f: 1, o: 1 });
  });

  it("measures order range as the terminal pays it, never wrapped around the map edge", () => {
    const WORLD = 202;
    const west = (room: string) => Number(/^W(\d+)/.exec(room)![1]);
    const map = {
      getRoomLinearDistance: (a: string, b: string, continuous?: boolean) => {
        const d = Math.abs(west(a) - west(b));
        return continuous ? Math.min(d, WORLD - d) : d;
      }
    };
    const rawMemory = makeRawMemory({ [MARKET_META_SEGMENT]: "", [MARKET_DATA_START]: "" });
    const memory: { marketLog?: any } = {};
    const rooms = [{ name: "W1S32", termEnergy: 5000, storEnergy: 50000, termFree: 200000, storFree: 800000 }];
    const market = makeMarket({
      allOrders: [{ id: "far", type: C.ORDER_BUY, resourceType: "energy", price: 140, amount: 10000, roomName: "W181S32" }]
    });
    recordMarketLog({ tick: 100, rawMemory, market, map, memory, rooms, allowSnap: true });
    const sold = makeMarket({
      outgoingTransactions: [
        { time: 100, from: "W1S32", to: "W181S32", resourceType: "energy", amount: 500, order: { price: 140 } }
      ]
    });
    recordMarketLog({ tick: 101, rawMemory, market: sold, map, memory, rooms, allowSnap: true });
    const parsed = parseMarketLogSegments(rawMemory.segments) as any[];
    assert.equal(parsed.find(r => r.k === "s").b.energy[1], 180);
    assert.equal(parsed.find(r => r.k === "f")?.rng, 180);
  });

  it("rotates cleanly to the next segment when current segment reaches max bytes", () => {
    const rawMemory = makeRawMemory({
      [MARKET_META_SEGMENT]: "",
      [MARKET_DATA_START]: "x".repeat(MARKET_SEGMENT_MAX_BYTES - 10)
    });
    const memory: { marketLog?: any } = {};
    const rooms = [{ name: "W0N0", termEnergy: 5000, storEnergy: 50000, termFree: 200000, storFree: 800000 }];
    const w1 = recordMarketLog({ tick: 200, rawMemory, market: makeMarket(), memory, rooms, allowSnap: true });
    assert.equal(w1, 0);
    assert.equal(memory.marketLog.head, MARKET_DATA_START + 1);
    assert.isTrue(memory.marketLog.pendingClear);

    // Next tick once segment 92 is loaded, the buffered snapshot flushes into segment 92.
    rawMemory.segments[MARKET_DATA_START + 1] = "stale-data";
    const w2 = recordMarketLog({ tick: 201, rawMemory, market: makeMarket(), memory, rooms, allowSnap: true });
    assert.equal(w2, 1);
    assert.isFalse(memory.marketLog.pendingClear);
    const parsed = parseMarketLogSegments({ [MARKET_DATA_START + 1]: rawMemory.segments[MARKET_DATA_START + 1] });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].k, "s");
    assert.equal(parsed[0].t, 200);
  });
});
