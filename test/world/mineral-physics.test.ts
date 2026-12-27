import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, find, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const DIG_EVERY_TICK = `module.exports.loop = () => {
  const c = Game.creeps.digger;
  if (c) c.harvest(c.room.find(FIND_MINERALS)[0]);
};`;
const WORK = 10;
const PERIOD = C.EXTRACTOR_COOLDOWN + 1;

function world(mineralAmount: number) {
  const sim = new FastSim({ botCode: DIG_EVERY_TICK });
  sim.addRoom("W0N0", BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6 },
    { type: "mineral", x: 30, y: 30, mineralType: "Z", mineralAmount },
    { type: "extractor", owned: true, x: 30, y: 30 },
    { type: "creep", name: "digger", x: 31, y: 30, body: Array(WORK).fill("work") }
  ]);
  return sim;
}

describe("gym 0: mineral physics", () => {
  it("an extractor gives one harvest every 6 ticks, 1 mineral per WORK", () => {
    const sim = world(35000);
    const dugAt: number[] = [];
    let last = 35000;
    runFor(sim, 100 * PERIOD, tick => {
      const now = find(sim, "mineral")!.mineralAmount;
      if (now < last) dugAt.push(tick);
      last = now;
    });
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(35000 - last, 100 * WORK * C.HARVEST_MINERAL_POWER);
    assert.deepEqual(
      dugAt,
      dugAt.map((_, i) => i * PERIOD)
    );
  });

  it("an empty mineral starts its 50,000-tick regeneration", () => {
    const sim = world(WORK);
    runFor(sim, 1);
    const emptied = sim.gameTime - 1;
    assert.equal(find(sim, "mineral")!.mineralAmount, 0);
    assert.equal(find(sim, "mineral")!.nextRegenerationTime, emptied + C.MINERAL_REGEN_TIME);
  });
});
