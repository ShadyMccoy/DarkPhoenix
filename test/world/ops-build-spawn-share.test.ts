/* eslint-disable @typescript-eslint/no-explicit-any */
import * as path from "path";
import { assert } from "chai";
import { opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W43N23";
const WINDOW = 1600;

describe("ops builders have spawn time of their own", function () {
  this.timeout(120000);
  const bot = opsBot("ops-build-spawn-share");

  it("a real RCL4 room mid-build spends what it hauls home instead of piling it at the hub", () => {
    const snapshot = path.join(__dirname, "../fixtures/w43n23-t2000.json");
    const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false, audit: true });
    const audit = (key: string): number =>
      Array.from(new Set(Object.values<any>(sim.roomObjects).map(o => o.room as string))).reduce(
        (sum, room) => sum + ((sim.getEnergyAudit(room)[key] as number) ?? 0),
        0
      ) / WINDOW;
    sim.resetAudit();
    let building = 0;
    runFor(sim, WINDOW, () => {
      if (plan(sim, HOME).ops.some((o: any) => o.kind === "build")) building++;
    });
    const spent = audit("upgraded") + audit("built");
    assert.deepEqual(sim.errors, []);
    assert.isAbove(building, WINDOW / 2, "the room was not building");
    assert.isAtLeast(spent, 20, `spent ${spent.toFixed(1)} of ${audit("harvested").toFixed(1)} mined`);
    assert.isBelow(audit("pileDecay"), 12, `${audit("pileDecay").toFixed(1)} rots a tick`);
  });
});
