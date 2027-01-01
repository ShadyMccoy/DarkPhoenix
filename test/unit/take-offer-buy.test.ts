import { assert } from "chai";
import type { Inputs, RunContext } from "../../src/ops/contract";
import { PLAN_INTERVAL, DEAL_CPU } from "../../src/ops/defs/shared";
import { buyOp, runBuying } from "../../src/ops/defs/buy";
import { BODILESS, OP_TYPES, makeOp, typeOf } from "../../src/ops/kinds";
import { bestRawOfferBuy, shopFor } from "../../src/ops/trade";
import { MIN_LOT, Market, shipShare } from "../../src/ops/worth";
import type { NodeGraph, WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

const RAW_BOOST = new Set(["H", "O", "U", "L", "K", "Z", "X"]);

function makeTerminalNode(energy: number, cooldown = 0, freeCap = 300000): WorldNode {
  const store = {
    [RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => freeCap
  };
  return {
    id: "term:W0N0",
    room: "W0N0",
    kind: "terminal",
    x: 25,
    y: 25,
    terminal: {
      cooldown,
      store
    }
  } as unknown as WorldNode;
}

function makeMarketMock(opts: {
  order?: { id: string; type?: string; price: number; amount: number } | null;
  credits?: number;
  dealResult?: number;
}) {
  const deals: { id: string; amount: number; room: string }[] = [];
  const market = {
    credits: opts.credits ?? 1_000_000,
    getOrderById: (id: string) => (opts.order && opts.order.id === id ? opts.order : null),
    deal: (id: string, amount: number, room: string) => {
      deals.push({ id, amount, room });
      return opts.dealResult ?? OK;
    }
  } as unknown as typeof Game.market;
  return { market, deals };
}

function makeTradeMarket(overrides: Partial<Market> & { buyingRooms?: number }): Market & { buyingRooms?: number } {
  const bids: Record<string, { id: string; price: number; amount: number; range: number }[]> = {
    energy: [{ id: "e1", price: 100, amount: 1e6, range: 10 }],
    H: [{ id: "bH", price: 375, amount: 50000, range: 5 }],
    K: [{ id: "bK", price: 80, amount: 50000, range: 5 }],
    U: [{ id: "bU", price: 60, amount: 50000, range: 5 }],
    L: [{ id: "bL", price: 16, amount: 50000, range: 5 }],
    Z: [{ id: "bZ", price: 2, amount: 50000, range: 5 }],
    O: [{ id: "bO", price: 300, amount: 50000, range: 5 }],
    X: [{ id: "bX", price: 600, amount: 50000, range: 5 }]
  };
  const asks: Record<string, { id: string; price: number; amount: number; range: number }[]> = {
    H: [{ id: "aH", price: 490, amount: 50000, range: 5 }],
    K: [{ id: "aK", price: 90, amount: 50000, range: 5 }],
    U: [{ id: "aU", price: 70, amount: 50000, range: 5 }],
    L: [{ id: "aL", price: 490, amount: 50000, range: 5 }],
    Z: [{ id: "aZ", price: 5, amount: 50000, range: 5 }],
    O: [{ id: "aO", price: 250, amount: 50000, range: 5 }],
    X: [{ id: "aX", price: 700, amount: 50000, range: 5 }]
  };
  const usual: Record<string, number> = {
    energy: 150,
    H: 430,
    K: 85,
    U: 65,
    L: 250,
    Z: 3.5,
    O: 275,
    X: 650
  };
  return {
    usual: r => usual[r] ?? null,
    bids: r => bids[r] ?? [],
    asks: r => asks[r] ?? [],
    credits: 12_000_000,
    myOrders: [],
    ...overrides
  };
}

describe("take-offer buy op and trade helper", () => {
  describe("buyOp contract and score", () => {
    it("is bound in OP_TYPES and BODILESS with mineral boundary traits", () => {
      assert.strictEqual(OP_TYPES.buy, buyOp);
      assert.strictEqual(buyOp.actor, "structure");
      assert.deepEqual(buyOp.traits, { domain: "mineral", boundary: true });
      assert.include(BODILESS, "buy");
      assert.strictEqual(typeOf("buy"), buyOp);
    });

    it("computes id and score with credits and shipping energy", () => {
      const inputs: Inputs["buy"] = {
        terminalNodeId: "term:W0N0",
        resource: "O",
        orderId: "ord1",
        price: 250,
        amount: 1000,
        shipEach: 0.15,
        leaveEnergy: 2000
      };
      const op = makeOp("buy", "W0N0", inputs, { priority: 50, replaceLead: 0 });
      assert.strictEqual(op.id, "buy:O->ord1");
      assert.deepEqual(op.score.gives, [{ good: "mineral", at: "term:W0N0", rate: 1000 / PLAN_INTERVAL }]);
      assert.deepEqual(op.score.takes, [
        { good: "credits", at: "term:W0N0", rate: (1000 * 250) / PLAN_INTERVAL },
        { good: "energy", at: "term:W0N0", rate: (1000 * 0.15) / PLAN_INTERVAL }
      ]);
      assert.strictEqual(op.score.cpuPerBody, DEAL_CPU / PLAN_INTERVAL);
      assert.strictEqual(op.score.energyEt, 0);
      assert.strictEqual(op.score.spawnPartsEt, 0);

      const zeroShip = buyOp.score({ ...inputs, shipEach: 0 });
      assert.deepEqual(zeroShip.takes, [{ good: "credits", at: "term:W0N0", rate: (1000 * 250) / PLAN_INTERVAL }]);
    });
  });

  describe("runBuying", () => {
    it("accepts a matching sell offer and reports mineral amount and cpu", () => {
      const prevGame = (global as unknown as { Game?: unknown }).Game;
      const { market, deals } = makeMarketMock({
        order: { id: "ordO", type: ORDER_SELL, price: 240, amount: 800 },
        credits: 500_000
      });
      (global as unknown as { Game?: unknown }).Game = {
        cpu: { getUsed: () => 1.5 },
        market
      };
      try {
        const node = makeTerminalNode(5000);
        const ctx: RunContext = {
          graph: { tick: 10, roomName: "W0N0", nodes: { [node.id]: node } } as unknown as NodeGraph,
          sacs: [],
          onStation: new Map()
        };
        const rep = buyOp.run(ctx, {
          terminalNodeId: node.id,
          resource: "O",
          orderId: "ordO",
          price: 250,
          amount: 1000,
          shipEach: 0.15,
          leaveEnergy: 2000
        });
        assert.deepEqual(deals, [{ id: "ordO", amount: 800, room: "W0N0" }]);
        assert.deepEqual(rep?.gave, [{ good: "mineral", at: node.id, amount: 800 }]);
      } finally {
        (global as unknown as { Game?: unknown }).Game = prevGame;
      }
    });

    it("guards cooldown, missing/overpriced/buy orders, credits, leaveEnergy, capacity, and MIN_LOT", () => {
      const prevGame = (global as unknown as { Game?: unknown }).Game;
      (global as unknown as { Game?: unknown }).Game = { cpu: { getUsed: () => 0 } };
      try {
        const base: Inputs["buy"] = {
          terminalNodeId: "term:W0N0",
          resource: "O",
          orderId: "ordO",
          price: 250,
          amount: 1000,
          shipEach: 0.2,
          leaveEnergy: 2000
        };

        const noTerm = { id: "x", room: "W0N0", kind: "terminal", x: 0, y: 0 } as unknown as WorldNode;
        assert.isNull(runBuying(noTerm, base, makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 250, amount: 1000 } }).market));

        const cooling = makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 250, amount: 1000 } });
        assert.deepEqual(runBuying(makeTerminalNode(5000, 3), base, cooling.market)?.gave[0].amount, 0);
        assert.lengthOf(cooling.deals, 0);

        const wrongType = makeMarketMock({ order: { id: "ordO", type: ORDER_BUY, price: 200, amount: 1000 } });
        assert.deepEqual(runBuying(makeTerminalNode(5000), base, wrongType.market)?.gave[0].amount, 0);
        assert.lengthOf(wrongType.deals, 0);

        const tooExpensive = makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 251, amount: 1000 } });
        assert.deepEqual(runBuying(makeTerminalNode(5000), base, tooExpensive.market)?.gave[0].amount, 0);
        assert.lengthOf(tooExpensive.deals, 0);

        const energyCapped = makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 250, amount: 1000 } });
        const repEnergy = runBuying(makeTerminalNode(2100), base, energyCapped.market);
        assert.deepEqual(energyCapped.deals, [{ id: "ordO", amount: 500, room: "W0N0" }]);
        assert.strictEqual(repEnergy?.gave[0].amount, 500);

        const belowMinLotEnergy = makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 250, amount: 1000 } });
        assert.strictEqual(runBuying(makeTerminalNode(2010), base, belowMinLotEnergy.market)?.gave[0].amount, 0);
        assert.lengthOf(belowMinLotEnergy.deals, 0);

        const creditCapped = makeMarketMock({
          order: { id: "ordO", type: ORDER_SELL, price: 250, amount: 1000 },
          credits: 75000
        });
        assert.strictEqual(runBuying(makeTerminalNode(5000), base, creditCapped.market)?.gave[0].amount, 300);

        const capCapped = makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 250, amount: 1000 } });
        assert.strictEqual(runBuying(makeTerminalNode(5000, 0, 250), base, capCapped.market)?.gave[0].amount, 250);

        const tinyOrder = makeMarketMock({ order: { id: "ordO", type: ORDER_SELL, price: 250, amount: MIN_LOT - 1 } });
        assert.strictEqual(runBuying(makeTerminalNode(5000), base, tinyOrder.market)?.gave[0].amount, 0);
      } finally {
        (global as unknown as { Game?: unknown }).Game = prevGame;
      }
    });
  });

  describe("bestRawOfferBuy", () => {
    it("accepts O asks cheaper than standing O bids even when bidPrice caps our bid lower", () => {
      const market = makeTradeMarket({});
      const stock = { H: 2000, K: 2000, U: 2000, L: 2000, Z: 2000, GH: 1500 };
      const shopping = shopFor("GH2O", 1500, 39, stock, market);
      const offer = bestRawOfferBuy(shopping, "GH2O", market, stock, 3000, r => RAW_BOOST.has(r), 1000);
      assert.isNotNull(offer);
      assert.strictEqual(offer!.resource, "O");
      assert.strictEqual(offer!.orderId, "aO");
      assert.strictEqual(offer!.price, 250);
      assert.strictEqual(offer!.reason, "cheaperThanBid");
      assert.strictEqual(offer!.amount, 1500);
      assert.closeTo(offer!.shipEach, shipShare(5), 1e-9);
    });

    it("uses energyBidNet-aligned credit so ops-buy asks above bids are NOT falsely accepted", () => {
      const market = makeTradeMarket({
        asks: r =>
          ({
            H: [{ id: "aH", price: 490, amount: 50000, range: 5 }],
            K: [{ id: "aK", price: 90, amount: 50000, range: 5 }],
            U: [{ id: "aU", price: 70, amount: 50000, range: 5 }],
            L: [{ id: "aL", price: 490, amount: 50000, range: 5 }],
            Z: [{ id: "aZ", price: 5, amount: 50000, range: 5 }],
            O: [{ id: "aO", price: 300, amount: 50000, range: 5 }],
            X: [{ id: "aX", price: 700, amount: 50000, range: 5 }]
          }[r] ?? [])
      });
      const stock = {};
      const shopping = shopFor("GH", 1200, 24.33, stock, market);
      assert.isAbove(shopping.bids.length, 0);
      const offer = bestRawOfferBuy(shopping, "GH", market, stock, 3000, r => RAW_BOOST.has(r), 1000);
      assert.isNull(offer);
    });

    it("rejects asks above V even if a standing bid is higher than V", () => {
      const market = makeTradeMarket({
        bids: r =>
          r === "O"
            ? [{ id: "bO", price: 20000, amount: 50000, range: 5 }]
            : r === "energy"
            ? [{ id: "e1", price: 100, amount: 1e6, range: 10 }]
            : [{ id: `b${r}`, price: 50, amount: 50000, range: 5 }],
        asks: r =>
          r === "O"
            ? [{ id: "aO", price: 10000, amount: 50000, range: 5 }]
            : [{ id: `a${r}`, price: 60, amount: 50000, range: 5 }]
      });
      const stock = { H: 2000, K: 2000, U: 2000, L: 2000, Z: 2000, GH: 1500 };
      const shopping = shopFor("GH2O", 1500, 39, stock, market);
      const offer = bestRawOfferBuy(shopping, "GH2O", market, stock, 3000, r => RAW_BOOST.has(r), 1000);
      assert.isNull(offer);
    });

    it("accepts urgent offer capped at BATCH when stock < BATCH, no standing bid exists, and ask < V", () => {
      const market = makeTradeMarket({
        bids: r => (r === "energy" ? [{ id: "e1", price: 100, amount: 1e6, range: 10 }] : r === "O" ? [] : [{ id: `b${r}`, price: 50, amount: 50000, range: 5 }]),
        asks: r => (r === "O" ? [{ id: "aO", price: 250, amount: 50000, range: 5 }] : [])
      });
      const stock = { H: 2000, K: 2000, U: 2000, L: 2000, Z: 2000, GH: 1500, O: 200 };
      const shopping = shopFor("GH2O", 1500, 39, stock, market);
      const offer = bestRawOfferBuy(shopping, "GH2O", market, stock, 3000, r => RAW_BOOST.has(r), 1000);
      assert.isNotNull(offer);
      assert.strictEqual(offer!.resource, "O");
      assert.strictEqual(offer!.reason, "urgent");
      assert.strictEqual(offer!.amount, 800);
    });

    it("never buys ready-made compounds when rawFilter rejects them", () => {
      const market = makeTradeMarket({});
      const stock = { H: 2000, K: 2000, U: 2000, L: 2000, Z: 2000, GH: 1500 };
      const shopping = shopFor("GH2O", 1500, 39, stock, market);
      const offer = bestRawOfferBuy(shopping, "GH2O", market, stock, 3000, () => false, 1000);
      assert.isNull(offer);
    });

    it("respects available / buyingRooms * BID_SHARE budget and spareEnergy", () => {
      const market = makeTradeMarket({
        credits: 400_000,
        buyingRooms: 4,
        myOrders: [{ id: "m1", type: "buy", resourceType: "H", roomName: "W0N0", price: 100, remainingAmount: 1000, active: true }]
      });
      const stock = { H: 2000, K: 2000, U: 2000, L: 2000, Z: 2000, GH: 1500 };
      const shopping = shopFor("GH2O", 1500, 39, stock, market);
      const capped = bestRawOfferBuy(shopping, "GH2O", market, stock, 3000, r => RAW_BOOST.has(r), 1000);
      assert.isNull(capped);

      const partialMarket = makeTradeMarket({
        credits: 800_000,
        buyingRooms: 4,
        myOrders: [{ id: "m1", type: "buy", resourceType: "H", roomName: "W0N0", price: 100, remainingAmount: 1000, active: true }]
      });
      const partialShopping = shopFor("GH2O", 1500, 39, stock, partialMarket);
      const partial = bestRawOfferBuy(partialShopping, "GH2O", partialMarket, stock, 3000, r => RAW_BOOST.has(r), 1000);
      assert.isNotNull(partial);
      assert.strictEqual(partial!.amount, 175);
      assert.isAtMost(partial!.amount * partial!.price, ((800_000 - 100_000) / 4) * 0.25);

      const noEnergy = bestRawOfferBuy(partialShopping, "GH2O", partialMarket, stock, 0, r => RAW_BOOST.has(r), 1000);
      assert.isNull(noEnergy);
    });
  });
});
