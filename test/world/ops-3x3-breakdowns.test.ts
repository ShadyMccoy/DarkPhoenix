import { assert } from "chai";
import * as path from "path";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { bankEnergyOf, profitScore } = require("../sim/profit");

const HOME = "W1N1";
const LEAD = 200;
const FLOOR = 25;

/** Each row is a place a 3x3 run broke down, frozen just before it did. */
const BREAKDOWNS = [
  { name: "upgraders outgrown by their own design", from: 2401, ticks: 1800 }
];

describe("ops 3x3 breakdowns: profit (CP + construction + bank) a tick", function () {
  this.timeout(300000);
  const bot = opsBot("ops-3x3-breakdowns");

  for (const c of BREAKDOWNS) {
    const start = c.from + LEAD;
    it(`${c.name}: at least ${FLOOR} over ticks ${start}-${start + c.ticks}`, () => {
      const snapshot = path.join(__dirname, `../fixtures/3x3-t${c.from}.json`);
      const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false });
      sim.run(LEAD);
      let built = 0;
      sim.onCreepAction = (_creep: unknown, action: string, delta: number) => {
        if (action === "build") built -= delta;
      };
      const cp = sim.roomSummary(HOME).totalCp;
      const bankStart = bankEnergyOf(sim.roomObjects, HOME);
      sim.run(c.ticks);
      const summary = sim.roomSummary(HOME);
      const upgraded = summary.totalCp - cp;
      const bankEnd = bankEnergyOf(sim.roomObjects, HOME);
      const profit = profitScore({ cp: upgraded, built, bankStart, bankEnd, rcl: summary.rcl });
      assert.equal(sim.errors.length, 0);
      assert.isAtLeast(
        profit / c.ticks,
        FLOOR,
        `CP ${upgraded} + construction ${built} + bank (${bankStart} -> ${bankEnd})`
      );
    });
  }
});
