import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, rangeTo, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const S1 = { _id: "s1", x: 40, y: 25 };
const PLAIN_MINER = ["work", "work", "work", "work", "work", "move"];
const LINK_MINER = ["work", "work", "work", "work", "work", "carry", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];

/**
 * An RCL5 colony the moment s1's link is finished. The only tile beside both the
 * source and its link is the container, and `miner` stands on it.
 */
function handover(botFile: string, miner: string[]) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
    { type: "link", x: 23, y: 12 },
    { type: "source", ...S1 },
    { type: "container", x: 39, y: 24, energy: 0 },
    { type: "link", x: 38, y: 23 },
    { type: "source", _id: "s2", x: 10, y: 25 },
    { type: "container", x: 11, y: 24, energy: 0 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(30, { level: 5, energy: 50 }),
    { type: "creep", name: "m1", body: miner, x: 39, y: 24, ttl: 700 },
    { type: "creep", name: "h1", body: HAULER, x: 36, y: 24 },
    { type: "creep", name: "m2", body: PLAIN_MINER, x: 11, y: 24 },
    { type: "creep", name: "h2", body: HAULER, x: 14, y: 24 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 }
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
    m2: { job: "mine:src:s2", arrived: true },
    h2: { job: "haul:src:s2->spawn:W0N0", arrived: true },
    f1: { job: "fill:spawn:W0N0", arrived: true }
  };
  return sim;
}

const fromS1 = (sim: any) =>
  plan(sim, ROOM).ops.filter((o: any) => o.kind !== "spawn" && o.inputs?.supply?.at === "src:s1");

describe("ops source link handover", function () {
  this.timeout(120000);
  const bot = opsBot("ops-link-handover");

  it("a miner without CARRY on the link's spot: the source stays hauled", () => {
    const sim = handover(bot.file, PLAIN_MINER);
    sim.tick();
    assert.deepEqual(
      fromS1(sim).map((o: any) => o.kind),
      ["haul"],
      "s1 wired to a link nobody can fill"
    );
  });

  it("a miner without CARRY on the link's spot: its replacement carries", () => {
    const sim = handover(bot.file, PLAIN_MINER);
    sim.tick();
    const mine = plan(sim, ROOM).ops.find((o: any) => o.id === "mine:src:s1");
    assert.isAtLeast(mine.body.carry, 1);
  });

  it("a miner without CARRY on the link's spot: nothing piles up at the source", () => {
    const sim = handover(bot.file, PLAIN_MINER);
    let worst = 0;
    runFor(sim, 400, () => {
      const lying = objects(sim)
        .filter(o => (o.type === "energy" || o.type === "container") && rangeTo(o, S1) <= 1)
        .reduce((sum, o) => sum + (o.type === "energy" ? o.energy : o.store.energy ?? 0), 0);
      worst = Math.max(worst, lying);
    });
    assert.isAtMost(worst, 1000, "energy lying at s1");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a carrying miner on the link's spot: the source fires its link", () => {
    const sim = handover(bot.file, LINK_MINER);
    sim.tick();
    assert.include(
      fromS1(sim).map((o: any) => o.kind),
      "link"
    );
  });
});
