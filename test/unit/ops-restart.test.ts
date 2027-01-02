/** After a restart opsPlans lives on module heap, so legacy Memory.opsPlans is cleared and empty heap plans via atOnce. */
import { assert } from "chai";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const DUE = 0;

describe("ops after a restart", function () {
  this.timeout(30000);

  /** The tick each plan was made at, tick by tick from the restart. */
  const planTicks = (bucket: number, ticks: number): number[] => {
    const snap = path.resolve(__dirname, "../fixtures/remodel/3x3v2-rcl7-ss.json");
    const botFile = path.resolve(__dirname, "../../dist/ops-main.js");
    const sim = FastSim.loadSnapshot(snap, { botFile, logConsole: false, audit: false, bucket });
    if (sim.memoryData.opsPlans?.[HOME]) sim.memoryData.opsPlans[HOME].tick = DUE;
    return Array.from({ length: ticks }, () => {
      sim.tick();
      assert.isUndefined(sim.memoryData.opsPlans, "legacy Memory.opsPlans must be cleared");
      assert.isAbove(sim.globals.opsPlans[HOME].ops.length, 0);
      return sim.globals.opsPlans[HOME].tick;
    });
  };

  it("with no CPU saved up a cold reset with empty heap plans immediately via atOnce", () => {
    const ticks = planTicks(0, 5);
    assert.isAbove(ticks[0], DUE);
    assert.isAbove(ticks[ticks.length - 1], DUE);
  });

  it("with CPU saved up it plans at once", () => {
    assert.isAbove(planTicks(10000, 1)[0], DUE);
  });
});
