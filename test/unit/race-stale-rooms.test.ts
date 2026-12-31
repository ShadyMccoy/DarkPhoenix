/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { add3x3v2, CORNER } = require("../sim/world3x3v2");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { totalCp, ROOM_CP } = require("../sim/fastForward");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { race } = require("../../scripts/race-rcl8");

const NOOP = "module.exports.loop = function() {};\n";

describe("race-stale-rooms (refresh rooms and donePct after final skip / loop exit)", function () {
  this.timeout(15000);

  it("refreshes rooms and donePct when a fast-forward skip reaches --until and exits the loop", () => {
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

    const res = race(sim, {
      maxSimTicks: 5000,
      until: 10000,
      settle: 0,
      measure: 1000,
      waitForSpawns: 0,
      confirmLong: false
    });

    assert.equal(res.ticks, 10000);
    assert.equal(res.skips.length, 1);
    assert.equal(res.rooms.length, 1);
    assert.equal(res.rooms[0].level, ctrl.level);
    assert.equal(res.rooms[0].progress, ctrl.progress, "rooms[0].progress must reflect post-skip controller progress");
    const expectedDonePct = Number(((100 * totalCp(ctrl.level, ctrl.progress)) / ROOM_CP).toFixed(1));
    assert.equal(res.donePct, expectedDonePct, "donePct must reflect post-skip controller progress");
  });

  it("refreshes rooms and donePct when exiting on a non-sample tick without a skip", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER, rooms: [CORNER] });
    const ctrl = (Object.values(sim.roomObjects) as any[]).find(o => o.type === "controller" && o.room === CORNER);
    ctrl.level = 7;
    ctrl.progress = 0;
    const origTick = sim.tick.bind(sim);
    sim.tick = () => {
      ctrl.progress += 1000;
      sim.user.gcl += 1000;
      origTick();
    };

    const res = race(sim, { maxSimTicks: 25, until: 25, skip: false });
    assert.equal(res.ticks, 25);
    assert.equal(res.rooms[0].progress, ctrl.progress, "rooms[0].progress must reflect final tick progress");
    const expectedDonePct = Number(((100 * totalCp(ctrl.level, ctrl.progress)) / ROOM_CP).toFixed(1));
    assert.equal(res.donePct, expectedDonePct);
  });
});
