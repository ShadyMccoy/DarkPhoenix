/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { MARKET_CUT, boostWorth, creditRate, energyBidNet, gainOf, ingredientWorth, nextWorth, upgraderUses } from "../../src/ops/trade";
import { shipShare } from "../../src/ops/worth";
const C = require("@screeps/common/lib/constants");

describe("trade: what a unit is worth and what a move gains", () => {
  const scope = global as any;
  const names = ["CREEP_LIFE_TIME", "LAB_BOOST_MINERAL", "LAB_BOOST_ENERGY", "BOOSTS"];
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
});
