import { assert } from "chai";
import {
  Bid,
  MIN_LOT,
  Market,
  MyOrder,
  bestBuy,
  buyCostEach,
  fairPrice,
  orderAction,
  shipShare,
  tiltedValue
} from "../../src/ops/worth";

const ask = (id: string, price: number, range: number, amount = 10000): Bid => ({ id, price, range, amount });
const marketWithAsks = (asks: Bid[], usual: Record<string, number> = { energy: 2, H: 6 }): Market => ({
  usual: r => usual[r] ?? null,
  bids: () => [],
  asks: () => asks
});
const order = (overrides: Partial<MyOrder> = {}): MyOrder => ({
  id: "o1",
  type: "buy",
  resourceType: "H",
  roomName: "W8S26",
  price: 10,
  remainingAmount: 200,
  active: true,
  ...overrides
});

describe("market-buy: buyCostEach and bestBuy", () => {
  it("buyCostEach includes shipping energy on ORDER_SELL", () => {
    const a = ask("a1", 4, 30);
    const credit = 0.5;
    assert.closeTo(buyCostEach(a, credit), 4 * 0.5 + (1 - Math.exp(-1)), 1e-12);
    assert.equal(buyCostEach(ask("local", 4, 0), credit), 2);
  });

  it("returns null when market is undefined, asks omitted, or energy has no price", () => {
    assert.isNull(bestBuy("H", undefined, 5, 1000, 10000, 10000));
    const noAsks: Market = { usual: () => 2, bids: () => [] };
    assert.isNull(bestBuy("H", noAsks, 5, 1000, 10000, 10000));
    assert.isNull(bestBuy("H", marketWithAsks([ask("cheap", 1, 0)], { H: 6 }), 5, 1000, 10000, 10000));
    assert.isNull(bestBuy("H", marketWithAsks([ask("cheap", 1, 0)], { energy: 0 }), 5, 1000, 10000, 10000));
  });

  it("buys only when unitCost is strictly below targetWorth", () => {
    const m = marketWithAsks([ask("equal", 6, 0), ask("dear", 8, 0)]);
    assert.isNull(bestBuy("H", m, 3, 1000, 10000, 100000));
    const hit = bestBuy("H", marketWithAsks([ask("ok", 5, 0)]), 3, 1000, 10000, 100000)!;
    assert.equal(hit.ask.id, "ok");
    assert.closeTo(hit.unitCost, 2.5, 1e-12);
    assert.equal(hit.amount, 1000);
    assert.closeTo(hit.netGain, 500, 1e-12);
  });

  it("ignores dust below MIN_LOT and prefers larger total netGain over tiny bargains", () => {
    const dust = ask("dust", 1, 0, MIN_LOT - 1);
    assert.isNull(bestBuy("H", marketWithAsks([dust]), 5, 1000, 10000, 100000));
    const tiny = ask("tiny", 1, 0, 100);
    const deep = ask("deep", 4, 0, 1000);
    const chosen = bestBuy("H", marketWithAsks([tiny, deep]), 3, 1000, 10000, 100000)!;
    assert.equal(chosen.ask.id, "deep");
  });

  it("skips far orders where shipping flips the sign of netGain", () => {
    const near = ask("near", 5.2, 1);
    const far = ask("far", 5.2, 60);
    assert.isNull(bestBuy("H", marketWithAsks([far]), 3, 1000, 100000, 100000));
    const picked = bestBuy("H", marketWithAsks([far, near]), 3, 1000, 100000, 100000)!;
    assert.equal(picked.ask.id, "near");
    assert.closeTo(picked.unitCost, 2.6 + shipShare(1), 1e-12);
  });

  it("respects fuel and maxCredits limits", () => {
    const m = marketWithAsks([ask("a", 5, 10, 5000)]);
    const byFuel = bestBuy("H", m, 5, 5000, 200, 100000)!;
    assert.equal(byFuel.amount, Math.floor(200 / shipShare(10)));
    assert.isNull(bestBuy("H", m, 5, 5000, 10, 100000));

    const byCredits = bestBuy("H", m, 5, 5000, 100000, 1250)!;
    assert.equal(byCredits.amount, 250);
    assert.isNull(bestBuy("H", m, 5, 5000, 100000, 499));
  });

  it("handles zero-price asks limited by need, stock, and fuel", () => {
    const picked = bestBuy("H", marketWithAsks([ask("free", 0, 5, 300)]), 1, 500, 10000, 0)!;
    assert.equal(picked.amount, 300);
    assert.closeTo(picked.unitCost, shipShare(5), 1e-12);
  });
});

describe("market-buy: fairPrice and tiltedValue", () => {
  it("blends regional and shard averages with w = n / (n + k)", () => {
    assert.equal(fairPrice(120, 100, 0, 50), 100);
    assert.closeTo(fairPrice(120, 100, 5, 50), 110, 1e-12);
    assert.closeTo(fairPrice(120, 100, 15, 50, 5), 115, 1e-12);
    assert.closeTo(fairPrice(80, 100, 10, 50, 10), 90, 1e-12);
  });

  it("clamps regional-to-shard gap to shipCredits in both directions", () => {
    assert.closeTo(fairPrice(500, 100, 5, 20, 5), 110, 1e-12);
    assert.closeTo(fairPrice(500, 100, 100000, 20, 5), 120, 0.01);
    assert.closeTo(fairPrice(0, 100, 5, 20, 5), 90, 1e-12);
    assert.closeTo(fairPrice(0, 100, 100000, 20, 5), 80, 0.01);
  });

  it("tiltedValue adjusts fair price by inventory relative to target", () => {
    assert.equal(tiltedValue(100, 500, 500, 1000, 0.2), 100);
    assert.closeTo(tiltedValue(100, 0, 500, 1000, 0.2), 110, 1e-12);
    assert.closeTo(tiltedValue(100, 1000, 500, 1000, 0.2), 90, 1e-12);
    assert.equal(tiltedValue(100, 10000, 500, 1000, 0.5), 0);
    assert.equal(tiltedValue(100, 200, 500, 0, 0.2), 100);
  });
});

describe("market-buy: orderAction", () => {
  it("enforces the 10.53% round-trip spread against pairedPrice", () => {
    const sellFloor = orderAction("sell", 100, null, 100, 100000, 0.25, 0.03, 100);
    assert.equal(sellFloor.action, "create");
    assert.isAtLeast(sellFloor.price, 100 * (1.05 / 0.95));
    assert.closeTo(sellFloor.price, 100 * (1.05 / 0.95), 1e-12);

    const buyCap = orderAction("buy", 100, null, 100, 100000, 0.25, 0.03, 100);
    assert.equal(buyCap.action, "create");
    assert.isAtMost(buyCap.price, 100 * (0.95 / 1.05));
    assert.closeTo(buyCap.price, 100 * (0.95 / 1.05), 1e-12);

    const sellWide = orderAction("sell", 130, null, 100, 100000, 0.25, 0.03, 100);
    assert.equal(sellWide.price, 130);

    const buyWide = orderAction("buy", 80, null, 100, 100000, 0.25, 0.03, 100);
    assert.equal(buyWide.price, 80);
  });

  it("uses Math.ceil fee math on create, raise, extend, and charges 0 on lower", () => {
    const created = orderAction("sell", 10.01, null, 101, 100000);
    assert.equal(created.action, "create");
    assert.equal(created.fee, Math.ceil(10.01 * 101 * 0.05));

    const raised = orderAction("sell", 11.01, order({ type: "sell", price: 10, remainingAmount: 201 }), 201, 100000);
    assert.equal(raised.action, "reprice");
    assert.equal(raised.price, 11.01);
    assert.equal(raised.fee, Math.ceil((11.01 - 10) * 201 * 0.05));

    const lowered = orderAction("sell", 9, order({ type: "sell", price: 10, remainingAmount: 201 }), 201, 0);
    assert.deepEqual(lowered, { action: "reprice", price: 9, amount: 201, fee: 0 });

    const extended = orderAction("sell", 10.1, order({ type: "sell", price: 10, remainingAmount: 100 }), 251, 100000);
    assert.equal(extended.action, "extend");
    assert.equal(extended.price, 10);
    assert.equal(extended.amount, 151);
    assert.equal(extended.fee, Math.ceil(10 * 151 * 0.05));
  });

  it("skips repricing inside the repriceThreshold deadband", () => {
    const existing = order({ type: "buy", price: 100, remainingAmount: 100 });
    assert.deepEqual(orderAction("buy", 102.9, existing, 100, 100000, 0.25, 0.03), {
      action: "none",
      price: 100,
      amount: 0,
      fee: 0
    });
    assert.deepEqual(orderAction("buy", 97, existing, 100, 100000, 0.25, 0.03), {
      action: "none",
      price: 100,
      amount: 0,
      fee: 0
    });
    const outside = orderAction("buy", 103.5, existing, 100, 100000, 0.25, 0.03);
    assert.equal(outside.action, "reprice");
    assert.equal(outside.price, 103.5);
  });

  it("caps total buy-order credits tied up to creditCapShare * creditsFree", () => {
    const createPlan = orderAction("buy", 10, null, 1000, 10000, 0.25);
    assert.equal(createPlan.action, "create");
    assert.isAbove(createPlan.amount, 0);
    assert.isBelow(createPlan.amount, 1000);
    assert.isAtMost(createPlan.price * createPlan.amount + createPlan.fee, 2500);
    assert.equal(createPlan.fee, Math.ceil(createPlan.price * createPlan.amount * 0.05));

    const existing = order({ type: "buy", price: 10, remainingAmount: 200 });
    const extendPlan = orderAction("buy", 10, existing, 500, 10000, 0.25);
    assert.equal(extendPlan.action, "extend");
    assert.isAtMost(existing.price * (existing.remainingAmount + extendPlan.amount) + extendPlan.fee, 2500);

    const raiseOverCap = orderAction("buy", 15, existing, 200, 10000, 0.25);
    assert.equal(raiseOverCap.action, "none");

    const dropOverCap = orderAction("buy", 8, existing, 200, 10000, 0.25);
    assert.deepEqual(dropOverCap, { action: "reprice", price: 8, amount: 200, fee: 0 });
  });

  it("treats inactive or empty existing orders as absent and creates a new order", () => {
    const inactive = order({ active: false, remainingAmount: 200 });
    const empty = order({ active: true, remainingAmount: 0 });
    assert.equal(orderAction("buy", 10, inactive, 100, 100000).action, "create");
    assert.equal(orderAction("buy", 10, empty, 100, 100000).action, "create");
  });

  it("blocks create and raise when credits cannot cover the fee", () => {
    assert.equal(orderAction("sell", 10, null, 100, 0).action, "none");
    const raised = orderAction("sell", 15, order({ type: "sell", price: 10, remainingAmount: 100 }), 100, 10);
    assert.equal(raised.action, "none");
  });
});

describe("market-buy: synthetic multi-tick order-book replay", () => {
  it("replays asks, inventory tilting, and posted order lifecycle across ticks", () => {
    const ticks: Array<{
      asks: Bid[];
      regionalAvg: number;
      nRegional: number;
      shardAvg: number;
      wantAmount: number;
      pairedSellPrice?: number;
      expectedAction: "create" | "none" | "extend" | "reprice";
    }> = [
      {
        asks: [ask("far", 4, 80, 500), ask("near", 4.5, 2, 200)],
        regionalAvg: 12,
        nRegional: 5,
        shardAvg: 10,
        wantAmount: 200,
        expectedAction: "create"
      },
      {
        asks: [ask("dear", 9, 1, 500)],
        regionalAvg: 12.2,
        nRegional: 5,
        shardAvg: 10,
        wantAmount: 200,
        expectedAction: "none"
      },
      {
        asks: [ask("dust", 1, 0, 50)],
        regionalAvg: 12.1,
        nRegional: 5,
        shardAvg: 10,
        wantAmount: 350,
        expectedAction: "extend"
      },
      {
        asks: [ask("cheap", 3, 1, 400)],
        regionalAvg: 12,
        nRegional: 5,
        shardAvg: 10,
        wantAmount: 350,
        pairedSellPrice: 10,
        expectedAction: "reprice"
      },
      {
        asks: [ask("cheap", 3, 1, 400)],
        regionalAvg: 18,
        nRegional: 10,
        shardAvg: 10,
        wantAmount: 350,
        expectedAction: "reprice"
      }
    ];

    let credits = 50000;
    let stock = 0;
    let openOrder: MyOrder | null = null;
    const targetStock = 1000;

    for (const tick of ticks) {
      const m = marketWithAsks(tick.asks, { energy: 2, H: tick.shardAvg });
      const deal = bestBuy("H", m, 4, 300, 1000, credits * 0.2);
      if (deal) {
        credits -= deal.ask.price * deal.amount;
        stock += deal.amount;
      }

      const fair = fairPrice(tick.regionalAvg, tick.shardAvg, tick.nRegional, 4, 5);
      const val = tiltedValue(fair, stock, targetStock, 2000, 0.2);
      const plan = orderAction("buy", val, openOrder, tick.wantAmount, credits, 0.25, 0.03, tick.pairedSellPrice);
      assert.equal(plan.action, tick.expectedAction);

      credits -= plan.fee;
      if (plan.action === "create") {
        openOrder = order({ price: plan.price, remainingAmount: plan.amount });
        assert.isAtMost(openOrder.price * openOrder.remainingAmount + plan.fee, (credits + plan.fee) * 0.25);
      } else if (plan.action === "extend" && openOrder) {
        openOrder = { ...openOrder, remainingAmount: openOrder.remainingAmount + plan.amount };
      } else if (plan.action === "reprice" && openOrder) {
        if (plan.price < openOrder.price) assert.equal(plan.fee, 0);
        else assert.isAbove(plan.fee, 0);
        openOrder = { ...openOrder, price: plan.price };
      }
    }

    assert.isAbove(stock, 0);
    assert.isNotNull(openOrder);
  });
});
