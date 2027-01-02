"use strict";
/** Counts job churn, energy use and CPU from a saved 3x3 world: node scripts/probe-churn.js <bot.js> <snapshot> <ticks> <seed>. BANK=n sets the storage. */
const path = require("path");
const R = path.resolve(__dirname, "..") + "/";
const { FastSim } = require(R + "test/sim/fastSim");
const [bot, snap, ticks, seed] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5]];
const sim = FastSim.loadSnapshot(R + "test/fixtures/" + snap + ".json", {
  botFile: bot,
  logConsole: false,
  audit: true
});
let s = seed * 7919 + 1;
const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
if (seed)
  for (const o of Object.values(sim.roomObjects))
    if (o && o.type === "creep" && o.ageTime) o.ageTime += Math.floor((rnd() - 0.5) * 120);
if (process.env.BANK)
  for (const o of Object.values(sim.roomObjects))
    if (o && o.type === "storage") o.store = { energy: +process.env.BANK };
const gcl = () => ((sim.users && sim.users.bot) || sim.user).gcl;
const g0 = gcl();
const job0 = {};
let xsrc = 0;
const src = j => (/^(?:mine|haul|roadHaul|work):(src:[^-]*)/.exec(j) || [])[1];
let switches = 0,
  cross = 0,
  orphan = 0,
  orphanCargo = 0,
  dropped = 0,
  creepTicks = 0,
  readded = 0,
  busy = 0,
  sp = 0,
  mineSum = 0,
  mineMin = 1e9,
  mineMax = 0;
const byKind = {},
  dropKind = {};
let prevIds = null;
const droppedAt = new Map();
const wall = [];
const errs = {};
const cre = [];
for (let t = 0; t < ticks; t++) {
  const r = sim.tick();
  wall.push(r.wallMs);
  const M = sim.memoryData;
  const plans = sim.globals?.opsPlans ?? M.opsPlans;
  const plan = plans && plans.W1N1;
  if (!plan) continue;
  const ids = new Set(plan.ops.map(o => o.id));
  const alive = {};
  let nc = 0;
  for (const o of Object.values(sim.roomObjects)) {
    if (!o) continue;
    if (o.type === "spawn") {
      sp++;
      if (o.spawning) busy++;
    }
    if (o.type !== "creep" || o.user !== "bot") continue;
    nc++;
    const j = M.creeps && M.creeps[o.name] && M.creeps[o.name].job;
    if (!j) continue;
    alive[j] = (alive[j] || 0) + 1;
    creepTicks++;
    const p = job0[o.name];
    if (p && p !== j) {
      if (src(p) && src(j) && src(p) !== src(j)) xsrc++;
      switches++;
      const k = p.split(":")[0] + ">" + j.split(":")[0];
      byKind[k] = (byKind[k] || 0) + 1;
      if (p.split(":")[0].replace("roadH", "h") !== j.split(":")[0].replace("roadH", "h")) cross++;
    }
    job0[o.name] = j;
    if (!ids.has(j) && !o.spawning) {
      orphan++;
      orphanCargo += (o.store && o.store.energy) || 0;
    }
  }
  cre.push(nc);
  const mines = plan.ops.filter(o => o.kind === "mine" && !o.retiring).length;
  mineSum += mines;
  mineMin = Math.min(mineMin, mines);
  mineMax = Math.max(mineMax, mines);
  if (prevIds)
    for (const id of prevIds)
      if (!ids.has(id) && alive[id]) {
        dropped++;
        const k = id.split(":")[0];
        dropKind[k] = (dropKind[k] || 0) + 1;
        droppedAt.set(id, t);
      }
  if (prevIds)
    for (const id of ids)
      if (!prevIds.has(id) && droppedAt.has(id) && t - droppedAt.get(id) < 1500) {
        readded++;
        droppedAt.delete(id);
      }
  prevIds = ids;
}
const e = {};
for (const r of Object.keys(sim.rooms))
  for (const [k, v] of Object.entries(sim.getEnergyAudit(r))) if (typeof v === "number") e[k] = (e[k] || 0) + v;
const f = x => +(x / ticks).toFixed(2);
wall.sort((a, b) => a - b);
const mean = wall.reduce((a, b) => a + b) / wall.length;
console.log(
  JSON.stringify({
    bot: path.basename(bot, ".js"),
    snap,
    seed,
    cp: f(gcl() - g0),
    built: f(e.built),
    buf: f(e.bufDelta),
    mined: f(e.harvested),
    spawned: f(e.spawnedTotal),
    rot: f(e.pileDecay),
    busy: +(busy / sp).toFixed(2),
    creeps: +(cre.reduce((a, b) => a + b) / cre.length).toFixed(1),
    switches,
    xsrc,
    cross,
    dropped,
    readded,
    orphan: f(orphan),
    mines: [mineMin, +(mineSum / ticks).toFixed(1), mineMax],
    cpu: +mean.toFixed(2),
    p50: +wall[ticks >> 1].toFixed(2),
    p95: +wall[Math.floor(ticks * 0.95)].toFixed(2),
    intent: f(sim.intentCpuTotal),
    errs: sim.errors.length,
    err0: sim.errors[0] && String(sim.errors[0]).slice(0, 300),
    byKind,
    dropKind
  })
);
