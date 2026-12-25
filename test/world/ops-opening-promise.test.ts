/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { ROOM, room } from "../sim/openingWorld";
import { BORDERED_TERRAIN, opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ENERGY_REGEN_TIME, SOURCE_ENERGY_NEUTRAL_CAPACITY } = require("@screeps/common/lib/constants");

const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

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

  it("a remote source with no hauler or reserver yet is promised only its unreserved yield, and given it", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom("W1N1", OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: "s1", x: 10, y: 25 },
      { type: "source", _id: "s2", x: 30, y: 30 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);
    sim.addRoom("W2N1", OPEN, [{ type: "controller", x: 25, y: 10 }, { type: "source", _id: "r1", x: 40, y: 25 }]);
    let peak = 0;
    let last: unknown;
    const sums: Record<string, { planned: number; actual: number }> = {};
    for (let i = 0; i < 1500; i++) {
      sim.tick();
      const op = sim.memoryData.opsPlans?.W1N1?.ops.find((o: any) => o.id === "mine:src:r1");
      if (op) peak = Math.max(peak, op.score.gives[0].rate);
      const windows = sim.memoryData.opsVariance?.W1N1;
      if (!windows || windows === last) continue;
      last = windows;
      for (const v of windows) {
        const s = (sums[v.id] ??= { planned: 0, actual: 0 });
        s.planned += v.planned;
        s.actual += v.actual;
      }
    }
    assert.isAtMost(peak, SOURCE_ENERGY_NEUTRAL_CAPACITY / ENERGY_REGEN_TIME, "promised a reserved source's yield");
    assert.isAtLeast(share(sums["mine:src:r1"]), 0.9, "mined less than promised");
    const hauled = Object.keys(sums).find(id => id.startsWith("haul:src:r1->"));
    assert.isAtLeast(share(hauled ? sums[hauled] : undefined), 0.7, "hauled home less than promised");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a source with one open tile: one miner, promised what its own body mines", () => {
    const open = (x: number, y: number): boolean => (x === 40 && y === 25) || (x === 39 && y === 25);
    const walled = (x: number, y: number): boolean => Math.abs(x - 40) <= 1 && Math.abs(y - 25) <= 1 && !open(x, y);
    const terrain = BORDERED_TERRAIN.map((row, y) =>
      row
        .split("")
        .map((c, x) => (walled(x, y) ? "#" : c))
        .join("")
    );
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, terrain, [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: "s1", x: 10, y: 25 },
      { type: "source", _id: "s2", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);
    const mined = booked(sim, 1500)["mine:src:s2 energy"];
    const op = sim.memoryData.opsPlans[ROOM].ops.find((o: any) => o.id === "mine:src:s2");
    assert.equal(op.target, 1, "more miners than the source has tiles");
    assert.isAtLeast(share(mined), 0.95, `promised ${mined?.planned.toFixed(1)}, mined ${mined?.actual.toFixed(1)}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
