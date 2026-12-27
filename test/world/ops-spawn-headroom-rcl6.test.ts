import * as path from "path";
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

function jitterAges(sim: any, start: number): void {
  let seed = start * 7919 + 1;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  if (start === 0) return;
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o?.type === "creep" && o.ageTime) o.ageTime += Math.floor((rnd() - 0.5) * 120);
  }
}

function measureRcl6(botFile: string, start: number) {
  const snapshot = path.join(__dirname, "../fixtures/3x3-rcl6.json");
  const sim = FastSim.loadSnapshot(snapshot, { botFile, logConsole: false, audit: true });
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o && o.room === HOME && o.type === "container" && o.hitsMax !== undefined) {
      o.hits = o.hitsMax;
    }
  }
  jitterAges(sim, start);
  sim.run(1500);
  const rooms = Array.from(
    new Set(
      Object.values(sim.roomObjects)
        .filter((o: any) => Boolean(o))
        .map((o: any) => o.room as string)
    )
  );
  sim.resetAudit();
  const cp0 = sim.roomSummary(HOME).totalCp;
  let sinkWork = 0;
  let samples = 0;
  const win = 1500;

  for (let t = 0; t < win; t++) {
    sim.tick();
    if (t % 50 === 0) {
      samples++;
      for (const id in sim.roomObjects) {
        const c = sim.roomObjects[id];
        if (!c || c.type !== "creep" || c.spawning) continue;
        const job: string = sim.memoryData.creeps?.[c.name ?? ""]?.job ?? "";
        if (job.startsWith("upgrade:") || job.startsWith("build:")) {
          const body = c.body ?? [];
          for (let bi = 0; bi < body.length; bi++) {
            if (body[bi].type === "work") sinkWork++;
          }
        }
      }
    }
  }

  let harvested = 0;
  let built = 0;
  for (const room of rooms) {
    const audit = sim.getEnergyAudit(room);
    harvested += audit.harvested ?? 0;
    built += audit.built ?? 0;
  }

  return {
    spentEt: (sim.roomSummary(HOME).totalCp - cp0 + built) / win,
    harvestEt: harvested / win,
    sinkWork: sinkWork / Math.max(1, samples),
    errors: sim.errors as string[]
  };
}

describe("ops spawn headroom (W6-18): RCL6 multi-start", function () {
  this.timeout(300000);
  const bot = opsBot("ops-spawn-headroom-rcl6");

  it("3x3-rcl6: over three starts, mines >= 95 e/t and upgrades plus builds >= 55 e/t without route-flip starvation", () => {
    const runs = [0, 1, 2].map(start => measureRcl6(bot.file, start));
    assert.deepEqual(
      runs.flatMap(r => r.errors),
      []
    );
    const harvestEt = mean(runs.map(r => r.harvestEt));
    const sinkWork = mean(runs.map(r => r.sinkWork));
    const spentEt = mean(runs.map(r => r.spentEt));
    assert.isAtLeast(harvestEt, 95, `RCL6 mined ${harvestEt.toFixed(1)} e/t`);
    assert.isAtLeast(sinkWork, 78, `RCL6 upgrader and builder WORK ${sinkWork.toFixed(1)}`);
    assert.isAtLeast(spentEt, 55, `RCL6 upgraded and built ${spentEt.toFixed(2)} e/t`);
  });
});
