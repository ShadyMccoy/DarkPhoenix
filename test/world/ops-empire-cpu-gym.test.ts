/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as path from "path";
import { WAKE_A_TICK } from "../../src/ops/waking";

const { FastSim } = require("../sim/fastSim");
const { addEmpireCpuWorld, RAW_MINERALS } = require("../sim/worldEmpireCpu");
const { parseArgs, runEmpireCpuGym, formatEmpireReport } = require("../../scripts/gym-cpu-empire");

const BOT_FILE = path.resolve(__dirname, "../../dist/ops-main.js");

describe("50 / 100 owned-room (50% map owned) Empire CPU gym", function () {
  this.timeout(120000);

  it("constructs a 10x10 (50/100 owned, 50%) and 20x10 (100/200 owned, 50%) checkerboard world with symmetric exits", () => {
    const sim50 = new FastSim({ botFile: BOT_FILE, gclLevel: 50, logConsole: false });
    const w50 = addEmpireCpuWorld(sim50, { ownedCount: 50, seeded: false });
    assert.equal(w50.roomCount, 100);
    assert.equal(w50.ownedCount, 50);
    assert.equal(w50.remoteCount, 50);
    assert.equal(w50.ownedRatio, 0.5);
    assert.sameMembers(Object.keys(w50.minerals), RAW_MINERALS);

    const sim100 = new FastSim({ botFile: BOT_FILE, gclLevel: 100, logConsole: false });
    const w100 = addEmpireCpuWorld(sim100, { ownedCount: 100, seeded: false });
    assert.equal(w100.roomCount, 200);
    assert.equal(w100.ownedCount, 100);
    assert.equal(w100.remoteCount, 100);
    assert.equal(w100.ownedRatio, 0.5);
  });

  it("parses CLI options for --owned 50/100, --grid, --ticks, --bucket, and --no-claim", () => {
    const opts = parseArgs(["--owned", "100", "--ticks", "15", "--bucket", "2000", "--no-claim"]);
    assert.equal(opts.ownedCount, 100);
    assert.equal(opts.ticks, 15);
    assert.equal(opts.bucket, 2000);
    assert.isFalse(opts.claimRooms);
  });

  it("wakes 50 owned colonies (100 rooms, 50% owned) with staggered cold startup, zero errors, and a populated Op CPU Budget Report", () => {
    const res = runEmpireCpuGym({
      botFile: BOT_FILE,
      ownedCount: 50,
      width: null,
      height: null,
      level: 5,
      mixedRcl: false,
      seeded: true,
      claimRooms: true,
      ticks: 10,
      maxWakeTicks: 40,
      cpuLimit: 300,
      bucket: 5000,
      fog: true,
      json: false
    });

    assert.equal(res.simErrors.length, 0, res.simErrors[0] || "unexpected sim error");
    assert.equal(res.loopErrors.length, 0);
    assert.equal(res.world.ownedCount, 50);
    assert.equal(res.world.roomCount, 100);
    assert.isNotNull(res.coldWake.ticksToAllAwake, "all 50 owned rooms should wake within maxWakeTicks");
    // Staggered cold wake: tick 1 must wake at most WAKE_A_TICK (4) rooms, never all 50 at once.
    assert.isAtMost(res.coldWake.timeline[0].plannedRooms, WAKE_A_TICK);

    const summary = res.budgetSummary;
    assert.equal(summary.ticks, 10);
    assert.equal(summary.owned, 50);
    assert.equal(summary.awake, 50);
    assert.isAbove(summary.creeps, 200);
    assert.isAbove(summary.opsActualCpu, 0);
    assert.isAbove(summary.opsPlannedCpu, 0);
    assert.isAbove(summary.byKind.length, 2);

    const reportText = formatEmpireReport(res);
    assert.include(reportText, "50/100 rooms owned (50.0%)");
    assert.include(reportText, "Op CPU Budget Report");
    assert.include(reportText, "mine");
  });
});
