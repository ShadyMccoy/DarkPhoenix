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

  it("prefers 1x15W2C over 2x8W1C at the RCL8 15 e/t cap once intent CPU is priced", () => {
    for (const ttl of [1452, 1410, 1350]) {
      const pick = planUpgraders(15, 12900, 0, ttl, 10)!;
      assert.deepEqual(
        { count: pick.count, body: pick.body },
        { count: 1, body: { work: 15, carry: 2, move: 1 } },
        `ttl=${ttl}`
      );
    }
  });

  it("keeps RCL7 throughput staffing intact when flow exceeds one 15W creep", () => {
    const r7 = planUpgraders(69.1, 5600, 0, 1395, 20)!;
    assert.deepEqual({ count: r7.count, work: r7.body.work }, { count: 5, work: 15 });
    const r7High = planUpgraders(90, 5600, 0, 1450, 20)!;
    assert.deepEqual({ count: r7High.count, work: r7High.body.work }, { count: 7, work: 14 });
  });

  it("leaves low-budget RCL1-4 rooms below 15W capacity untouched", () => {
    const opening = planUpgraders(3, 300, 5, 1450, 10)!;
    assert.deepEqual({ count: opening.count, work: opening.body.work }, { count: 3, work: 2 });
    const rcl4 = planUpgraders(20, 1300, 0, 1440, 10)!;
    assert.deepEqual({ count: rcl4.count, work: rcl4.body.work }, { count: 2, work: 11 });
  });
});
