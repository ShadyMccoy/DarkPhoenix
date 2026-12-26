/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as path from "path";
import { haulerBodyFor } from "../../src/sizing";
import { objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SNAPSHOT = path.join(__dirname, "../fixtures/3x3-t36000.json");

/** The 3x3 world at RCL6 with a relay standing by the east exit and a third link still to place. */
describe("ops relays are planned as routes", function () {
  this.timeout(120000);
  const bot = opsBot("ops-relay-planning");
  const load = (): any => FastSim.loadSnapshot(SNAPSHOT, { botFile: bot.file, logConsole: false });

  it("a hauler that ends at a relay is sized for the walk to the relay", () => {
    const sim = load();
    for (let i = 0; i < 30; i++) sim.tick();
    const hauls = plan(sim, HOME).ops.filter(
      (o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.toNodeId.startsWith("relay:")
    );
    assert.isNotEmpty(hauls, "nothing hauls to the standing relay");
    for (const { id, kind, body, inputs } of hauls) {
      const fits = haulerBodyFor(inputs.supply.rate, inputs.dist, 2300, kind === "roadHaul", false)!;
      assert.isAtMost(body.carry, fits.carry, `${id as string} is sized for a longer walk than ${inputs.dist as number}`);
    }
  });

  it("the third link frees the spawn time to keep an eleventh source mined", () => {
    const sim = load();
    const links = (): any[] => objects(sim).filter(o => o.type === "link");
    assert.isTrue(runUntil(sim, 1200, () => links().length === 3), "no third link was built");
    runFor(sim, 500);
    let mined = 0;
    runFor(sim, 400, () => (mined += plan(sim, HOME).ops.filter((o: any) => o.kind === "mine").length / 400));
    assert.isAtLeast(mined, 10.9, `${mined.toFixed(1)} sources planned on average`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
