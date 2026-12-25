/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { ROOM, room } from "../sim/openingWorld";
import { BORDERED_TERRAIN, opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/** Every ledger window the room closes over `ticks`, summed per op line. */
function booked(sim: any, ticks: number): Record<string, { planned: number; actual: number }> {
  const sums: Record<string, { planned: number; actual: number }> = {};
  let last: unknown;
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    const windows = sim.memoryData.opsVariance?.[ROOM];
    if (!windows || windows === last) continue;
    last = windows;
    for (const v of windows) {
      for (const line of [v, ...v.also]) {
        const s = (sums[`${v.id} ${line.good}`] ??= { planned: 0, actual: 0 });
        s.planned += line.planned;
        s.actual += line.actual;
      }
    }
  }
  return sums;
}

const share = (s: { planned: number; actual: number } | undefined): number =>
  s && s.planned > 0 ? s.actual / s.planned : 0;

describe("ops opening promises", function () {
  this.timeout(120000);
  const bot = opsBot("ops-opening-promise");

  it("a miner's first windows: the mine op promises no energy before its miner is on the source", () => {
    const sim = room(bot.file, 2, 300);
    const sums = booked(sim, 700);
    const mined = ["s1", "s2"].map(s => sums[`mine:src:${s} energy`]);
    assert.isAtLeast(
      Math.min(...mined.map(share)),
      0.9,
      `promised ${mined.map(m => m && m.planned.toFixed(1)).join(", ")} against ${mined.map(m => m && m.actual.toFixed(1)).join(", ")}`
    );
    assert.isBelow(share(sums["spawn:mine:src:s2 crew"]), 1, "the late miner is nobody's miss");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  for (const dist of [10, 20, 30]) {
    it(`a hauler ${dist} tiles from its source delivers what it promised`, () => {
      const sim = new FastSim({ botFile: bot.file, logConsole: false });
      sim.addRoom(ROOM, BORDERED_TERRAIN, [
        { type: "controller", x: 8, y: 10, owned: true, level: 2, progress: 0 },
        { type: "source", _id: "s1", x: 8 + dist, y: 25 },
        { type: "spawn", name: "Spawn1", x: 8, y: 25, energy: 300 }
      ]);
      const hauled = booked(sim, 1200)[`haul:src:s1->spawn:${ROOM} energy`];
      assert.isAtLeast(share(hauled), 0.85, `promised ${hauled?.planned.toFixed(1)}, hauled ${hauled?.actual.toFixed(1)}`);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }
});
