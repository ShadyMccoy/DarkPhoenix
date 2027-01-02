import { assert } from "chai";
import * as path from "path";
import { objects, opsBot, plan } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";

const sourceOf = (job?: string): string | undefined => /^(?:mine|haul|roadHaul):(src:[^-]+)/.exec(job ?? "")?.[1];

const isSupplied = (sim: any, srcNodeId: string): boolean => {
  const all = objects(sim) as any[];
  const srcId = srcNodeId.slice(4);
  const src = all.find(o => o.type === "source" && o._id === srcId);
  if (!src) return false;
  const mineJob = `mine:${srcNodeId}`;
  if (all.some(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === mineJob)) return true;
  return all.some(
    o =>
      o.room === src.room &&
      Math.max(Math.abs(o.x - src.x), Math.abs(o.y - src.y)) <= 2 &&
      ((o.type === "energy" && (o.energy ?? 0) > 0) || (o.type === "container" && (o.store?.energy ?? 0) > 0))
  );
};

describe("ops job lock: a hired crew finishes its life at the source it was hired for", function () {
  this.timeout(300000);
  const bot = opsBot("ops-job-lock");
  const load = (rung: string): any =>
    FastSim.loadSnapshot(path.join(__dirname, `../fixtures/3x3-${rung}.json`), {
      botFile: bot.file,
      logConsole: false
    });

  it("3x3 t13001: no miner or supplied hauler is moved to another source, and a dropped op hires nobody", () => {
    const sim = load("t13001");
    const jobs: Record<string, string> = {};
    const moved: string[] = [];
    const rehired: string[] = [];
    let retired = 0;
    for (let t = 0; t < 1000; t++) {
      const retiring = new Set<string>(
        (plan(sim, HOME)?.ops ?? []).filter((o: any) => o.retiring && o.kind !== "link").map((o: any) => o.id)
      );
      retired = Math.max(retired, retiring.size);
      const suppliedBefore = new Map<string, boolean>();
      for (const prevJob of Object.values(jobs)) {
        const s = sourceOf(prevJob);
        if (s && !suppliedBefore.has(s)) suppliedBefore.set(s, isSupplied(sim, s));
      }
      sim.tick();
      const live = new Set<string>((plan(sim, HOME)?.ops ?? []).filter((o: any) => !o.retiring).map((o: any) => o.id));
      for (const { name } of objects(sim).filter(o => o.type === "creep") as any[]) {
        const job: string | undefined = sim.memoryData.creeps?.[name]?.job;
        if (!job) continue;
        const [was, is] = [sourceOf(jobs[name]), sourceOf(job)];
        if (was && is && was !== is) {
          const wasMine = jobs[name].startsWith("mine:");
          if (wasMine || suppliedBefore.get(was) || isSupplied(sim, was)) {
            moved.push(`t${t} ${name}: ${jobs[name]} -> ${job}`);
          }
        }
        if (!jobs[name] && t > 0 && retiring.has(job) && !live.has(job)) rehired.push(`t${t} ${name}: ${job}`);
        jobs[name] = job;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual(moved, []);
    assert.deepEqual(rehired, []);
    assert.isAbove(retired, 0, "no crewed op ever left the plan, so nothing was tested");
  });

  it("3x3 RCL7: haulers still turn to the spawn to pay for the second spawn", () => {
    const sim = load("rcl7");
    sim.memoryData.claimRooms = false;
    let done = 0;
    for (let t = 1; t <= 1300 && !done; t++) {
      sim.tick();
      if (objects(sim).filter(o => o.type === "spawn" && o.room === HOME).length > 1) done = t;
    }
    assert.isAbove(done, 0, "Spawn2 still unbuilt after 1,300 ticks");
  });
});
