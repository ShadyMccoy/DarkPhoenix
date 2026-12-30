/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { LONG_HAUL_HOME, LONG_HAUL_WALKS, addLongHaul } from "../sim/longHaulWorld";
import { objects, opsBot, plan } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

describe("ops long haul map", function () {
  this.timeout(60000);
  const bot = opsBot("ops-long-haul");

  it("the bot plans the six sources E1S24 mined on shard0, at the walks and rates it measured there", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    addLongHaul(sim);
    sim.tick();
    const rooms = new Map(objects(sim).map(o => [`src:${o._id as string}`, o.room as string]));
    const mines = plan(sim, LONG_HAUL_HOME).ops.filter((o: any) => o.kind === "mine") as any[];
    const walks: Record<string, number[]> = {};
    for (const { inputs } of mines) {
      const room = rooms.get(inputs.sourceNodeId)!;
      walks[room] = [...(walks[room] ?? []), inputs.crew.walk].sort((a, b) => a - b);
      assert.equal(inputs.sourceRate, room === LONG_HAUL_HOME ? 10 : 5, room);
    }
    assert.deepEqual(walks, LONG_HAUL_WALKS);
    assert.deepEqual(sim.errors, []);
  });
});
