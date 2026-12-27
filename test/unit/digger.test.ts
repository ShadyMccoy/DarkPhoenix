import { assert } from "chai";
import { bodyCost, digRate, partCount } from "../../src/primitives";
import { worthOf } from "../../src/ops/worth";
import { diggerBody } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resourcePrice } = require("../sim/profit");

describe("digger sizing", () => {
  it("rate: a load is dug one harvest per 6 ticks, then walked home and back", () => {
    // 5 digs of 10, the first at once: 24 ticks. Home at 4 ticks a tile, back at 2, one tick to unload: 61.
    assert.closeTo(digRate({ work: 10, carry: 1, move: 3 }, 10), 50 / (24 + 10 * (4 + 4) + 1), 1e-9);
  });

  it("rate: beside the storage the extractor is the limit", () => {
    assert.closeTo(digRate({ work: 10, carry: 10, move: 20 }, 0), 10 / 6, 1e-9);
  });

  it("rate: a body that cannot hold one dig or cannot walk brings nothing", () => {
    assert.equal(digRate({ work: 10, carry: 0, move: 5 }, 5), 0);
    assert.equal(digRate({ work: 10, carry: 1, move: 0 }, 5), 0);
  });

  it("the body keeps to the budget and to 50 parts", () => {
    for (const budget of [300, 550, 1300, 2300, 5600, 12900]) {
      const body = diggerBody(budget, 15, 1.5, 35000);
      if (!body) continue;
      assert.isAtMost(bodyCost(body), budget);
      assert.isAtMost(partCount(body), 50);
    }
  });

  it("a longer walk asks for more CARRY per WORK", () => {
    const share = (dist: number): number => {
      const body = diggerBody(5600, dist, 1.5, 35000)!;
      return body.carry / body.work;
    };
    assert.isAbove(share(40), share(5));
  });

  it("the last of a mineral hires a small body, and none once it cannot pay for one", () => {
    const plenty = diggerBody(2300, 8, 1.5, 35000)!;
    const scraps = diggerBody(2300, 8, 1.5, 400)!;
    assert.isBelow(bodyCost(scraps), bodyCost(plenty));
    assert.isNull(diggerBody(2300, 8, 1.5, 100));
    assert.isNull(diggerBody(2300, 8, 1.5, 0));
  });

  it("a worthless mineral hires nobody", () => {
    assert.isNull(diggerBody(2300, 8, 0, 35000));
  });

  it("the bot and the profit score price raw minerals alike", () => {
    for (const ore of ["H", "O", "U", "L", "K", "Z", "X"]) assert.equal(worthOf(ore), resourcePrice(ore), ore);
  });
});
