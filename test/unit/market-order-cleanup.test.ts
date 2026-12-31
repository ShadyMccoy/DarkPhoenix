/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { runBidding } from "../../src/ops/defs/bid";
import { runOffering } from "../../src/ops/defs/offer";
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

function makeMarket(orders: Record<string, any>, credits = 100000) {
  const calls: any[] = [];
  return {
    calls,
    market: {
      credits,
      orders,
      incomingTransactions: [],
      outgoingTransactions: [],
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
      },
      cancelOrder: (id: string) => {
        calls.push({ fn: "cancelOrder", id });
        return C.OK;
      }
    } as unknown as typeof Game.market
  };
}

describe("market order cleanup (bid & offer)", () => {
  const scope = global as any;
  const savedOrderBuy = scope.ORDER_BUY;
  const savedOrderSell = scope.ORDER_SELL;
  const savedMaxOrders = scope.MARKET_MAX_ORDERS;
  const savedGame = scope.Game;

  before(() => {
    scope.ORDER_BUY = C.ORDER_BUY;
    scope.ORDER_SELL = C.ORDER_SELL;
    scope.MARKET_MAX_ORDERS = C.MARKET_MAX_ORDERS;
    scope.Game = { ...(savedGame ?? {}), cpu: { getUsed: () => 0 } };
  });

  after(() => {
    scope.ORDER_BUY = savedOrderBuy;
    scope.ORDER_SELL = savedOrderSell;
    scope.MARKET_MAX_ORDERS = savedMaxOrders;
    scope.Game = savedGame;
  });

  it("runBidding cancels dead remainingAmount===0 orders in the same room and leaves live orders alone", () => {
    const { market, calls } = makeMarket({
      deadH: {
        id: "deadH",
        type: C.ORDER_BUY,
        resourceType: "H",
        roomName: "W0N0",
        price: 300,
        remainingAmount: 0,
        active: false
      },
      liveK: {
        id: "liveK",
        type: C.ORDER_BUY,
        resourceType: "K",
        roomName: "W0N0",
        price: 80,
        remainingAmount: 500,
        active: true
      },
      deadOtherRoom: {
        id: "deadOtherRoom",
        type: C.ORDER_BUY,
        resourceType: "L",
        roomName: "W1N0",
        price: 20,
        remainingAmount: 0,
        active: false
      }
    });
    runBidding(
      makeNode("W0N0"),
      { terminalNodeId: "terminal:W0N0", resource: "Z", price: 3.5, amount: 500, rate: 1, planned: 10 },
      market,
      10
    );
    assert.deepEqual(calls, [
      { fn: "cancelOrder", id: "deadH" },
      {
        fn: "createOrder",
        params: { type: C.ORDER_BUY, resourceType: "Z", price: 3.5, totalAmount: 500, roomName: "W0N0" }
      }
    ]);
  });

  it("runBidding picks the active/largest matching order and cancels dead duplicates instead of creating a new order", () => {
    const { market, calls } = makeMarket({
      dupDead: {
        id: "dupDead",
        type: C.ORDER_BUY,
        resourceType: "U",
        roomName: "W0N0",
        price: 55,
        remainingAmount: 0,
        active: false
      },
      dupLive: {
        id: "dupLive",
        type: C.ORDER_BUY,
        resourceType: "U",
        roomName: "W0N0",
        price: 60,
        remainingAmount: 400,
        active: true
      }
    });
    runBidding(
      makeNode("W0N0"),
      { terminalNodeId: "terminal:W0N0", resource: "U", price: 60, amount: 400, rate: 1, planned: 20 },
      market,
      20
    );
    assert.deepEqual(calls, [{ fn: "cancelOrder", id: "dupDead" }]);
  });

  it("runOffering cancels dead same-room orders and reuses live matching order without duplicating", () => {
    const { market, calls } = makeMarket({
      deadSellO: {
        id: "deadSellO",
        type: C.ORDER_SELL,
        resourceType: "O",
        roomName: "W0N0",
        price: 300,
        remainingAmount: 0,
        active: false
      },
      deadBuyZ: {
        id: "deadBuyZ",
        type: C.ORDER_BUY,
        resourceType: "Z",
        roomName: "W0N0",
        price: 3.5,
        remainingAmount: 0,
        active: false
      },
      liveSellH: {
        id: "liveSellH",
        type: C.ORDER_SELL,
        resourceType: "H",
        roomName: "W0N0",
        price: 480,
        remainingAmount: 500,
        active: true
      }
    });
    runOffering(
      makeNode("W0N0"),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 480, amount: 500, rate: 1, planned: 30 },
      market,
      30
    );
    assert.deepEqual(calls, [
      { fn: "cancelOrder", id: "deadSellO" },
      { fn: "cancelOrder", id: "deadBuyZ" }
    ]);
  });

  it("prunes dead orders across other rooms when total orders approach MARKET_MAX_ORDERS", () => {
    const orders: Record<string, any> = {};
    for (let i = 0; i < C.MARKET_MAX_ORDERS - 10; i++) {
      orders[`live_${i}`] = {
        id: `live_${i}`,
        type: C.ORDER_BUY,
        resourceType: "K",
        roomName: `W${i}N0`,
        price: 80,
        remainingAmount: 100,
        active: true
      };
    }
    orders.deadOther = {
      id: "deadOther",
      type: C.ORDER_SELL,
      resourceType: "O",
      roomName: "W99N99",
      price: 300,
      remainingAmount: 0,
      active: false
    };
    const { market, calls } = makeMarket(orders);
    runBidding(
      makeNode("W0N1"),
      { terminalNodeId: "terminal:W0N1", resource: "H", price: 350, amount: 500, rate: 1, planned: 50 },
      market,
      50
    );
    assert.deepEqual(calls, [
      { fn: "cancelOrder", id: "deadOther" },
      {
        fn: "createOrder",
        params: { type: C.ORDER_BUY, resourceType: "H", price: 350, totalAmount: 500, roomName: "W0N1" }
      }
    ]);
  });

  it("runOffering cancels a dead matching order when credits cannot cover extending it", () => {
    const { market, calls } = makeMarket(
      {
        deadSellH: {
          id: "deadSellH",
          type: C.ORDER_SELL,
          resourceType: "H",
          roomName: "W0N0",
          price: 10,
          remainingAmount: 0,
          active: false
        }
      },
      10
    );
    runOffering(
      makeNode("W0N0"),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 10, amount: 1000, rate: 1, planned: 40 },
      market,
      40
    );
    assert.deepEqual(calls, [{ fn: "cancelOrder", id: "deadSellH" }]);
  });

  it("does not touch orders when tick !== planned", () => {
    const { market, calls } = makeMarket({
      deadH: {
        id: "deadH",
        type: C.ORDER_BUY,
        resourceType: "H",
        roomName: "W0N0",
        price: 300,
        remainingAmount: 0,
        active: false
      }
    });
    runBidding(
      makeNode("W0N0"),
      { terminalNodeId: "terminal:W0N0", resource: "Z", price: 3.5, amount: 500, rate: 1, planned: 10 },
      market,
      11
    );
    runOffering(
      makeNode("W0N0"),
      { terminalNodeId: "terminal:W0N0", resource: "H", price: 480, amount: 500, rate: 1, planned: 10 },
      market,
      11
    );
    assert.deepEqual(calls, []);
  });
});
