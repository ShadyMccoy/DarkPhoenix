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
  built?: number;
}

interface FastSimInstance {
  roomObjects: Record<string, SimObj | undefined>;
  memoryData: {
    creeps?: Record<string, { job?: string } | undefined>;
    opsPlans?: Record<string, OpPlan | undefined>;
  };
  errors: string[];
  addRoomObjects(room: string, objects: Record<string, unknown>[]): SimObj[];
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
const TOWERS = [
  { x: 4, y: 24 },
  { x: 4, y: 26 }
];

interface WindowStats {
  spentEt: number;
  harvestEt: number;
  sinkWork: number;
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
  sim.addRoomObjects(
    HOME,
    TOWERS.map(t => ({ type: "tower", ...t, energy: 1000 }))
  );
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
  let sinkWork = 0;
  let opsCount = 0;
  let samples = 0;

  for (let t = 0; t < win; t++) {
    sim.tick();
    const all = Object.values(sim.roomObjects).filter((o): o is SimObj => Boolean(o));
    if (t % 50 === 0) {
      samples++;
      for (const c of all) {
        if (c.type !== "creep" || c.spawning) continue;
        const job = sim.memoryData.creeps?.[c.name ?? ""]?.job ?? "";
        if (/^(upgrade|build):/.test(job)) {
          sinkWork += (c.body ?? []).filter(part => part.type === "work").length;
        }
      }
      opsCount += sim.memoryData.opsPlans?.[HOME]?.ops.length ?? 0;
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
    opsCount: opsCount / Math.max(1, samples),
    errors: sim.errors
  };
}

describe("ops spawn headroom (W6-18): RCL5-6 mines high and spends it", function () {
  this.timeout(300000);
  const bot = opsBot("ops-spawn-headroom");

  it("3x3-rcl5: mines >= 100 e/t and upgrades plus builds >= 66 e/t", () => {
    const r5 = measureFixture(bot.file, "3x3-rcl5.json", 2500, 1500);
    assert.deepEqual(r5.errors, []);
    assert.isAtLeast(r5.harvestEt, 100, `RCL5 mined ${r5.harvestEt.toFixed(1)} e/t`);
    assert.isAtLeast(r5.sinkWork, 80, `RCL5 upgrader and builder WORK ${r5.sinkWork.toFixed(1)}`);
    assert.isAtLeast(r5.spentEt, 66, `RCL5 upgraded and built ${r5.spentEt.toFixed(2)} e/t`);
  });

  it("3x3-rcl6: over three starts, mines >= 95 e/t and upgrades plus builds >= 55 e/t without route-flip starvation", () => {
    const runs = [0, 1, 2].map(start => measureFixture(bot.file, "3x3-rcl6.json", 1500, 1500, start));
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
