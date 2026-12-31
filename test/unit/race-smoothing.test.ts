/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { add3x3v2, CORNER } = require("../sim/world3x3v2");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { race, averageRates, LONGEST_SKIP, LONG_SKIP, CONFIRM_SPREAD } = require("../../scripts/race-rcl8");

const NOOP = "module.exports.loop = function() {};\n";

describe("race-smoothing (long-skip confirmation, LONGEST_SKIP cap, per-skip checkpoint)", function () {
  this.timeout(15000);

  it("averageRates computes tick-weighted averages across windows", () => {
    const avg = averageRates([
      { ticks: 1000, gcl: 40, built: 2, intentCpu: 4, rooms: { W0N0: { cp: 10, bank: 1 } } },
      { ticks: 3000, gcl: 52, built: 0, intentCpu: 6, rooms: { W0N0: { cp: 22, bank: -1 } } }
    ]);
    assert.equal(avg.ticks, 4000);
    assert.approximately(avg.gcl, 49, 1e-9);
    assert.approximately(avg.built, 0.5, 1e-9);
    assert.approximately(avg.intentCpu, 5.5, 1e-9);
    assert.approximately(avg.rooms.W0N0.cp, 19, 1e-9);
    assert.approximately(avg.rooms.W0N0.bank, -0.5, 1e-9);
  });

  it("requires 2 agreeing windows for long skips (>=30k), caps at 150k, and saves on every skip", () => {
    assert.equal(LONGEST_SKIP, 150000);
    assert.equal(LONG_SKIP, 30000);
    assert.equal(CONFIRM_SPREAD, 0.04);

    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER, rooms: [CORNER] });
    const ctrl = (Object.values(sim.roomObjects) as any[]).find(o => o.type === "controller" && o.room === CORNER);
    ctrl.level = 7;
    ctrl.progress = 0;
    const origTick = sim.tick.bind(sim);
    sim.tick = () => {
      ctrl.progress += 10;
      sim.user.gcl += 10;
      origTick();
    };
    const saves: number[] = [];
    const res = race(sim, {
      maxSimTicks: 5000,
      settle: 0,
      measure: 1000,
      waitForSpawns: 0,
      save: (_w: any, at: any) => saves.push(at.skips.length)
    });
    assert.isAtLeast(res.skips.length, 1);
    assert.isAtMost(res.skips[0].ticks, LONGEST_SKIP);
    assert.equal(res.skips[0].ticks, 100000, "2 agreeing 1000t windows cap at 50 * 2000 = 100000");
    assert.include(saves, 1, "opt.save must fire after every skip");
  });

  it("takes a 3rd window when the first two differ by more than CONFIRM_SPREAD (4%)", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER, rooms: [CORNER] });
    const ctrl = (Object.values(sim.roomObjects) as any[]).find(o => o.type === "controller" && o.room === CORNER);
    ctrl.level = 7;
    ctrl.progress = 0;
    let n = 0;
    const origTick = sim.tick.bind(sim);
    sim.tick = () => {
      n += 1;
      const inc = n <= 1000 ? 10 : n <= 2000 ? 12 : 11;
      ctrl.progress += inc;
      sim.user.gcl += inc;
      origTick();
    };
    const res = race(sim, { maxSimTicks: 3100, settle: 0, measure: 1000, waitForSpawns: 0 });
    assert.equal(res.skips.length, 1);
    assert.equal(res.skips[0].at, 3010, "disagreeing 10 vs 12 (+18%) must wait for 3rd window (from tick 10)");
    assert.equal(res.skips[0].ticks, LONGEST_SKIP, "3 * 1000 * 50 = 150000 matches LONGEST_SKIP");
  });
});
