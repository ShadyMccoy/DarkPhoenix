/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { loadRoom, rank } = require("../../scripts/spawn-spots");

function coldStartBest(botFile: string, name: string): { sim: any; at: { x: number; y: number } } {
  const { terrain, points } = loadRoom(name);
  const at = rank(terrain, points).best;
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(name, terrain, [
    ...points.map((p: any) => (p.type === "controller" ? { ...p, owned: true, level: 1, progress: 0 } : { ...p })),
    { type: "spawn", name: "Spawn1", x: at.x, y: at.y, energy: 300 }
  ]);
  return { sim, at };
}

describe("ops opening jam (OPEN-1)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-opening-jam");

  it("W21N9 on the best spawn tile rots under 15% of mined energy by tick 4000", () => {
    const { sim, at } = coldStartBest(bot.file, "W21N9");
    runFor(sim, 4000);
    const { harvested, pileDecay, upgraded, built } = sim.getEnergyAudit("W21N9");
    const rotShare = harvested > 0 ? pileDecay / harvested : 0;
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isBelow(
      rotShare,
      0.15,
      `W21N9@(${at.x},${at.y}) rotted ${Math.round(pileDecay)}/${Math.round(harvested)} (${(rotShare * 100).toFixed(
        1
      )}%, useful=${Math.round(upgraded + built)})`
    );
  });
});
