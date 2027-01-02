/**
 * Race bots over the frozen 3x3 worlds: every test/fixtures/3x3-t*.json, a short span each.
 * Rows that match exactly say the change never fires there; look at the others.
 *
 *   npm run build:ops && node scripts/race-snapshots.js old.js dist/ops-main.js
 *   node scripts/race-snapshots.js --ticks 500 --from 12000,15000 old.js new.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");
const { HOME } = require("../test/sim/world3x3");

const FIXTURES = path.resolve(__dirname, "../test/fixtures");
const WORKERS = 4;

function flag(args, name, dflt) {
  const i = args.indexOf(name);
  return i === -1 ? dflt : args.splice(i, 2)[1];
}

function runOne(bot, from, ticks) {
  const snap = path.join(FIXTURES, `3x3-t${from}.json`);
  const sim = FastSim.loadSnapshot(snap, { botFile: path.resolve(bot), logConsole: false, audit: true });
  const cp = sim.roomSummary(HOME).totalCp;
  sim.resetAudit();
  const sites = {};
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    const plan = (sim.globals?.opsPlans ?? sim.memoryData?.opsPlans)?.[HOME];
    const op = plan && plan.ops.find(o => o.kind === "build");
    const key = op ? `${op.inputs.site.structureType} from ${op.inputs.supply.at.split(":")[0]}` : "none";
    sites[key] = (sites[key] || 0) + 1;
  }
  const rooms = [...new Set(Object.values(sim.roomObjects).map(o => o.room))];
  const rate = key => rooms.reduce((sum, r) => sum + (sim.getEnergyAudit(r)[key] || 0), 0) / ticks;
  const upgraded = (sim.roomSummary(HOME).totalCp - cp) / ticks;
  const built = rate("built");
  const out = { total: upgraded + built, upgraded, built, rot: rate("pileDecay"), bodies: rate("spawnedTotal") };
  return { ...out, errors: sim.errors.length, sites };
}

function race(bots, froms, ticks) {
  const jobs = froms.flatMap(from => bots.map(bot => ({ from, bot })));
  const queue = [...jobs];
  const next = () => {
    const job = queue.shift();
    if (!job) return Promise.resolve();
    return new Promise((ok, fail) =>
      execFile("node", [__filename, "--one", job.from, "--ticks", ticks, job.bot], (err, out) => {
        if (err) return fail(err);
        job.result = JSON.parse(out.trim().split("\n").pop());
        ok(next());
      })
    );
  };
  return Promise.all(Array.from({ length: WORKERS }, next)).then(() => jobs);
}

function report(bots, jobs) {
  const round = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, +v.toFixed(2)]));
  console.table(
    jobs.map(({ from, bot, result: { sites, ...nums } }) => ({
      from,
      bot: path.basename(bot),
      ...round(nums),
      sites: Object.entries(sites).map(([k, n]) => `${k} ${n}`).join(", ")
    }))
  );
  for (const bot of bots) {
    const own = jobs.filter(j => j.bot === bot);
    const mean = key => (own.reduce((sum, j) => sum + j.result[key], 0) / own.length).toFixed(2);
    console.log(`${bot}: total ${mean("total")}, rot ${mean("rot")}, bodies ${mean("bodies")}`);
  }
}

const args = process.argv.slice(2);
const ticks = flag(args, "--ticks", "1000");
const one = flag(args, "--one");
const all = fs.readdirSync(FIXTURES).map(f => (/^3x3-t(\d+)\.json$/.exec(f) || [])[1]).filter(Boolean);
const froms = flag(args, "--from", all.sort((a, b) => a - b).join()).split(",");
if (one) console.log(JSON.stringify(runOne(args[0], one, +ticks)));
else race(args, froms, ticks).then(jobs => report(args, jobs)).catch(e => { console.error(e); process.exit(1); });
