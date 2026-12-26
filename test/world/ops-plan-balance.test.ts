/* eslint-disable @typescript-eslint/no-explicit-any */
import * as path from "path";
import { assert } from "chai";
import { opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W43N23";
const SPAWN_PARTS_ET = 1 / 3;

const total = (ops: any[], of: (op: any) => number): number => ops.reduce((sum, op) => sum + of(op), 0);

describe("ops plans balance", function () {
  this.timeout(120000);
  const bot = opsBot("ops-plan-balance");

  it("a room mid-build plans a use for what it mines, and no more bodies than its spawn can make", () => {
    const snapshot = path.join(__dirname, "../fixtures/w43n23-t2000.json");
    const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false });
    let [plans, mined, used, load, last] = [0, 0, 0, 0, -1];
    runFor(sim, 1600, () => {
      const { ops, tick } = plan(sim, HOME);
      if (tick === last) return;
      last = tick;
      plans++;
      mined += total(ops, op => (op.kind === "mine" ? op.score.gives[0].rate : 0));
      used += total(ops, op =>
        op.kind === "spawn"
          ? op.score.energyEt
          : op.kind === "upgrade" || op.kind === "build"
          ? Math.min(op.score.gives[0].rate, op.inputs.supply.rate)
          : 0
      );
      load += total(ops, op => (op.kind === "spawn" ? op.score.spawnPartsEt : 0)) / SPAWN_PARTS_ET;
    });
    assert.deepEqual(sim.errors, []);
    const [minedEt, usedEt, share] = [mined / plans, used / plans, load / plans];
    assert.isAtLeast(usedEt, 0.85 * minedEt, `plans mine ${minedEt.toFixed(1)} and use ${usedEt.toFixed(1)}`);
    assert.isAtMost(share, 1, `plans book ${(100 * share).toFixed(0)}% of the spawn`);
  });
});
