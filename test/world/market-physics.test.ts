import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, find, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const DEAL_EVERY_TICK = `module.exports.loop = () => {
  const bid = Game.market.getAllOrders({ type: "buy", resourceType: "Z" })[0];
  Memory.codes = Memory.codes || [];
  Memory.codes.push(bid ? Game.market.deal(bid.id, 100, "W0N0") : null);
  Memory.credits = Game.market.credits;
  Memory.typical = Game.market.getHistory("Z").map(d => d.avgPrice);
};`;

function world(energy = 5000) {
  const sim = new FastSim({ botCode: DEAL_EVERY_TICK });
  sim.addRoom("W0N0", BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6 },
    { type: "terminal", x: 25, y: 25, energy, store: { Z: 1000 } }
  ]);
  return sim;
}

describe("gym 3: market physics", () => {
  it("a deal pays price x amount, ships the ore and burns the shipping energy", () => {
    const sim = world();
    sim.addOrder({ type: "buy", resourceType: "Z", price: 2.5, amount: 1000, roomName: "W10N0" });
    runFor(sim, 1);
    const { store } = find(sim, "terminal")!;
    assert.equal(store.Z, 900);
    assert.equal(store.energy, 5000 - Math.ceil(100 * (1 - Math.exp(-10 / 30))));
    assert.closeTo(sim.credits, 250, 1e-9);
  });

  it("a terminal deals once every 10 ticks, until the order is filled", () => {
    const sim = world();
    sim.addOrder({ type: "buy", resourceType: "Z", price: 1, amount: 250, roomName: "W10N0" });
    const at: number[] = [];
    let last = 1000;
    runFor(sim, 60, tick => {
      const now = find(sim, "terminal")!.store.Z;
      if (now < last) at.push(tick);
      last = now;
    });
    assert.equal(last, 750);
    assert.deepEqual(at, [0, C.TERMINAL_COOLDOWN, 2 * C.TERMINAL_COOLDOWN]);
    assert.closeTo(sim.memoryData.credits, 250, 1e-9);
  });

  it("without shipping energy nothing is sold", () => {
    const sim = world(0);
    sim.addOrder({ type: "buy", resourceType: "Z", price: 1, amount: 250, roomName: "W10N0" });
    runFor(sim, 5);
    assert.equal(find(sim, "terminal")!.store.Z, 1000);
    assert.equal(sim.credits, 0);
  });

  it("the bot can read what a resource traded for", () => {
    const sim = world();
    sim.setHistory("Z", [2, 3, 4]);
    runFor(sim, 1);
    assert.deepEqual([...sim.memoryData.typical], [2, 3, 4]);
  });
});
