import { assert } from "chai";
import { planUpgraders } from "../../src/ops/upgradeScore";

describe("upgrader scoring", () => {
  const plan = (flow: number, budget = 99999, maxCount = 10) => {
    const best = planUpgraders(flow, budget, 0, 1500, maxCount);
    return best && { count: best.count, work: best.body.work };
  };

  it("picks the count and size that net the most CP from the flow", () => {
    assert.deepEqual(plan(16), { count: 2, work: 8 });
    assert.deepEqual(plan(15), { count: 1, work: 15 });
    assert.deepEqual(plan(8), { count: 1, work: 8 });
    assert.deepEqual(plan(30), { count: 2, work: 15 });
  });

  it("respects the energy budget and the spawn's count limit", () => {
    assert.deepEqual(plan(8, 550), { count: 2, work: 4 });
    assert.deepEqual(plan(30, 99999, 1), { count: 1, work: 15 });
  });
});
