/** Rooms that stop dead: the crew is alive, energy lies on the ground, and nothing reaches the spawn. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

describe("backlog: stall", function () {
  this.timeout(120000);
  const bot = opsBot("ops-stall");

  // Shrunk from the real room W3N5 (shard3), RCL4 from a cold start: stuck from tick 503 until its crew died of age.
  it("B07 the only hauler serves the source that is mined, so the spawn can hire again", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "near", x: 33, y: 25 },
      { type: "source", _id: "mined", x: 8, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20),
      { type: "creep", name: "miner", body: ["work", "work", "work", "work", "work", "move"], x: 9, y: 25 },
      { type: "creep", name: "hauler", body: ["carry", "carry", "carry", "move", "move", "move"], x: 12, y: 25 },
      { type: "creep", name: "filler", body: ["carry", "carry", "carry", "move", "move", "move"], x: 24, y: 26 }
    ]);
    sim.memoryData.creeps = {
      miner: { job: "mine:src:mined", arrived: true },
      hauler: { job: `haul:src:mined->spawn:${ROOM}` },
      filler: { job: `fill:spawn:${ROOM}`, arrived: true }
    };
    const creeps = (): any[] => objects(sim).filter(o => o.type === "creep");
    const hired = runUntil(sim, 400, () => creeps().length > 3);
    const pick = sim.memoryData.opsSpawn[ROOM];
    assert.isTrue(
      hired,
      `nobody hired in 400 ticks: hauler on ${sim.memoryData.creeps.hauler.job}, ` +
        `spawn waits for ${pick.order} at ${pick.queue[0].cost} with ${pick.energy}`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
