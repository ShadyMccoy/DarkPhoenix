/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { OFFER_DEADBAND, runOffering } from "../../src/ops/defs/offer";
import type { WorldNode } from "../../src/ops/types";
import { assert } from "chai";
const C = require("@screeps/common/lib/constants");

function makeNode(room = "W0N0"): WorldNode {
  return {
    id: `terminal:${room}`,
    kind: "terminal",
    room,
    pos: { x: 25, y: 25, roomName: room },
    terminal: { store: { energy: 10000 } }
  } as unknown as WorldNode;
}

function makeMarket(overrides: Partial<Record<string, any>> = {}) {
  const calls: any[] = [];
  const orders: Record<string, any> = overrides.orders ?? {};
  return {
    calls,
    market: {
      credits: overrides.credits ?? 100000,
      orders,
      outgoingTransactions: overrides.outgoingTransactions ?? [],
      createOrder: (params: any) => {
        calls.push({ fn: "createOrder", params });
        return C.OK;
      },
      changeOrderPrice: (id: string, price: number) => {
        calls.push({ fn: "changeOrderPrice", id, price });
        return C.OK;
      },
      extendOrder: (id: string, amount: number) => {
        calls.push({ fn: "extendOrder", id, amount });
        return C.OK;
      }
    } as unknown as typeof Game.market
  };
}

describe("offer op: runOffering", () => {
  const scope = global as any;
  const savedOrderSell = scope.ORDER_SELL;
  const savedGame = scope.Game;
  before(() => {
    scope.ORDER_SELL = C.ORDER_SELL;
    scope.Game = { ...(savedGame ?? {}), cpu: { getUsed: () => 0 } };
  });
  after(() => {
    scope.ORDER_SELL = savedOrderSell;
    scope.Game = savedGame;
  });

  it("creates an ORDER_SELL when none exists and credits cover the 5% fee", () => {
    const { market, calls } = makeMarket({ credits: 1000 });
    const res = runOffering(
      makeNode(),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 10, amount: 1000, rate: 1, planned: 50 },
      market,
      50
    );
    assert.deepEqual(calls, [
      {
        fn: "createOrder",
        params: { type: C.ORDER_SELL, resourceType: "H", price: 10, totalAmount: 1000, roomName: "W0N0" }
      }
    ]);
    assert.equal(res!.gave[0].amount, 0);
  });

  it("skips creating an order when credits cannot cover the upfront fee", () => {
    const { market, calls } = makeMarket({ credits: 499 });
    runOffering(
      makeNode(),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 10, amount: 1000, rate: 1, planned: 50 },
      market,
      50
    );
    assert.deepEqual(calls, []);
  });

  it("holds price inside the deadband, reprices outside it, and extends by >= MIN_LOT", () => {
    const existing = {
      o1: { id: "o1", type: C.ORDER_SELL, resourceType: "H", roomName: "W0N0", price: 100, remainingAmount: 500 }
    };
    const within = makeMarket({ orders: existing, credits: 50000 });
    runOffering(
      makeNode(),
      {
        terminalNodeId: "terminal:W0N0",
        resource: "H",
        price: 100 * (1 + OFFER_DEADBAND * 0.8),
        amount: 550,
        rate: 1,
        planned: 10
      },
      within.market,
      10
    );
    assert.deepEqual(within.calls, []);

    const down = makeMarket({ orders: existing, credits: 0 });
    runOffering(
      makeNode(),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 90, amount: 500, rate: 1, planned: 10 },
      down.market,
      10
    );
    assert.deepEqual(down.calls, [{ fn: "changeOrderPrice", id: "o1", price: 90 }]);

    const upAndExtend = makeMarket({ orders: existing, credits: 50000 });
    runOffering(
      makeNode(),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 110, amount: 1000, rate: 1, planned: 10 },
      upAndExtend.market,
      10
    );
    assert.deepEqual(upAndExtend.calls, [
      { fn: "changeOrderPrice", id: "o1", price: 110 },
      { fn: "extendOrder", id: "o1", amount: 500 }
    ]);
  });

  it("reports net credits earned from previous tick outgoing order transactions", () => {
    const { market, calls } = makeMarket({
      outgoingTransactions: [
        { time: 99, from: "W0N0", resourceType: "energy", amount: 1000, order: { price: 150 } },
        { time: 98, from: "W0N0", resourceType: "energy", amount: 500, order: { price: 150 } }
      ]
    });
    const res = runOffering(
      makeNode(),
      { terminalNodeId: "terminal:W0N0", resource: "energy", price: 150, amount: 1000, rate: 1, planned: 90 },
      market,
      100
    );
    assert.deepEqual(calls, []);
    assert.closeTo(res!.gave[0].amount, 1000 * 150 * 0.95, 1e-6);
  });
});
