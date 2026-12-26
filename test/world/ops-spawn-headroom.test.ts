import * as path from "path";
import { OpPlan } from "../../src/ops/types";
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

interface SimPart {
  type: string;
}

interface SimObj {
  type: string;
  room: string;
  name?: string;
  spawning?: unknown;
  ageTime?: number;
  body?: SimPart[];
  hits?: number;
  hitsMax?: number;
}

interface SimSummary {
  totalCp: number;
  rcl: number;
}

interface SimAudit {
  harvested?: number;
  pileDecay?: number;
}

interface FastSimInstance {
  roomObjects: Record<string, SimObj | undefined>;
  memoryData: {
    creeps?: Record<string, { job?: string } | undefined>;
    opsPlans?: Record<string, OpPlan | undefined>;
  };
  errors: string[];
  tick(): void;
  run(ticks: number): void;
  resetAudit(): void;
  getEnergyAudit(room: string): SimAudit;
  roomSummary(room: string): SimSummary;
}

interface FastSimCtor {
  loadSnapshot(file: string, opts: { botFile: string; logConsole: boolean; audit: boolean }): FastSimInstance;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-call
const { FastSim } = require("../sim/fastSim") as { FastSim: FastSimCtor };

const HOME = "W1N1";

interface WindowStats {
  cpEt: number;
  harvestEt: number;
  spawnBusy: number;
  upWork: number;
  opsCount: number;
  errors: string[];
}

/** Shifts creep ages by up to 60 ticks either way, so each start is a different draw. */
function jitterAges(sim: FastSimInstance, start: number): void {
  let seed = start * 7919 + 1;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  if (start === 0) return;
  for (const o of Object.values(sim.roomObjects)) {
    if (o?.type === "creep" && o.ageTime) o.ageTime += Math.floor((rnd() - 0.5) * 120);
  }
}

const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

function measureFixture(botFile: string, fixture: string, settle: number, win: number, start = 0): WindowStats {
  const snapshot = path.join(__dirname, "../fixtures", fixture);
  const sim = FastSim.loadSnapshot(snapshot, { botFile, logConsole: false, audit: true });
  for (const o of Object.values(sim.roomObjects)) {
    if (o && o.room === HOME && o.type === "container" && o.hitsMax !== undefined) {
      o.hits = o.hitsMax;
    }
  }
  jitterAges(sim, start);
  sim.run(settle);
  const rooms = Array.from(
    new Set(
      Object.values(sim.roomObjects)
        .filter((o): o is SimObj => Boolean(o))
        .map(o => o.room)
    )
  );
  sim.resetAudit();
  const cp0 = sim.roomSummary(HOME).totalCp;
  let busy = 0;
  let spawnTicks = 0;
  let upWork = 0;
  let opsCount = 0;
  let samples = 0;

  for (let t = 0; t < win; t++) {
    sim.tick();
    const all = Object.values(sim.roomObjects).filter((o): o is SimObj => Boolean(o));
    for (const s of all) {
      if (s.room === HOME && s.type === "spawn") {
        spawnTicks++;
        if (s.spawning) busy++;
      }
    }
    if (t % 50 === 0) {
      samples++;
      for (const c of all) {
        if (c.type !== "creep" || c.spawning) continue;
        const job = sim.memoryData.creeps?.[c.name ?? ""]?.job ?? "";
        if (job.startsWith("upgrade:")) {
          upWork += (c.body ?? []).filter(part => part.type === "work").length;
        }
      }
      opsCount += sim.memoryData.opsPlans?.[HOME]?.ops.length ?? 0;
    }
  }

  let harvested = 0;
  for (const room of rooms) harvested += sim.getEnergyAudit(room).harvested ?? 0;

  return {
    cpEt: (sim.roomSummary(HOME).totalCp - cp0) / win,
    harvestEt: harvested / win,
    spawnBusy: busy / Math.max(1, spawnTicks),
    upWork: upWork / Math.max(1, samples),
    opsCount: opsCount / Math.max(1, samples),
    errors: sim.errors
  };
}

describe("ops spawn headroom (W6-18): RCL5-6 high spawn utilization without upgrader starvation", function () {
  this.timeout(300000);
  const bot = opsBot("ops-spawn-headroom");

  it("3x3-rcl5: utilizes >= 86% spawn time, mines >= 100 e/t, and clears 66 cp/t", () => {
    const r5 = measureFixture(bot.file, "3x3-rcl5.json", 2500, 1500);
    assert.deepEqual(r5.errors, []);
    assert.isAtLeast(r5.spawnBusy, 0.86, `RCL5 spawn busy ${(r5.spawnBusy * 100).toFixed(1)}%`);
    assert.isAtLeast(r5.harvestEt, 100, `RCL5 mined ${r5.harvestEt.toFixed(1)} e/t`);
    assert.isAtLeast(r5.upWork, 80, `RCL5 upgrader WORK ${r5.upWork.toFixed(1)}`);
    assert.isAtLeast(r5.cpEt, 66, `RCL5 achieved ${r5.cpEt.toFixed(2)} cp/t`);
  });

  it("3x3-rcl6: over three starts, utilizes >= 90% spawn time without route-flip upgrader starvation", () => {
    const runs = [0, 1, 2].map(start => measureFixture(bot.file, "3x3-rcl6.json", 1500, 1500, start));
    const avg = (of: (r: WindowStats) => number): number => mean(runs.map(of));
    assert.deepEqual(
      runs.flatMap(r => r.errors),
      []
    );
    const upWork = avg(r => r.upWork);
    const cpEt = avg(r => r.cpEt);
    assert.isAtLeast(
      avg(r => r.spawnBusy),
      0.9,
      "RCL6 spawn busy"
    );
    assert.isAtLeast(
      avg(r => r.harvestEt),
      100,
      "RCL6 mined e/t"
    );
    assert.isAtLeast(upWork, 74, `RCL6 upgrader WORK ${upWork.toFixed(1)}`);
    assert.isAtLeast(cpEt, 59, `RCL6 achieved ${cpEt.toFixed(2)} cp/t`);
  });

  it("3x3-rcl8: a full spawn still plans the crew that upgrades at the 15 cp/t cap", () => {
    const snapshot = path.join(__dirname, "../fixtures/3x3-rcl8.json");
    const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false, audit: false });
    const planned = new Map<number, number>();
    for (let t = 0; t < 600; t++) {
      sim.tick();
      const plan = sim.memoryData.opsPlans?.[HOME];
      const upgrade = plan?.ops.find(o => o.kind === "upgrade");
      if (plan) planned.set(plan.tick, upgrade ? upgrade.score.gives[0].rate : 0);
    }
    const short = [...planned.values()].filter(rate => rate < 13);
    assert.deepEqual(sim.errors, []);
    assert.isAbove(planned.size, 10);
    assert.isEmpty(
      short.map(r => r.toFixed(1)),
      `${short.length} of ${planned.size} plans fell short of the cap`
    );
  });
});
