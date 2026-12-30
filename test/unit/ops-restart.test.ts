/** After a restart every walk is unknown, while the plans in Memory still stand. */
import { assert } from "chai";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const DUE = 0;

describe("ops after a restart", function () {
  this.timeout(30000);

  /** The tick each plan was made at, tick by tick from the restart, for a plan that is due. */
  const planTicks = (bucket: number, ticks: number): number[] => {
    const snap = path.resolve(__dirname, "../fixtures/remodel/3x3v2-rcl7-ss.json");
    const botFile = path.resolve(__dirname, "../../dist/ops-main.js");
    const sim = FastSim.loadSnapshot(snap, { botFile, logConsole: false, audit: false, bucket });
    sim.memoryData.opsPlans[HOME].tick = DUE;
    return Array.from({ length: ticks }, () => {
      sim.tick();
      assert.isAbove(sim.memoryData.opsPlans[HOME].ops.length, 0);
      return sim.memoryData.opsPlans[HOME].tick;
    });
  };

  it("with no CPU saved up the old plan stands until the walks are known, a few ticks later", () => {
    const ticks = planTicks(0, 20);
    assert.equal(ticks[0], DUE);
    assert.isAbove(ticks[ticks.length - 1], DUE);
  });

  it("with CPU saved up it plans at once", () => {
    assert.isAbove(planTicks(10000, 1)[0], DUE);
  });
});
