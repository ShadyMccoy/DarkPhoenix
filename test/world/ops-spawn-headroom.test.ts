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
  body?: SimPart[];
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
  cpEt: number;
  harvestEt: number;
  spawnBusy: number;
  upWork: number;
  opsCount: number;
  errors: string[];
}

function measureFixture(botFile: string, fixture: string, settle: number, win: number): WindowStats {
  const snapshot = path.join(__dirname, "../fixtures", fixture);
  const sim = FastSim.loadSnapshot(snapshot, { botFile, logConsole: false, audit: true });
  sim.addRoomObjects(
    HOME,
    TOWERS.map(t => ({ type: "tower", ...t, energy: 1000 }))
  );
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

  it("3x3-rcl5: utilizes >= 88% spawn time, mines >= 100 e/t, and clears 66 cp/t", () => {
    const r5 = measureFixture(bot.file, "3x3-rcl5.json", 2500, 1500);
    assert.deepEqual(r5.errors, []);
    assert.isAtLeast(r5.spawnBusy, 0.88, `RCL5 spawn busy ${(r5.spawnBusy * 100).toFixed(1)}%`);
    assert.isAtLeast(r5.harvestEt, 100, `RCL5 mined ${r5.harvestEt.toFixed(1)} e/t`);
    assert.isAtLeast(r5.upWork, 80, `RCL5 upgrader WORK ${r5.upWork.toFixed(1)}`);
    assert.isAtLeast(r5.cpEt, 66, `RCL5 achieved ${r5.cpEt.toFixed(2)} cp/t`);
  });

  it("3x3-rcl6: utilizes >= 90% spawn time without route-flip upgrader starvation", () => {
    const r6 = measureFixture(bot.file, "3x3-rcl6.json", 1500, 1500);
    assert.deepEqual(r6.errors, []);
    assert.isAtLeast(r6.spawnBusy, 0.9, `RCL6 spawn busy ${(r6.spawnBusy * 100).toFixed(1)}%`);
    assert.isAtLeast(r6.harvestEt, 95, `RCL6 mined ${r6.harvestEt.toFixed(1)} e/t`);
    assert.isAtLeast(r6.upWork, 82, `RCL6 upgrader WORK ${r6.upWork.toFixed(1)}`);
    assert.isAtLeast(r6.cpEt, 53, `RCL6 achieved ${r6.cpEt.toFixed(2)} cp/t`);
  });
});
