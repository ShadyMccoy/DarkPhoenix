import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

function fillerTarget(sim: any, room: string): number {
  const plan = sim.memoryData.opsPlans?.[room];
  const fill = (plan?.ops ?? []).find((o: any) => o.kind === "fill");
  return fill?.target ?? 0;
}

describe("ops filler-overkill-wire: demand-scaled filler count", function () {
  this.timeout(120000);
  const bot = opsBot("ops-filler-overkill");

  it("drops all 4 light-load stage-22.17 rooms from 2 fillers to 1 after replanning", () => {
    const sim = FastSim.loadSnapshot("test/fixtures/race/2x2/stage-22.17.json", {
      botFile: bot.file,
      logConsole: false
    });
    sim.run(60);
    assert.equal(sim.errors.length, 0, "no bot errors");
    for (const room of ["W0N0", "W0N1", "W1N0", "W1N1"]) {
      assert.equal(fillerTarget(sim, room), 1, `expected ${room} to hire 1 filler under light load`);
    }
  });

  for (const rung of [5, 6, 7, 8]) {
    it(`keeps 2 fillers on high-load 3x3v2-rcl${rung}-ss`, () => {
      const sim = FastSim.loadSnapshot(`test/fixtures/3x3v2-rcl${rung}-ss.json`, {
        botFile: bot.file,
        logConsole: false
      });
      sim.run(60);
      assert.equal(sim.errors.length, 0, "no bot errors");
      assert.equal(fillerTarget(sim, "W1N1"), 2, `expected RCL${rung} W1N1 to keep 2 fillers`);
    });
  }
});
