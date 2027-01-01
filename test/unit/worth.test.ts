import { assert } from "chai";
import { Bid, HIST_SHIP_RANGE, HOLD_SHARE, MIN_LOT, Market, ORE_CAP, bestSale, fullLot, holdWorth, isThin, keepWorth, median, resaleWorth, shipShare, usualWorth } from "../../src/ops/worth";

const bid = (id: string, price: number, range: number, amount = 10000): Bid => ({ id, price, range, amount });
/** Energy usually costs 2 credits and Z 6, so Z is worth 3 energy. */
const market = (bids: Bid[], usual: Record<string, number> = { energy: 2, Z: 6 }): Market => ({
  usual: r => usual[r] ?? null,
  bids: () => bids,
  asks: () => [],
  credits: 0
});

describe("gym 3: what a mineral is worth", () => {
  it("is priced from what it and energy traded for", () => {
    assert.equal(usualWorth("Z", market([])), 3);
  });

  it("falls back to the hand-set price with no market or no price", () => {
    assert.equal(usualWorth("Z"), 1.5);
    assert.equal(usualWorth("Z", market([], { energy: 2 })), 1.5);
    assert.equal(usualWorth("Z", market([], { Z: 6 })), 1.5);
  });

  it("one absurd day does not move the usual price", () => {
    assert.equal(median([5, 6, 6, 7, 9000]), 6);
    assert.isNull(median([]));
  });

  it("keeping is worth less the fuller the stock, and nothing at the cap", () => {
    assert.equal(keepWorth(3, 0), 3);
    assert.equal(keepWorth(3, ORE_CAP / 2), 1.5);
    assert.equal(keepWorth(3, ORE_CAP * 2), 0);
  });

  it("is held for its full price while the store has room, and let go cheaper only as it fills", () => {
    assert.equal(holdWorth(3, 0), 3);
    assert.equal(holdWorth(3, ORE_CAP * HOLD_SHARE), 3);
    assert.closeTo(holdWorth(3, (ORE_CAP * (1 + HOLD_SHARE)) / 2), 1.5, 1e-9);
    assert.equal(holdWorth(3, ORE_CAP), 0);
    assert.equal(holdWorth(3, ORE_CAP * 2), 0);
  });

  it("is thin when a day trades little next to one lot, and not when the volume is unknown", () => {
    const traded = (units: number | null) => ({ traded: () => units });
    assert.isTrue(isThin("GH", traded(3310)));
    assert.isFalse(isThin("X", traded(429755)));
    assert.isFalse(isThin("X", traded(null)));
    assert.isFalse(isThin("X", {}));
  });

  it("resaleWorth ignores sparse usual for thin goods, nets shipping for liquid goods, and keeps no-market fallback", () => {
    const thinNoBids: Market = { ...market([], { energy: 140, GH: 2800 }), traded: () => 3310 };
    assert.equal(resaleWorth("GH", thinNoBids), 0);
    const thinDust: Market = { ...market([bid("d", 99999, 0, MIN_LOT - 1)], { energy: 140, GH: 2800 }), traded: () => 3310 };
    assert.equal(resaleWorth("GH", thinDust), 0);
    const thinLive: Market = { ...market([bid("b", 2800, 10, 500)], { energy: 140, GH: 99999 }), traded: () => 3310 };
    assert.closeTo(resaleWorth("GH", thinLive), 2800 / 140 - shipShare(10), 1e-9);
    const liquid: Market = { ...market([], { energy: 140, H: 414, K: 66 }), traded: () => 500000 };
    assert.closeTo(resaleWorth("H", liquid), 414 / 140 - shipShare(HIST_SHIP_RANGE), 1e-9);
    assert.equal(resaleWorth("K", liquid), 0);
    assert.equal(resaleWorth("Z"), 1.5);
    assert.equal(resaleWorth("GH"), 0);
  });
});

describe("gym 3: which bid to serve", () => {
  const sell = (bids: Bid[], stock = 5000, fuel = 100000, usual?: Record<string, number>) =>
    bestSale("Z", market(bids, usual), stock, stock, fuel);

  it("holds when there is no bid, a poor bid, or no price for energy", () => {
    assert.isNull(sell([]));
    assert.isNull(sell([bid("poor", 4, 1)]));
    assert.isNull(sell([bid("good", 60, 1)], 5000, 100000, { Z: 6 }));
  });

  it("shipping decides: a near bid beats a slightly higher far one", () => {
    assert.equal(sell([bid("far", 8, 60), bid("near", 7.5, 1)])!.bid.id, "near");
  });

  it("a price that only shipping makes poor is refused", () => {
    assert.isNotNull(sell([bid("near", 6.5, 1)]));
    assert.isNull(sell([bid("far", 6.5, 60)]));
  });

  it("sells down to the stock where keeping the next unit is worth as much", () => {
    const sale = sell([bid("fair", 4, 0, 1e6)], 30000)!;
    assert.closeTo(holdWorth(3, sale.leave), sale.net, 1e-3);
    assert.equal(sale.amount, 30000 - sale.leave);
  });

  it("never plans more than the fuel ships, and no crumbs", () => {
    const sale = sell([bid("b", 9, 10)], 5000, 200)!;
    assert.isAtMost(Math.ceil(sale.amount * shipShare(10)), 200);
    assert.isNull(sell([bid("b", 9, 10)], 5000, 5));
    assert.isNull(sell([bid("b", 9, 10, MIN_LOT - 1)]));
  });

  it("a dust order at a great price loses to a deep one", () => {
    assert.equal(sell([bid("dust", 20, 1, 100), bid("deep", 9, 1, 5000)])!.bid.id, "deep");
  });
});

describe("a lot is filled up to what its rounded-up fee ships", () => {
  const fee = (amount: number, range: number): number => Math.ceil(amount * shipShare(range));

  it("ships 213 one room over for the fee of 200", () => {
    assert.equal(fee(200, 1), 7);
    assert.equal(fullLot(200, 1), 213);
  });

  it("never costs more than the lot asked for, and one unit more would", () => {
    for (let range = 1; range <= 60; range++)
      for (let amount = MIN_LOT; amount <= 1200; amount++) {
        const lot = fullLot(amount, range);
        assert.isAtLeast(lot, amount, `${amount} over ${range}`);
        assert.equal(fee(lot, range), fee(amount, range), `${amount} over ${range}`);
        assert.isAbove(fee(lot + 1, range), fee(amount, range), `${amount} over ${range}`);
      }
  });

  it("leaves a lot that ships for nothing as it is", () => {
    assert.equal(fullLot(200, 0), 200);
  });
});

describe("trade: what our own creeps want is not sold cheaply", () => {
  const own = { worth: 24, amount: 600 };
  const m = (price: number): Market => market([bid("b", price, 0)], { energy: 2, GH: 6 });
  it("a low bid gets only what is left over", () => {
    assert.equal(bestSale("GH", m(20), 1000, 1000, 1e6, 0, own)!.amount, 400);
    assert.isNull(bestSale("GH", m(20), 600, 600, 1e6, 0, own));
  });
  it("what lies in the storage covers part of the want", () =>
    assert.equal(bestSale("GH", m(20), 1000, 700, 1e6, 0, own)!.amount, 400));
  it("a bid worth more than it saves gets all of it", () =>
    assert.equal(bestSale("GH", m(60), 600, 600, 1e6, 0, own)!.amount, 600));
});

describe("bestSale: thinly-traded surplus ignores sparse historical average", () => {
  const mkt = (bids: Bid[], traded: number | null | undefined, usual: Record<string, number> = { energy: 140, GH: 2800 }): Market => ({
    ...market(bids, usual),
    ...(traded !== undefined ? { traded: () => traded } : {})
  });
  const thinMarket = (bids: Bid[], usual?: Record<string, number>): Market => mkt(bids, 3310, usual);

  it("sells thin surplus into a net-positive live bid below sparse avgPrice", () => {
    const sale = bestSale("GH", thinMarket([bid("live", 1500, 10, 500)]), 500, 500, 1e6, 0);
    assert.isNotNull(sale);
    assert.equal(sale!.bid.id, "live");
    assert.equal(sale!.amount, 500);
    assert.equal(sale!.leave, 0);
    assert.closeTo(sale!.net, 1500 / 140 - shipShare(10), 1e-9);
  });

  it("refuses thin bids whose net after shipping is not positive or smaller than MIN_LOT", () => {
    assert.isNull(bestSale("GH", thinMarket([bid("eat", 50, 30, 500)]), 500, 500, 1e6, 0));
    assert.isNull(bestSale("GH", thinMarket([bid("dust", 1500, 0, MIN_LOT - 1)]), 500, 500, 1e6, 0));
  });

  it("still protects inUse and own for thin goods", () => {
    const inUse = 12;
    assert.isNull(bestSale("GH", thinMarket([bid("below", 1500, 0, 1000)]), 1000, 1000, 1e6, inUse));
    assert.equal(bestSale("GH", thinMarket([bid("above", 2000, 0, 1000)]), 1000, 1000, 1e6, inUse)!.amount, 1000);

    const own = { worth: 20, amount: 600 };
    assert.equal(bestSale("GH", thinMarket([bid("mid", 1500, 0, 1000)]), 1000, 1000, 1e6, 0, own)!.amount, 400);
    assert.isNull(bestSale("GH", thinMarket([bid("mid", 1500, 0, 1000)]), 600, 600, 1e6, 0, own));
    assert.equal(bestSale("GH", thinMarket([bid("high", 3500, 0, 1000)]), 600, 600, 1e6, 0, own)!.amount, 600);
  });

  it("keeps holdWorth(usualWorth, stock) for liquid goods and unknown volume", () => {
    for (const traded of [100000, 429755, null, undefined]) {
      assert.isNull(bestSale("GH", mkt([bid("low", 1500, 10, 500)], traded), 500, 500, 1e6, 0));
      const full = bestSale("GH", mkt([bid("fair", 1500, 0, 1e6)], traded), 40000, 40000, 1e6, 0);
      assert.isNotNull(full);
      assert.closeTo(holdWorth(2800 / 140, full!.leave), full!.net, 1e-3);
      assert.equal(full!.amount, 40000 - full!.leave);
    }
  });
});

