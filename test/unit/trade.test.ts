/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import {
  MARKET_CUT,
  boostWorth,
  creditRate,
  energyBidNet,
  gainOf,
  ingredientWorth,
  labTicks,
  nextWorth,
  offerPrice,
  pointsPerEnergy,
  shopFor,
  shopForBoost,
  takeBidNet,
  upgraderUses
} from "../../src/ops/trade";
import { Bid, MIN_LOT, Market, shipShare } from "../../src/ops/worth";
const C = require("@screeps/common/lib/constants");

describe("trade: what a unit is worth and what a move gains", () => {
  const scope = global as any;
  const names = [
    "CREEP_LIFE_TIME",
    "LAB_BOOST_MINERAL",
    "LAB_BOOST_ENERGY",
    "BOOSTS",
    "WORK",
    "REACTIONS",
    "REACTION_TIME"
  ];
  const saved = names.map(n => scope[n]);
  before(() => names.forEach(n => (scope[n] = C[n])));
  after(() => names.forEach((n, i) => (scope[n] = saved[i])));

  it("the market's cut is the game's fee", () => assert.equal(MARKET_CUT, C.MARKET_FEE));

  describe("the next unit goes to the best use not yet covered", () => {
    const uses = [
      { worth: 5, amount: 1000 },
      { worth: 23, amount: 300 }
    ];
    for (const [stock, worth] of [[0, 23], [299, 23], [300, 5], [1299, 5], [1300, 0]]) {
      it(`${stock} in stock: ${worth}`, () => assert.equal(nextWorth(uses, stock), worth));
    }
  });

  describe("a credit is worth more energy when credits are short", () => {
    const rate = (balance: number) => creditRate(balance, 1000, 83, 142);
    it("none left: what selling energy gives", () => assert.closeTo(rate(0), 1 / 83, 1e-9));
    it("the wanted balance and beyond: what buying energy costs", () => {
      assert.closeTo(rate(1000), 1 / 142, 1e-9);
      assert.closeTo(rate(9999), 1 / 142, 1e-9);
    });
    it("in between it slides", () => {
      assert.isBelow(rate(500), rate(100));
      assert.isAbove(rate(500), rate(900));
    });
    it("never makes energy worth buying and selling in a circle", () => {
      assert.closeTo(creditRate(0, 1000, 150, 142), 1 / 150, 1e-9);
      assert.closeTo(creditRate(1000, 1000, 150, 142), 1 / 150, 1e-9);
    });
  });

  it("an energy bid is worth its price less the energy burnt to reach it", () => {
    assert.closeTo(energyBidNet([{ price: 135.009, range: 29 }]), 83.36, 0.01);
    assert.closeTo(energyBidNet([{ price: 150, range: 28 }, { price: 160, range: 75 }]), 150 / (1 + shipShare(28)), 1e-9);
    assert.equal(energyBidNet([]), 0);
  });

  it("a boost is worth the energy it saves over a life, less the lab's energy", () => {
    assert.closeTo(boostWorth(C.BOOSTS.work.GH.upgradeController, 1), 25 - 20 / 30, 1e-9);
    assert.closeTo(boostWorth(C.BOOSTS.work.GH2O.upgradeController, 1), 40 - 20 / 30, 1e-9);
    assert.closeTo(boostWorth(C.BOOSTS.work.LH.build, 5), 125 - 20 / 30, 1e-9);
  });

  describe("what our own upgraders want of each boost", () => {
    const amounts = (held: Record<string, number>): number[] => {
      const uses = upgraderUses(10, held);
      return ["GH", "GH2O", "XGH2O"].map(b => uses[b].amount);
    };
    it("two lives of every WORK part, with nothing in stock", () => assert.deepEqual(amounts({}), [600, 600, 600]));
    it("a stronger boost in stock leaves less for the weaker ones", () => {
      assert.deepEqual(amounts({ GH2O: 200 }), [400, 600, 600]);
      assert.deepEqual(amounts({ XGH2O: 100, GH2O: 900 }), [0, 500, 600]);
    });
    it("each at what it saves", () => {
      assert.closeTo(upgraderUses(10, {}).GH2O.worth, boostWorth(1.8, 1), 1e-9);
      assert.deepEqual(Object.keys(upgraderUses(10, {})).sort(), ["GH", "GH2O", "XGH2O"]);
    });
  });

  it("an ingredient is worth what the product leaves after paying for the others", () => {
    const worth = ingredientWorth(40, { H: 2, O: 1 }, { H: 5, O: 4 });
    assert.deepEqual(worth, { H: 18, O: 30 });
  });

  describe("the five moves", () => {
    const at = { price: 100, credit: 0.01, range: 10, here: 0.2 };
    const ship = shipShare(10);
    it("accepting a bid pays the shipping", () => assert.closeTo(gainOf("takeBid", at), 1 - ship - 0.2, 1e-9));
    it("posting an offer pays the cut", () => assert.closeTo(gainOf("postOffer", at), 0.95 - 0.2, 1e-9));
    it("accepting an offer pays the shipping", () =>
      assert.closeTo(gainOf("takeOffer", { ...at, here: 3 }), 3 - 1 - ship, 1e-9));
    it("posting a bid pays the cut", () => assert.closeTo(gainOf("postBid", { ...at, here: 3 }), 3 - 1.05, 1e-9));
    it("sending pays the shipping only", () =>
      assert.closeTo(gainOf("send", { ...at, there: 3 }), 3 - 0.2 - ship, 1e-9));
    it("buying by bid and selling by offer at one price always loses", () => {
      for (const here of [0, 1, 50]) assert.isBelow(gainOf("postBid", { ...at, here }) + gainOf("postOffer", { ...at, here }), 0);
    });
  });

  describe("energyBidNet ignores dust below MIN_LOT", () => {
    const bid = (price: number, amount: number, range = 0): Bid => ({ id: `${price}-${amount}`, price, amount, range });
    const book: Record<string, Bid[]> = {
      energy: [bid(10000, MIN_LOT - 1)],
      H: [bid(300, 50000)],
      K: [bid(80, 50000)],
      U: [bid(60, 50000)],
      L: [bid(16, 50000)],
      Z: [bid(2, 50000)],
      O: [bid(250, 50000)],
      X: [bid(600, 50000)]
    };
    const market = (bids: Record<string, Bid[]> = book): Market => ({
      usual: r => (r === "energy" ? 150 : null),
      bids: r => bids[r] ?? [],
      asks: () => [],
      credits: 1e9
    });

    it("ignores bids below MIN_LOT and keeps bids at or above MIN_LOT", () => {
      assert.equal(energyBidNet([bid(10000, MIN_LOT - 1)]), 0);
      assert.equal(energyBidNet([bid(10000, MIN_LOT - 1), bid(100, MIN_LOT)]), 100);
    });

    it("shopFor falls back to usual energy price when only dust energy bids exist", () => {
      const s = shopFor("GH", 1000, 24, {}, market());
      assert.closeTo(s.needs.H.worth, (300.001 * (1 + MARKET_CUT)) / 150, 1e-9);
    });

    it("labTicks returns Infinity and shopForBoost returns null with fewer than 3 labs", () => {
      for (const labs of [0, 1, 2]) {
        assert.equal(labTicks("GH", 600, {}, labs), Infinity);
        assert.isNull(shopForBoost(labs, upgraderUses(10, {}), {}, market({ ...book, energy: [bid(100, 50000)] })));
        assert.isNull(
          shopForBoost(labs, upgraderUses(10, { GH: 200 }), { GH: 200 }, market({ ...book, energy: [bid(100, 50000)] }))
        );
      }
    });
  });

  describe("pointsPerEnergy", () => {
    const creep = (parts: { type: BodyPartConstant; boost?: string; hits?: number }[], spawning = false): Creep =>
      ({ body: parts, spawning } as unknown as Creep);
    const work = (n: number, boost?: string, hits = 100) =>
      Array.from({ length: n }, () => ({ type: C.WORK as BodyPartConstant, boost, hits }));

    it("returns 1 for empty arrays and unboosted creeps", () => {
      assert.equal(pointsPerEnergy([]), 1);
      assert.equal(pointsPerEnergy([creep(work(5))]), 1);
    });

    it("skips spawning creeps and disabled WORK parts", () => {
      assert.equal(pointsPerEnergy([creep(work(5, "GH"), true)]), 1);
      assert.equal(pointsPerEnergy([creep([...work(2), ...work(2, "GH", 0)])]), 1);
    });

    it("applies per-creep Math.floor without floating-point cliffs", () => {
      assert.closeTo(pointsPerEnergy([creep(work(10, "GH"))]), 1.5, 1e-9);
      assert.closeTo(pointsPerEnergy([creep(work(9, "GH"))]), 13 / 9, 1e-9);
      assert.closeTo(pointsPerEnergy([creep(work(1, "GH")), creep(work(1, "GH"))]), 1, 1e-9);
      assert.closeTo(pointsPerEnergy([creep(work(25, "GH2O"))]), 1.8, 1e-9);
    });
  });

  describe("takeBidNet and offerPrice", () => {
    const q = (price: number, amount: number, range = 0) => ({ price, amount, range });

    it("takeBidNet handles energy and non-energy bids and ignores dust", () => {
      assert.closeTo(takeBidNet("energy", [q(150, 1000, 15)], 1 / 100), 150 / (1 + shipShare(15)), 1e-9);
      assert.closeTo(takeBidNet("H", [q(400, 1000, 10), q(999, MIN_LOT - 1, 0)], 1 / 100), 400 - shipShare(10) * 100, 1e-9);
      assert.equal(takeBidNet("H", [], 1 / 100), 0);
    });

    it("filters placeholder joke walls above 3x reference and falls back to 1.02x best bid for energy", () => {
      const bids = [q(150, 10000, 20)];
      const walls = [q(3000, 2000), q(5000, 2000), q(7000, 2000)];
      assert.closeTo(offerPrice("energy", bids, walls, 150, 1 / 90, 0, 5000)!, 153, 1e-9);
    });

    it("undercuts the first valid ask past queue ahead", () => {
      const asks = [q(200, 3000), q(210, 3000), q(250, 5000)];
      assert.closeTo(offerPrice("H", [q(100, 5000)], asks, 200, 1 / 100, 0, 5000)!, 209.999, 1e-9);
    });

    it("returns null when cheaper asks below the floor already fill the queue", () => {
      const asks = [q(100, 6000)];
      // Live bid of 120 (range 0) puts floor at 120 / 0.95 = 126.316 > 100.
      assert.isNull(offerPrice("H", [q(120, 5000, 0)], asks, 120, 1 / 100, 0, 5000));
    });

    it("respects minWorth floor when no higher bid exists", () => {
      // minWorth = 5 e at credit = 1/100 => 500 cr net => floor 500 / 0.95 = 526.316.
      assert.closeTo(offerPrice("H", [], [], 300, 1 / 100, 5, 5000)!, 526.316, 1e-3);
    });
  });
});
