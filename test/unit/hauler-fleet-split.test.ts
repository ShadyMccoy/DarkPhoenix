import { assert } from "chai";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { FastSim } = require("../sim/fastSim");

describe("balanced multi-hauler fleet splitting", function () {
  this.timeout(30000);
  it("splits long-range RCL7 multi-hauler fleets evenly instead of spawning 2x 25C25M", () => {
    const snap = path.resolve(__dirname, "../fixtures/remodel/3x3v2-rcl7-ss.json");
    const botFile = path.resolve(__dirname, "../../dist/ops-main.js");
    const sim = FastSim.loadSnapshot(snap, { botFile, logConsole: false, audit: false });
    // Force a fresh replan on the first tick
    if (sim.memoryData?.opsPlans?.W1N1) sim.memoryData.opsPlans.W1N1.tick = 0;
    sim.tick();

    const plan = sim.memoryData?.opsPlans?.W1N1;
    assert.isDefined(plan, "W1N1 plan must exist");
    const multiHauls = plan.ops.filter(
      (op: { kind: string; target?: number; inputs?: { dist?: number } }) =>
        (op.kind === "haul" || op.kind === "roadHaul") && (op.target ?? 1) > 1 && (op.inputs?.dist ?? 0) >= 60
    );
    assert.isAbove(multiHauls.length, 0, "3x3v2 RCL7 must have at least one d>=60 multi-hauler op");
    for (const op of multiHauls) {
      const dist = op.inputs.dist;
      const count = op.target;
      const carry = op.body.carry;
      const totalCarry = carry * count;
      const needCarry = Math.ceil((10 * 2 * dist) / 50);
      assert.isAtMost(
        totalCarry,
        needCarry + count * 2,
        `${op.id} (d=${dist}): ${count}x${carry}C=${totalCarry}C wildly exceeds needed ${needCarry}C`
      );
    }
  });

  it("never falls back to remote workmen or taps an unmined remote source for remote road builds", function () {
    this.timeout(45000);
    const botFile = path.resolve(__dirname, "../../dist/ops-main.js");
    for (const [rung, ticks] of [
      [5, 1],
      [6, 60]
    ] as const) {
      const snap = path.resolve(__dirname, `../fixtures/3x3v2-rcl${rung}-ss.json`);
      const sim = FastSim.loadSnapshot(snap, { botFile, logConsole: false, audit: false });
      if (sim.memoryData?.opsPlans?.W1N1) sim.memoryData.opsPlans.W1N1.tick = 0;
      for (let i = 0; i < ticks; i++) sim.tick();
      const plan = sim.memoryData?.opsPlans?.W1N1;
      assert.isDefined(plan, `RCL${rung} plan must exist`);
      const workOps = plan.ops.filter((op: { kind: string }) => op.kind === "work");
      assert.equal(workOps.length, 0, `RCL${rung} must not spawn remote workmen: ${workOps.map((o: { id: string }) => o.id)}`);
      const activeHaulSources = new Set(
        plan.ops
          .filter((op: { kind: string }) => op.kind === "haul" || op.kind === "roadHaul")
          .map((op: { inputs?: { supply?: { at?: string } } }) => op.inputs?.supply?.at)
      );
      for (const op of plan.ops.filter((o: { kind: string; inputs?: { site?: { room?: string } } }) => o.kind === "build" && o.inputs?.site?.room !== "W1N1")) {
        assert.isTrue(
          activeHaulSources.has(op.inputs.supply.at),
          `RCL${rung} remote build ${op.id} tapped unmined source ${op.inputs.supply.at}`
        );
        assert.isAtMost(op.inputs.supply.rate, 15, `RCL${rung} remote build ${op.id} over-sized supply rate`);
      }
    }
  });
});
