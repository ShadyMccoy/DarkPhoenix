/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { opsBot, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

describe("ops opening bridge (OPEN-7)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-opening-bridge");

  it("south-of-spawn dual-source room routes both sources via bridge and reaches RCL2 within 600 ticks", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, ".".repeat(2500), [
      { _id: "c1", type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { _id: "s1", type: "source", x: 10, y: 40 },
      { _id: "s2", type: "source", x: 40, y: 40 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);

    let firstUp = 0;
    const hitRcl2 = runUntil(sim, 600, () => {
      const s = sim.roomSummary(ROOM);
      if (!firstUp && (s.totalCp > 0 || s.rcl >= 2)) firstUp = sim.gameTime;
      return s.rcl >= 2;
    });
    const rcl2Tick = sim.gameTime;
    assert.isTrue(hitRcl2, `still RCL1 at tick ${rcl2Tick} (firstUp=${firstUp}, cp=${sim.roomSummary(ROOM).totalCp})`);
    assert.isAtMost(firstUp, 560, `first upgrade delayed to tick ${firstUp}`);

    runFor(sim, 1000 - sim.gameTime);
    assert.isAtLeast(sim.roomSummary(ROOM).totalCp, 2000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
