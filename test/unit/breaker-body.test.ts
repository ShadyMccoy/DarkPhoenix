import { assert } from "chai";
import { bodyCost } from "../../src/primitives";
import { breakerBody, minerBody } from "../../src/sizing";

const MINER = { work: 5, carry: 0, move: 1 };
const JOB = { hits: 10001, walk: 52, gainEt: 6, horizon: 5000 };

describe("breakerBody: opens a walled source", () => {
  it("has all the parts of the miner, so it can stay and dig", () => {
    for (const budget of [550, 800, 1300, 5600]) {
      const miner = minerBody(budget, 10, JOB.walk)!;
      const { body } = breakerBody(budget, miner, JOB)!;
      assert.isAtLeast(body.work, miner.work);
      assert.isAtLeast(body.move, miner.move);
      assert.isAtMost(bodyCost(body), budget);
    }
  });

  it("buys MOVE for a long walk and none for a short one", () => {
    assert.isAbove(breakerBody(1300, MINER, JOB)!.body.move, MINER.move);
    assert.equal(breakerBody(1300, MINER, { ...JOB, walk: 2 })!.body.move, MINER.move);
  });

  it("buys more WORK for a thicker wall", () => {
    const thin = breakerBody(5600, MINER, JOB)!;
    const thick = breakerBody(5600, MINER, { ...JOB, hits: 1000000 })!;
    assert.isAbove(thick.body.work, thin.body.work);
  });

  it("is worth what the open source nets in the rest of the horizon, less every body", () => {
    const { body, worth, opensIn, lives } = breakerBody(1300, MINER, { ...JOB, hits: 800000 })!;
    assert.isAbove(lives, 1);
    assert.closeTo(worth, JOB.gainEt * (JOB.horizon - opensIn) - lives * bodyCost(body), 1e-6);
  });

  it("is null when the wall outlasts the horizon, or the source nets nothing", () => {
    assert.isNull(breakerBody(5600, MINER, { ...JOB, hits: 50000000 }));
    assert.isNull(breakerBody(5600, MINER, { ...JOB, gainEt: 0 }));
  });
});
