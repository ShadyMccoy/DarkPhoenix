import { assert } from "chai";
import { CREEP_LIFE, bodyCost, partCount, walkPace } from "../../src/primitives";
import { upgraderBody } from "../../src/sizing";

describe("L01 upgraderBody walk-aware MOVE sizing", () => {
  it("keeps 1M below walk 15, picks 2M at walk 15, and scales to 3M/5M for longer walks", () => {
    assert.deepEqual(upgraderBody(5600, 15), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(5600, 15, 14), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(upgraderBody(5600, 15, 15), { work: 15, carry: 2, move: 2 });
    assert.deepEqual(upgraderBody(5600, 15, 30), { work: 15, carry: 2, move: 3 });
    assert.deepEqual(upgraderBody(5600, 15, 50), { work: 15, carry: 2, move: 5 });
  });

  it("stays within 1% of best (work * life) / cost for every walk from 15 to 200", () => {
    const budget = 5600;
    for (let walk = 15; walk <= 200; walk += 5) {
      const picked = upgraderBody(budget, 15, walk)!;
      assert.isAtMost(bodyCost(picked), budget);
      assert.isAtMost(partCount(picked), 50);
      const score = (b: typeof picked) => (b.work * (CREEP_LIFE - walk * walkPace(b))) / bodyCost(b);
      let best = -1;
      for (let move = 1; move <= picked.work; move++) {
        const cand = { ...picked, move };
        if (bodyCost(cand) <= budget) best = Math.max(best, score(cand));
      }
      assert.isAtLeast(score(picked), best * 0.99, `walk=${walk} picked ${picked.move}M`);
    }
  });

  it("respects tight budgets that cannot afford extra MOVE parts", () => {
    assert.deepEqual(upgraderBody(1300, 12, 30), { work: 12, carry: 1, move: 1 });
  });
});
