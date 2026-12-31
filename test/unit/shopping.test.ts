/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { MARKET_CUT, QUEUE_AHEAD, bidPrice, energySale, labTicks, offerCost, shopFor, shopForBoost, upgraderUses } from "../../src/ops/trade";
import { Bid, Market, shipShare } from "../../src/ops/worth";
const C = require("@screeps/common/lib/constants");

const q = (price: number, amount = 50000, range = 0): Bid => ({ id: `${price}`, price, amount, range });
const CREDIT = 1 / 100;
const BIDS: Record<string, Bid[]> = {
  energy: [q(100)], H: [q(375)], K: [q(80)], U: [q(60)], L: [q(16)], Z: [q(2)]
};
const market = (over: Partial<Market> = {}, bids = BIDS): Market => ({
  usual: r => (r === "energy" ? 150 : null),
  bids: r => bids[r] ?? [],
  asks: () => [],
  credits: 1e9,
  ...over
});
const RAWS = ["H", "K", "L", "U", "Z"];

describe("shopping: what to bid, and for how much", () => {
  const scope = global as any;
  const names = ["REACTIONS", "REACTION_TIME", "BOOSTS", "LAB_BOOST_MINERAL", "LAB_BOOST_ENERGY", "CREEP_LIFE_TIME"];
  const saved = names.map(n => scope[n]);
  before(() => names.forEach(n => (scope[n] = C[n])));
  after(() => names.forEach((n, i) => (scope[n] = saved[i])));

  describe("the price", () => {
    it("is just over the first bid with too many units before it", () => {
      const bids = [q(300, 45000), q(405, 500), q(401, 1300)];
      assert.closeTo(bidPrice(bids, [], CREDIT, Infinity, QUEUE_AHEAD)!, 300.001, 1e-9);
      assert.closeTo(bidPrice(bids, [], CREDIT, Infinity, 1000)!, 401.001, 1e-9);
    });
    it("with its fee never costs more than accepting the cheapest offer, shipping included", () => {
      for (const top of [50, 90, 95, 99, 150]) {
        const offers = [q(100, 5000, 10)];
        const price = bidPrice([q(top), q(40)], offers, CREDIT, Infinity, QUEUE_AHEAD)!;
        assert.isAtMost(price * (1 + MARKET_CUT), offerCost(offers, CREDIT)! + 1e-9);
      }
    });
    it("never more than it is worth", () =>
      assert.closeTo(bidPrice([q(90), q(40)], [], CREDIT, 60, QUEUE_AHEAD)!, 40.001, 1e-9));
    it("opens at half the cheapest offer when nobody bids, and not at all in an empty book", () => {
      assert.closeTo(bidPrice([], [q(100)], CREDIT, Infinity, QUEUE_AHEAD)!, 50, 1e-9);
      assert.isNull(bidPrice([], [], CREDIT, Infinity, QUEUE_AHEAD));
    });
    it("offers count their shipping", () =>
      assert.closeTo(offerCost([q(100, 1, 60), q(110, 1, 0)], CREDIT)!, Math.min(110, 100 + shipShare(60) * 100), 1e-9));
  });

  describe("the list", () => {
    const asked = (s: any): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const b of s.bids) out[b.resource] = b.amount;
      return out;
    };
    it("GH takes one each of H, Z, K, U and L", () => {
      const s = shopFor("GH", 1000, 24, {}, market());
      assert.deepEqual(asked(s), { H: 1000, Z: 1000, K: 1000, U: 1000, L: 1000 });
    });
    it("what is in stock, made or half made, is not bought again", () => {
      const s = shopFor("GH", 1000, 24, { GH: 200, G: 300, ZK: 100, H: 500 }, market());
      assert.deepEqual(asked(s), { H: 300, U: 500, L: 500, Z: 400, K: 400 });
    });
    it("a kept ingredient is worth what it costs to buy again, so making the GH always pays", () => {
      const { needs } = shopFor("GH", 1000, 24, {}, market());
      assert.isBelow(RAWS.reduce((n, r) => n + needs[r].worth, 0), 24);
      for (const r of RAWS) assert.closeTo(needs[r].worth, BIDS[r][0].price * CREDIT * (1 + MARKET_CUT), 1e-4);
    });
    it("nothing when the ingredients cost more than the product, or one cannot be had at all", () => {
      assert.deepEqual(shopFor("GH", 1000, 5, {}, market()).bids, []);
      assert.deepEqual(shopFor("GH", 1000, 24, {}, market({}, { ...BIDS, K: [] })).bids, []);
      assert.deepEqual(shopFor("GH", 1000, 24, {}, market({ usual: () => null })).bids, []);
    });
    it("a quarter of the balance at most goes into bids", () => {
      const { bids } = shopFor("GH", 1000, 24, {}, market({ credits: 1e6 }));
      const open = bids.reduce((n, b) => n + b.amount * b.price * (1 + MARKET_CUT), 0);
      assert.isAtMost(open, 250000);
      assert.isAbove(open, 240000);
    });
    it("the scarcest ingredients come first, as the labs stop at the one that runs out", () => {
      const { bids } = shopFor("GH", 5000, 24, { H: 2000, K: 2000, L: 2000 }, market({ credits: 2e5 }));
      assert.sameMembers(bids.map(b => b.resource), ["U", "Z"]);
      const even = shopFor("GH", 5000, 24, { H: 300, K: 300, L: 300 }, market({ credits: 4e6 }));
      const held = { H: 300, K: 300, L: 300, U: 0, Z: 0 } as Record<string, number>;
      assert.lengthOf([...new Set(even.bids.map(b => b.amount + held[b.resource]))], 1);
    });
    it("is broke until the balance pays for the next few lots", () => {
      const broke = (credits: number, stock = {}): boolean => shopFor("GH", 5000, 24, stock, market({ credits })).broke;
      assert.isTrue(broke(1e5));
      assert.isFalse(broke(4e5));
      assert.isFalse(broke(1e5, { H: 2000, K: 2000, L: 2000 }), "only the cheap ones are missing");
    });
    it("a balance too small for a quarter of it to buy a lot still buys one", () => {
      const { bids } = shopFor("GH", 5000, 24, {}, market({ credits: 60000 }));
      assert.deepEqual(bids.map(b => b.amount), [100, 100, 100, 100, 100]);
      assert.isEmpty(shopFor("GH", 5000, 24, {}, market({ credits: 40000 })).bids);
    });
  });

  describe("which boost", () => {
    const books = { ...BIDS, O: [q(250)], X: [q(600)] };
    const pick = (labs: number, parts: number, stock: Record<string, number> = {}, over = books) =>
      shopForBoost(labs, upgraderUses(parts, stock), stock, market({}, over))?.target;
    for (const [labs, parts, target] of [
      [3, 17, "GH"],
      [6, 17, "GH2O"],
      [10, 15, "XGH2O"]
    ] as [number, number, string][])
      it(`from nothing, for ${parts} WORK: ${labs} labs make ${target}`, () => assert.equal(pick(labs, parts), target));

    it("the labs decide against the number of upgraders: more of them, and a weaker boost for all is better", () => {
      assert.equal(pick(6, 60), "GH");
      assert.equal(pick(3, 4), "XGH2O");
    });
    it("3 labs given GH2O from elsewhere take the last step to XGH2O", () => {
      assert.isBelow(labTicks("XGH2O", 900, { GH2O: 900 }, 3), 0.6 * labTicks("XGH2O", 900, {}, 3));
      assert.equal(pick(3, 10, { GH2O: 600 }), "XGH2O");
    });
    it("a boost whose ingredients cost more than it saves is passed over", () =>
      assert.equal(pick(10, 15, {}, { ...books, X: [q(6000)] }), "GH2O"));
    it("nothing once the strongest is in stock", () => assert.isUndefined(pick(10, 15, { XGH2O: 900 })));
  });

  describe("selling energy for credits", () => {
    const poor = market({ credits: 0 });
    it("only while credits are short", () => {
      assert.isNull(energySale(shopFor("GH", 1000, 24, {}, market()), market(), 10000));
      const amount = energySale(shopFor("GH", 5000, 24, {}, poor), poor, 10000)!.amount;
      const raws = RAWS.reduce((n, r) => n + 500 * BIDS[r][0].price * (1 + MARKET_CUT), 0);
      assert.closeTo(amount, raws / 100, 2);
      assert.equal(energySale(shopFor("GH", 5000, 24, {}, poor), poor, 1000)!.amount, 1000);
    });
    it("a whole lot at least, or a room without credits never buys even the cheapest goods", () => {
      const giveaway = market({ credits: 0 }, Object.fromEntries(Object.entries(BIDS).map(([r, b]) => [r, r === "energy" ? b : [q(b[0].price / 100)]])));
      assert.equal(energySale(shopFor("GH", 5000, 24, {}, giveaway), giveaway, 10000)!.amount, 100);
    });
    it("no more than the next lots cost, as all rooms share the balance", () => {
      const some = market({ credits: 3e5 });
      assert.isNull(energySale(shopFor("GH", 5000, 24, {}, some), some, 10000));
    });
    it("only when the credits gain more than the energy", () => {
      const cheap = market({ credits: 0 }, { ...BIDS, energy: [q(100, 50000, 0)] });
      const barely = { ...shopFor("GH", 1000, 24, {}, cheap), creditGain: 0.009 };
      assert.isNull(energySale(barely, cheap, 10000));
    });
    it("the shipping comes out of the same energy", () => {
      const far = market({ credits: 0 }, { ...BIDS, energy: [q(100, 50000, 30)] });
      const sale = energySale(shopFor("GH", 1000, 24, {}, far), far, 10000)!;
      assert.isAtMost(sale.amount * (1 + sale.ship), 10000);
    });
  });
});
