import { assert } from "chai";
import * as path from "path";
import { opsBot, plan } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const TICKS = 400;
const STREAK_CAP = 100;
const CARGO_CAP = 40000;

describe("ops orphans: a creep whose op left the plan is never frozen with its cargo", function () {
  this.timeout(300000);
  const bot = opsBot("ops-orphans");

  it(`3x3 t13001: only a waiting bridge hauler may idle outside the plan, and never with cargo`, () => {
    const snapshot = path.join(__dirname, "../fixtures/3x3-t13001.json");
    const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false });
    const streak: Record<string, number> = {};
    let worst = 0;
    let worstName = "";
    let lockedCargo = 0;
    let orphanTicks = 0;
    for (let t = 0; t < TICKS; t++) {
      sim.tick();
      const ops = plan(sim, HOME)?.ops;
      if (!ops) continue;
      const ids = new Set<string>(ops.map((o: any) => o.id));
      for (const o of Object.values<any>(sim.roomObjects)) {
        if (!o || o.type !== "creep" || o.spawning) continue;
        const job: string | undefined = sim.memoryData.creeps?.[o.name]?.job;
        const held = job !== undefined && /^haul:spawn:.*->ctrl:/.test(job);
        const loaded = (o.store?.energy ?? 0) > 0;
        if (job && !ids.has(job) && (loaded || !held)) {
          orphanTicks++;
          lockedCargo += o.store?.energy ?? 0;
          streak[o.name] = (streak[o.name] ?? 0) + 1;
          if (streak[o.name] > worst) {
            worst = streak[o.name];
            worstName = o.name;
          }
        } else streak[o.name] = 0;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isBelow(worst, STREAK_CAP, `${worstName} stayed orphaned ${worst} ticks (${orphanTicks} orphan creep-ticks)`);
    assert.isBelow(lockedCargo, CARGO_CAP, `${lockedCargo} energy-ticks of cargo sat on orphans`);
  });
});
