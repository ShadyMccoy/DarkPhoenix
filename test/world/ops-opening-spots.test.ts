/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { objects, opsBot, rangeTo, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { loadRoom } = require("../../scripts/spawn-spots");

function coldStart(botFile: string, name: string, spawn: { x: number; y: number }): any {
  const { terrain, points } = loadRoom(name);
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(name, terrain, [
    ...points.map((p: any) => (p.type === "controller" ? { ...p, owned: true, level: 1, progress: 0 } : { ...p })),
    { type: "spawn", name: "Spawn1", ...spawn, energy: 300 }
  ]);
  return sim;
}

const useful = (sim: any, name: string): number => {
  const { upgraded, built } = sim.getEnergyAudit(name);
  return upgraded + built;
};

describe("ops opening: where the first spawn stands", function () {
  this.timeout(120000);
  const bot = opsBot("ops-opening-spots");

  it("beside a source: miners without MOVE are born onto tiles touching both, and feed the spawn with no hauler", () => {
    const spawn = { x: 36, y: 19 };
    const sim = coldStart(bot.file, "W37N29", spawn);
    runFor(sim, 200);
    const sources = objects(sim).filter(o => o.type === "source");
    const still = objects(sim).filter(o => o.type === "creep" && o.body.every((p: any) => p.type !== "move"));
    assert.isNotEmpty(still, "no miner was born onto its post");
    for (const c of still) {
      assert.equal(rangeTo(c, spawn), 1);
      assert.isTrue(sources.some(s => rangeTo(s, c) === 1), `${c.name} at ${c.x},${c.y} touches no source`);
    }
    runFor(sim, 800);
    assert.isAtLeast(useful(sim, "W37N29"), 7000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("between a far source and a close controller: what is banked at the spawn reaches the controller", () => {
    const sim = coldStart(bot.file, "W23N3", { x: 11, y: 23 });
    runFor(sim, 1500);
    assert.isAtLeast(useful(sim, "W23N3"), 3000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("behind a narrow pass: loaded and empty haulers do not freeze each other", () => {
    const sim = coldStart(bot.file, "W3N5", { x: 33, y: 30 });
    runFor(sim, 1500);
    assert.isAtLeast(sim.roomSummary("W3N5").rcl, 2);
    assert.isAtLeast(useful(sim, "W3N5"), 2500);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
