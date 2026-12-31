import { assert } from "chai";
import { planUpgraders, scoreUpgrade } from "../../src/ops/upgradeScore";

describe("upgrader scoring", () => {
  const plan = (flow: number, budget = 99999, maxCount = 10) => {
    const best = planUpgraders(flow, budget, 0, 0, maxCount);
    return best && { count: best.count, work: best.body.work };
  };

  it("picks the count and size that net the most CP from the flow", () => {
    assert.deepEqual(plan(16), { count: 2, work: 8 });
    assert.deepEqual(plan(15), { count: 1, work: 15 });
    assert.deepEqual(plan(8), { count: 1, work: 8 });
    assert.deepEqual(plan(30), { count: 2, work: 15 });
  });

  it("values a crew evenly in the flow, so a little more energy never looks like a lot", () => {
    for (const walk of [2, 12]) {
      for (let flow = 5; flow < 60; flow += 0.1) {
        const less = planUpgraders(flow, 2300, 0, walk, 10)!;
        const more = planUpgraders(flow + 0.1, 2300, 0, walk, 10)!;
        assert.isAtMost(more.net - less.net, 0.1 + 1e-6, `flow ${flow.toFixed(1)}, walk ${walk}`);
      }
    }
  });

  it("respects the energy budget and the spawn's count limit", () => {
    assert.deepEqual(plan(8, 550), { count: 2, work: 4 });
    assert.deepEqual(plan(30, 99999, 1), { count: 1, work: 15 });
  });

  it("prices withdraw cadence lower for 15W2C1M than 14W1C1M", () => {
    const c2 = scoreUpgrade({ work: 15, carry: 2, move: 1 }, 0, 1400, 100);
    const c1 = scoreUpgrade({ work: 14, carry: 1, move: 1 }, 0, 1400, 100);
    assert.closeTo(c2.consumes.cpuPerTick, 0.2 + 0.2 / 6, 1e-12);
    assert.closeTo(c1.consumes.cpuPerTick, 0.2 + 0.2 / 3, 1e-12);
    assert.isBelow(c2.consumes.cpuPerTick, c1.consumes.cpuPerTick);
  });

  it("prefers 1x15W2C over 2x8W1C at the RCL8 15 e/t cap once intent CPU is priced", () => {
    for (const walk of [3, 5, 7]) {
      const pick = planUpgraders(15, 12900, 0, walk, 10)!;
      assert.deepEqual(
        { count: pick.count, body: pick.body },
        { count: 1, body: { work: 15, carry: 2, move: 1 } },
        `walk=${walk}`
      );
    }
  });

  it("uses steady overlap and 2C cadence at RCL7 budget >= 5000", () => {
    const r7Low = planUpgraders(69.1, 5600, 0, 7, 20)!;
    assert.deepEqual(
      { count: r7Low.count, body: r7Low.body },
      { count: 5, body: { work: 14, carry: 2, move: 1 } }
    );
    for (const walk of [3, 5, 7]) {
      for (const flow of [75, 90]) {
        const pick = planUpgraders(flow, 5600, 0, walk, 20)!;
        assert.deepEqual(
          { count: pick.count, body: pick.body },
          { count: Math.ceil(flow / 15), body: { work: 15, carry: 2, move: 1 } },
          `flow=${flow} walk=${walk}`
        );
      }
    }
  });

  it("switches to sustained sizing above 6 upgraders (>90 e/t) at RCL7 while staying smooth in flow", () => {
    const high = planUpgraders(115, 5600, 0, 12, 20)!;
    assert.deepEqual({ count: high.count, body: high.body }, { count: 9, body: { work: 15, carry: 2, move: 1 } });
    for (const walk of [7, 12]) {
      for (let flow = 50; flow < 140; flow += 0.5) {
        const less = planUpgraders(flow, 5600, 0, walk, 20)!;
        const more = planUpgraders(flow + 0.5, 5600, 0, walk, 20)!;
        assert.isAtMost(more.net - less.net, 0.5 + 1e-6, `flow ${flow.toFixed(1)}, walk ${walk}`);
      }
    }
  });

  it("keeps steady off for count > 1 at RCL6 budget < 5000", () => {
    const f50 = planUpgraders(50, 2300, 0, 7, 20)!;
    assert.deepEqual({ count: f50.count, body: f50.body }, { count: 4, body: { work: 14, carry: 1, move: 1 } });
    const f55 = planUpgraders(55, 2300, 0, 7, 20)!;
    assert.deepEqual({ count: f55.count, body: f55.body }, { count: 4, body: { work: 15, carry: 1, move: 1 } });
    const f60 = planUpgraders(60, 2300, 0, 7, 20)!;
    assert.deepEqual({ count: f60.count, body: f60.body }, { count: 5, body: { work: 13, carry: 1, move: 1 } });
  });

  it("allows steady overlap at budget < 5000 only when linkFed is true", () => {
    const off = planUpgraders(50, 2300, 0, 7, 20, false)!;
    assert.deepEqual({ count: off.count, body: off.body }, { count: 4, body: { work: 14, carry: 1, move: 1 } });
    const on = planUpgraders(50, 2300, 0, 7, 20, true)!;
    assert.deepEqual({ count: on.count, body: on.body }, { count: 4, body: { work: 13, carry: 1, move: 1 } });
  });

  it("leaves low-budget RCL1-4 rooms below 15W capacity untouched", () => {
    const opening = planUpgraders(3, 300, 5, 25, 10)!;
    assert.deepEqual({ count: opening.count, work: opening.body.work }, { count: 3, work: 2 });
    const rcl4 = planUpgraders(20, 1300, 0, 5, 10)!;
    assert.deepEqual({ count: rcl4.count, work: rcl4.body.work }, { count: 2, work: 11 });
  });

  it("gives >=12W upgraders move: 2 only when walk >= 15 (W0N0 vs v2 R7)", () => {
    const w0n0 = planUpgraders(52.7, 5600, 0, 21, 10)!;
    assert.deepEqual({ count: w0n0.count, body: w0n0.body }, { count: 4, body: { work: 14, carry: 2, move: 2 } });
    const w0n015 = planUpgraders(75, 5600, 0, 15, 10)!;
    assert.deepEqual({ count: w0n015.count, body: w0n015.body }, { count: 5, body: { work: 15, carry: 2, move: 2 } });
    const v2r715 = planUpgraders(75, 5600, 0, 14, 10)!;
    assert.deepEqual({ count: v2r715.count, body: v2r715.body }, { count: 5, body: { work: 15, carry: 2, move: 1 } });
    const v2r7 = planUpgraders(52.7, 5600, 0, 14, 10)!;
    assert.deepEqual({ count: v2r7.count, body: v2r7.body }, { count: 4, body: { work: 14, carry: 2, move: 1 } });
    const omitted = planUpgraders(52.7, 5600, 0, 0, 10)!;
    assert.deepEqual({ count: omitted.count, body: omitted.body }, { count: 4, body: { work: 14, carry: 2, move: 1 } });
  });
});
