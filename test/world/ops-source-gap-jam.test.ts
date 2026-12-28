import { assert } from "chai";
import { objects, opsBot, runUntil } from "../sim/opsWorld";
import { OUTPOST, addOutpost } from "../sim/keeperWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const MINER = ["work", "work", "carry", "move"];
const HAULER = ["carry", "carry", "carry", "move", "move", "move"];

/** Where the live creeps stood at tick 80018567, 860 ticks after they left home. */
const MINERS = [
  [45, 31],
  [44, 31]
];
const HAULERS = [
  [46, 29],
  [45, 29],
  [46, 30],
  [47, 30],
  [45, 30],
  [44, 30],
  [46, 31],
  [47, 31],
  [48, 31]
];

function jammedGap(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false });
  addOutpost(sim);
  const source = objects(sim).find(o => o.type === "source" && o.room === OUTPOST.away)!;
  const creeps: Record<string, { job: string; opRoom: string }> = {};
  const crew = (tag: string, spots: number[][], body: string[], job: string) =>
    spots.map(([x, y], i) => {
      const name = `${tag}${i}`;
      creeps[name] = { job, opRoom: OUTPOST.home };
      return { type: "creep", name, x, y, body };
    });
  sim.addRoomObjects(OUTPOST.away, [
    ...crew("mine", MINERS, MINER, `mine:src:${source._id}`),
    ...crew("haul", HAULERS, HAULER, `haul:src:${source._id}->spawn:${OUTPOST.home}`)
  ]);
  sim.memoryData.creeps = creeps;
  return { sim, source };
}

describe("ops source gap jam", function () {
  this.timeout(60000);
  const bot = opsBot("ops-source-gap-jam");

  it("a miner gets to its source through haulers waiting in a one-tile gap", () => {
    const { sim, source } = jammedGap(bot.file);
    const dug = runUntil(sim, 40, () => source.energy < source.energyCapacity);
    const at = objects(sim)
      .filter(o => o.type === "creep" && /^mine\d/.test(o.name))
      .map(o => `${o.name} ${o.room} ${o.x},${o.y}`);
    assert.isTrue(dug, `source still full after 40 ticks: ${at.join("; ")}`);
    assert.deepEqual(sim.errors, []);
  });
});
