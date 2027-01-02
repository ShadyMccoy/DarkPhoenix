/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findCase, runClusterCase } = require("../sim/expandGyms");

describe("gym: LEND-SK-HUNTER (DARK-POOL-SPAWN Ph 2B)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-lend-sk-hunter");

  it("lend-sk-hunter-r6: W1N1 lends a boosted hunter to W1N2 so W1N2 mines W1N3 and W1N1 busy drops sharply", () => {
    const spec = findCase("lend-sk-hunter-r6");
    const r = runClusterCase(spec, { botFile: bot.file });
    // eslint-disable-next-line no-console
    console.log(
      `[lend-sk-hunter-r6] lent=${r.lentCreeps} lentHunters=${r.lentHunters} skKills=${r.skKills} ` +
        `donorBusy=${r.donorSpawnBusyPct}% targetBusy=${r.targetSpawnBusyPct}% R<8/t=${r.rclCpPerTick} err=${r.errors}`
    );
    assert.equal(r.errors, 0, "no bot errors");
    assert.isAtLeast(r.lentHunters, 1, `expected W1N1 to lend >= 1 hunter to W1N2 (got ${r.lentHunters})`);
    assert.isBelow(
      r.donorSpawnBusyPct,
      90,
      `expected W1N1 donor spawn busy to drop well below 98.9% baseline (got ${r.donorSpawnBusyPct}%)`
    );

    const sim = new FastSim({ botFile: bot.file, gclLevel: spec.gclLevel, logConsole: false, audit: true });
    spec.setup(sim);
    let sawW1N2MiningSk = false;
    let sawW1N1OwningSk = false;
    for (let i = 1; i <= 450; i++) {
      sim.tick();
      const plans = sim.globals?.opsPlans ?? {};
      const w1n1Ops: any[] = plans.W1N1?.ops ?? [];
      const w1n2Ops: any[] = plans.W1N2?.ops ?? [];
      if (w1n1Ops.some(o => o.kind === "hunt" && o.inputs?.room === "W1N3")) sawW1N1OwningSk = true;
      const skSourceIds = Object.values(sim.roomObjects)
        .filter((o: any) => o && o.room === "W1N3" && o.type === "source")
        .map((o: any) => `src:${o._id}`);
      if (w1n2Ops.some(o => o.kind === "mine" && skSourceIds.includes(o.inputs?.sourceNodeId))) {
        sawW1N2MiningSk = true;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isFalse(sawW1N1OwningSk, "W1N1 must NOT claim hunt:W1N3 at 2 hops when W1N2 is 1 hop away");
    assert.isTrue(sawW1N2MiningSk, "W1N2 must mine W1N3 SK sources once the lent hunter is boosted");
  });
});
