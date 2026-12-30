/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
const { syntheticMarket, purseRate, RAWS, ENERGY, energyNet } = require("../sim/market");

/** The part of FastSim the market touches. */
function book(gameTime = 50): any {
  const sim: any = {
    gameTime,
    credits: 1e6,
    marketOrders: {},
    roomObjects: {},
    sold: {} as Record<string, number>,
    setHistory: () => undefined,
    addOrder({ type, resourceType, price, amount, roomName }: any) {
      const _id = `n${Object.keys(sim.marketOrders).length}`;
      sim.marketOrders[_id] = { _id, type, resourceType, roomName, price: price * 1000, amount, remainingAmount: amount, active: true };
    },
    sellInto(id: string, amount: number) {
      const units = Math.min(amount, sim.marketOrders[id].remainingAmount);
      sim.marketOrders[id].remainingAmount -= units;
      sim.sold[id] = (sim.sold[id] || 0) + units;
      return units;
    }
  };
  return sim;
}
const ours = (sim: any, id: string, price: number, amount = 1e6): void => {
  sim.marketOrders[id] = { _id: id, user: "bot", type: "buy", resourceType: "U", price: price * 1000, amount, remainingAmount: amount, active: true };
};
const others = (sim: any, type: string, good: string): any =>
  Object.values(sim.marketOrders).find((o: any) => !o.user && o.type === type && o.resourceType === good);

describe("the synthetic market of the 2x2 race", () => {
  it("sells into bids above the others' and never below, at the flow of the books", () => {
    const sim = book();
    ours(sim, "low", RAWS.U.bid - 1);
    ours(sim, "high", RAWS.U.bid + 1);
    syntheticMarket({ scale: 1 }).step(sim);
    assert.deepEqual(sim.sold, { high: Math.round(RAWS.U.flow * 50) });
  });

  it("our own rooms share one flow, the best bid first", () => {
    const sim = book();
    ours(sim, "second", RAWS.U.bid + 1);
    ours(sim, "first", RAWS.U.bid + 2, 10);
    syntheticMarket({ scale: 1 }).step(sim);
    assert.equal(sim.sold.first, 10);
    assert.equal(sim.sold.first + sim.sold.second, Math.round(RAWS.U.flow * 50));
  });

  it("the scale moves mineral prices and leaves energy alone", () => {
    const [one, two] = [book(), book()];
    syntheticMarket({ scale: 1 }).step(one);
    syntheticMarket({ scale: 2 }).step(two);
    assert.equal(others(two, "sell", "H").price, 2 * others(one, "sell", "H").price);
    assert.equal(others(two, "buy", "energy").price, others(one, "buy", "energy").price);
  });

  it("offers sell at their own flow, not at that of the bids", () => {
    const sim = book();
    syntheticMarket({ scale: 1 }).step(sim);
    assert.equal(others(sim, "sell", "U").amount, Math.ceil(RAWS.U.offered * 50));
    assert.equal(others(sim, "buy", "U").amount, Math.ceil(RAWS.U.flow * 50));
  });

  it("an offer shipped home costs more than winning by bid, as it did at W8S26 in every save", () => {
    const sim = book();
    syntheticMarket({ scale: 1 }).step(sim);
    for (const good of ["H", "K", "U", "L", "Z"]) {
      const { price, roomName } = others(sim, "sell", good);
      const rooms = Number(/W(\d+)/.exec(roomName)![1]);
      const shipped = price / 1000 + (1 - Math.exp(-rooms / 30)) * energyNet();
      assert.isAbove(shipped, RAWS[good].bid * 1.05, good);
    }
  });

  it("energy sells at the books' price, and leaves W8S26's 80 to 95 credits once we have paid to ship it", () => {
    assert.closeTo(ENERGY.bid, 148, 10);
    assert.isAtLeast(energyNet(), 80);
    assert.isAtMost(energyNet(), 95);
  });

  it("a nearer buyer leaves more of the same price", () => {
    const sim = book();
    syntheticMarket({ scale: 1, range: 10 }).step(sim);
    assert.equal(others(sim, "buy", "energy").roomName, "W10N0");
    assert.closeTo(energyNet(10), ENERGY.bid / (2 - Math.exp(-10 / 30)), 1e-9);
  });

  it("an order that nobody takes stops growing", () => {
    const sim = book();
    const market = syntheticMarket({ scale: 1 });
    for (sim.gameTime = 0; sim.gameTime < 10000; sim.gameTime += 50) market.step(sim);
    assert.equal(others(sim, "sell", "U").remainingAmount, Math.ceil(RAWS.U.offered * 3000));
  });

  it("without sellers there are buyers only, and our bids stay empty", () => {
    const sim = book();
    ours(sim, "mine", 1000);
    syntheticMarket({ scale: 1, sellers: false }).step(sim);
    assert.isUndefined(others(sim, "sell", "H"));
    assert.isDefined(others(sim, "buy", "H"));
    assert.deepEqual(sim.sold, {});
  });

  it("a compound in stock is worth its raw goods", () => {
    const sim = book();
    sim.roomObjects.t = { type: "terminal", store: { energy: 5000, GH: 10 } };
    const raws = ["Z", "K", "U", "L", "H"].reduce((n, r) => n + RAWS[r].bid, 0);
    assert.closeTo(syntheticMarket({ scale: 1 }).purse(sim).stock, 10 * raws, 1e-6);
  });

  describe("credits a tick that last", () => {
    const rate = (credits: number, stock: number): number => purseRate({ credits: 0, stock: 0 }, { credits, stock }, 100);
    it("buying stock is no loss", () => assert.equal(rate(-500, 500), 0));
    it("ore piling up is no income", () => assert.equal(rate(0, 900), 0));
    it("living off the stock is a loss", () => assert.equal(rate(0, -300), -3));
    it("credits earned while the stock shrinks count only for the rest", () => assert.equal(rate(500, -300), 2));
  });
});
