import { assert } from "chai";
import { BORDERED_TERRAIN, opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const WORKMAN = ["work", "carry", "move", "move"];
const HAULER = ["carry", "carry", "carry", "move", "move", "move"];

/** RCL2 just reached: the RCL1 workmen lost their job, the first hauler lives, an extension site stands. */
function opening(botFile: string, banked: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 0 },
    { type: "constructionSite", x: 23, y: 23, structureType: "extension" },
    ...(banked > 0 ? [{ type: "energy", x: 26, y: 27, energy: banked }] : []),
    { type: "creep", name: "w1", body: WORKMAN, x: 30, y: 25 },
    { type: "creep", name: "w2", body: WORKMAN, x: 30, y: 26 },
    { type: "creep", name: "h1", body: HAULER, x: 38, y: 25 }
  ]);
  sim.memoryData.creeps = {
    w1: { job: "work:src:gone" },
    w2: { job: "work:src:gone" },
    h1: { job: "haul:src:s1->spawn:W0N0", arrived: true }
  };
  return sim;
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";

describe("ops orphaned workmen", function () {
  this.timeout(120000);
  const bot = opsBot("ops-orphan-workmen");

  it("with nothing banked at the spawn, orphaned workmen mine instead of waiting to build", () => {
    const sim = opening(bot.file, 0);
    sim.tick();
    assert.exists(
      plan(sim, ROOM).ops.find((o: any) => o.kind === "build"),
      "the scenario needs a build op to tempt them"
    );
    let harvested = 0;
    sim.onCreepAction = (creep: any, action: string, delta: number) => {
      if (action === "harvest" && /^w\d/.test(creep.name)) harvested += delta;
    };
    runFor(sim, 150);
    const jobs = ["w1", "w2"].map(n => jobOf(sim, n));
    assert.isTrue(
      jobs.every(j => j.startsWith("mine:")),
      `workmen took ${jobs.join(", ")} while the spawn had nothing to give a sink`
    );
    assert.isAbove(harvested, 0, "the workmen never harvested");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("with energy banked at the spawn, orphaned workmen build", () => {
    const sim = opening(bot.file, 500);
    sim.tick();
    const jobs = ["w1", "w2"].map(n => jobOf(sim, n));
    assert.isTrue(
      jobs.some(j => j.startsWith("build:")),
      `workmen took ${jobs.join(", ")} with 500 energy banked beside the site`
    );
  });
});
