/**
 * scripts/repro-rcl7-spawn.js — Fast sandbox for diagnosing rcl7:3src-haul
 * creep spawning bloat (e.g. build x6 / 8,100e when built=0, haul turnover).
 *
 * Usage:
 *   node scripts/repro-rcl7-spawn.js [options] [botFile]
 *
 * Options:
 *   --warmup=N      Warmup ticks before measurement window (default: 1500)
 *   --ticks=N       Measurement window ticks (default: 3000)
 *   --all           Also run rcl7:3src-links and rcl7:4src-links for side-by-side comparison
 *   --case=NAME     Run one case: 3src-haul (default), 3src-links, 4src-links, 3src-haul-roaded
 *   --events        Print every spawn event in the measurement window
 *   --max-events=N  Cap printed spawn events (default: 40)
 *   --json          Emit JSON summary (for automated sweeps)
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BODY_COST = {
  move: 50,
  work: 100,
  carry: 50,
  attack: 80,
  ranged_attack: 150,
  heal: 250,
  claim: 600,
  tough: 10
};

const PART_ABBR = {
  work: "W",
  carry: "C",
  move: "M",
  attack: "A",
  ranged_attack: "R",
  heal: "H",
  claim: "CL",
  tough: "T"
};

function parseArgs(argv) {
  const opts = {
    botFile: path.resolve(__dirname, "../dist/ops-main.js"),
    warmup: 1500,
    ticks: 3000,
    caseName: "3src-haul",
    all: false,
    events: false,
    maxEvents: 40,
    json: false
  };
  for (const arg of argv) {
    if (arg === "--all") opts.all = true;
    else if (arg === "--events") opts.events = true;
    else if (arg === "--json") opts.json = true;
    else if (arg.startsWith("--warmup=")) opts.warmup = Number(arg.slice(9));
    else if (arg.startsWith("--ticks=")) opts.ticks = Number(arg.slice(8));
    else if (arg.startsWith("--case=")) opts.caseName = arg.slice(7);
    else if (arg.startsWith("--max-events=")) opts.maxEvents = Number(arg.slice(13));
    else if (!arg.startsWith("-")) opts.botFile = path.resolve(arg);
  }
  return opts;
}

function bordered(fillFn) {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) =>
      x === 0 || x === 49 || y === 0 || y === 49 ? "#" : fillFn ? fillFn(x, y) : "."
    ).join("")
  );
}

const t3 = bordered((x, y) => {
  if (x === 33 && y >= 24 && y <= 41) return "#";
  if (x >= 13 && x <= 18 && y >= 18 && y <= 22) return "~";
  return ".";
});

const THREE = [
  { x: 20, y: 29, linkPos: null },
  { x: 9, y: 19, linkPos: { x: 11, y: 19 } },
  { x: 43, y: 36, linkPos: { x: 41, y: 36 } }
];

const FOUR = [
  { x: 20, y: 29, linkPos: null },
  { x: 10, y: 12, linkPos: null },
  { x: 9, y: 19, linkPos: { x: 11, y: 19 } },
  { x: 43, y: 36, linkPos: { x: 41, y: 36 } }
];

function lineTiles(ax, ay, bx, by) {
  const out = [];
  let cx = ax;
  let cy = ay;
  const maxSteps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
  for (let i = 1; i < maxSteps; i++) {
    cx += Math.sign(bx - cx);
    cy += Math.sign(by - cy);
    if (Math.max(Math.abs(cx - bx), Math.abs(cy - by)) <= 1) break;
    out.push({ x: cx, y: cy });
  }
  return out;
}

function buildRcl7(terrain, sources, withLinks, withRoads = false) {
  const SPAWN = { x: 25, y: 24 };
  const CTRL = { x: 25, y: 8 };
  const objs = [
    { type: "controller", x: CTRL.x, y: CTRL.y, owned: true, level: 7, progress: 0 },
    ...sources.map(s => ({ type: "source", x: s.x, y: s.y })),
    { type: "spawn", name: "Spawn1", x: SPAWN.x, y: SPAWN.y, energy: 300 },
    { type: "storage", x: SPAWN.x, y: SPAWN.y + 2, energy: 5000 }
  ];
  const reserved = new Set();
  const reserve = (x, y) => reserved.add(`${x},${y}`);
  reserve(SPAWN.x, SPAWN.y);
  reserve(SPAWN.x, SPAWN.y + 2);
  reserve(SPAWN.x, SPAWN.y - 2);
  reserve(CTRL.x, CTRL.y);
  reserve(CTRL.x, CTRL.y + 2);
  reserve(CTRL.x + 1, CTRL.y + 2);
  for (const s of sources) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) reserve(s.x + dx, s.y + dy);
    }
    if (s.linkPos) reserve(s.linkPos.x, s.linkPos.y);
  }
  let ext = 0;
  for (let r = 1; r <= 14 && ext < 50; r++) {
    for (let x = SPAWN.x - r; x <= SPAWN.x + r && ext < 50; x++) {
      for (let y = SPAWN.y - r; y <= SPAWN.y + r && ext < 50; y++) {
        if (Math.max(Math.abs(x - SPAWN.x), Math.abs(y - SPAWN.y)) !== r) continue;
        if ((x + y) % 2 !== 0 || x <= 1 || x >= 48 || y <= 1 || y >= 48) continue;
        if (reserved.has(`${x},${y}`) || terrain[y][x] !== ".") continue;
        objs.push({ type: "extension", x, y, level: 7, energy: 100 });
        ext++;
      }
    }
  }
  if (withLinks) {
    objs.push({ type: "link", x: SPAWN.x, y: SPAWN.y - 2 });
    objs.push({ type: "link", x: CTRL.x, y: CTRL.y + 2 });
    for (const s of sources) if (s.linkPos) objs.push({ type: "link", x: s.linkPos.x, y: s.linkPos.y });
  }
  for (const s of sources) {
    if (withLinks && s.linkPos) continue;
    objs.push({ type: "container", x: s.x + (s.x < SPAWN.x ? 1 : -1), y: s.y });
  }
  objs.push({ type: "container", x: withLinks ? CTRL.x + 1 : CTRL.x, y: CTRL.y + 2 });
  if (withRoads) {
    const occupied = new Set(objs.map(o => `${o.x},${o.y}`));
    const seen = new Set();
    const pairs = [...sources.map(s => [SPAWN.x, SPAWN.y, s.x, s.y]), [SPAWN.x, SPAWN.y, CTRL.x, CTRL.y]];
    for (const [ax, ay, bx, by] of pairs) {
      for (const t of lineTiles(ax, ay, bx, by)) {
        const key = `${t.x},${t.y}`;
        if (seen.has(key) || occupied.has(key) || terrain[t.y][t.x] === "#") continue;
        seen.add(key);
        objs.push({ type: "road", x: t.x, y: t.y });
      }
    }
  }
  return objs;
}

function fmtBody(body) {
  if (!Array.isArray(body)) return String(body || "");
  const counts = {};
  for (const p of body) {
    const t = typeof p === "string" ? p : p.type;
    counts[t] = (counts[t] || 0) + 1;
  }
  return Object.entries(counts)
    .map(([t, n]) => `${n}${PART_ABBR[t] || t}`)
    .join("");
}

function bodyCost(body) {
  if (!Array.isArray(body)) return 0;
  let c = 0;
  for (const p of body) c += BODY_COST[typeof p === "string" ? p : p.type] || 0;
  return c;
}

const CASES = {
  "3src-haul": { label: "rcl7:3src-haul", terrain: t3, objects: buildRcl7(t3, THREE, false, false) },
  "3src-haul-roaded": { label: "rcl7:3src-haul(road)", terrain: t3, objects: buildRcl7(t3, THREE, false, true) },
  "3src-links": { label: "rcl7:3src-links", terrain: t3, objects: buildRcl7(t3, THREE, true, false) },
  "4src-links": { label: "rcl7:4src-links", terrain: t3, objects: buildRcl7(t3, FOUR, true, false) }
};

function runCase(spec, opts) {
  const sim = new FastSim({ botFile: opts.botFile, logConsole: false, audit: true });
  sim.addRoom("W0N0", spec.terrain, spec.objects);
  if (opts.warmup > 0) sim.run(opts.warmup);
  sim.resetAudit("W0N0");

  const t0 = process.hrtime.bigint();
  const i0 = sim.intentCpuTotal;

  const spawnEvents = [];
  const byJob = {};
  const byOpKind = {};
  const seenSpawnIds = new Set();
  const siteTypeSnapshots = {};
  let maxSites = 0;
  let ticksWithSites = 0;
  let ticksWithBuildOp = 0;
  let repairEvents = 0;
  let damagedRoadTicks = 0;
  let damagedContainerTicks = 0;
  const builderStats = {
    liveTicks: 0,
    reassignedToBuild: 0,
    buildIntentTicks: 0,
    repairIntentTicks: 0,
    idleTicks: 0
  };

  for (let i = 0; i < opts.ticks; i++) {
    const sites = [];
    let dmgRoads = 0;
    let dmgContainers = 0;
    const liveCreeps = [];
    const creepsBefore = new Map();
    let spawnBusy = false;

    for (const o of Object.values(sim.roomObjects)) {
      if (!o || o.room !== "W0N0") continue;
      if (o.type === "constructionSite") {
        sites.push(o);
        siteTypeSnapshots[o.structureType] = (siteTypeSnapshots[o.structureType] || 0) + 1;
      } else if (o.type === "road" && o.hits < o.hitsMax) {
        dmgRoads++;
      } else if (o.type === "container" && o.hits < o.hitsMax) {
        dmgContainers++;
      } else if (o.type === "creep") {
        liveCreeps.push(o);
        const mem = (sim.memoryData.creeps && sim.memoryData.creeps[o.name]) || {};
        creepsBefore.set(o.name, mem.job || "");
      } else if (o.type === "spawn" && o.spawning) {
        spawnBusy = true;
      }
    }

    if (sites.length > 0) ticksWithSites++;
    if (sites.length > maxSites) maxSites = sites.length;
    if (dmgRoads > 0) damagedRoadTicks++;
    if (dmgContainers > 0) damagedContainerTicks++;

    const plan = sim.memoryData.opsPlans && sim.memoryData.opsPlans.W0N0;
    const ops = (plan && plan.ops) || [];
    const hasBuildOp = ops.some(o => o.kind === "build");
    if (hasBuildOp) ticksWithBuildOp++;

    const prevSpawns = new Set(Object.keys(sim.roomObjects));
    sim.tick();

    // Detect newly created creeps (spawn just accepted createCreep)
    for (const [id, o] of Object.entries(sim.roomObjects)) {
      if (!o || o.room !== "W0N0" || o.type !== "creep") continue;
      const mem = (sim.memoryData.creeps && sim.memoryData.creeps[o.name]) || {};
      const job = mem.job || "other";
      const prevJob = creepsBefore.get(o.name);

      if (!prevSpawns.has(id) && !seenSpawnIds.has(id)) {
        seenSpawnIds.add(id);
        const cost = bodyCost(o.body);
        const bodyStr = fmtBody(o.body);
        const opKind = job.split(":")[0] || "other";
        const siteBreakdown = {};
        for (const s of sites) siteBreakdown[s.structureType] = (siteBreakdown[s.structureType] || 0) + 1;
        const jobCount = liveCreeps.filter(c => ((sim.memoryData.creeps || {})[c.name] || {}).job === job).length;
        const evt = {
          tick: sim.gameTime,
          name: o.name,
          job,
          opKind,
          body: bodyStr,
          cost,
          parts: (o.body || []).length,
          liveSameJob: jobCount,
          totalCreeps: liveCreeps.length,
          sites: sites.length,
          siteTypes: siteBreakdown,
          dmgRoads,
          dmgContainers,
          spawnBusyBefore: spawnBusy
        };
        spawnEvents.push(evt);
        const bKey = `${job} [${bodyStr}=${cost}e]`;
        byJob[bKey] = (byJob[bKey] || { count: 0, energy: 0, job, body: bodyStr, cost });
        byJob[bKey].count++;
        byJob[bKey].energy += cost;
        byOpKind[opKind] = (byOpKind[opKind] || { count: 0, energy: 0 });
        byOpKind[opKind].count++;
        byOpKind[opKind].energy += cost;
      }

      if (job.startsWith("build:")) {
        if (!o.spawning) builderStats.liveTicks++;
        if (prevJob && !prevJob.startsWith("build:")) builderStats.reassignedToBuild++;
      }
    }
  }

  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const iCpu = (sim.intentCpuTotal - i0) / opts.ticks;
  const a = sim.getEnergyAudit("W0N0");
  const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0] || "";
  const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0] || "";

  // Check end-state ops plan for build/repair/haul targets
  const endOps = ((sim.memoryData.opsPlans && sim.memoryData.opsPlans.W0N0 && sim.memoryData.opsPlans.W0N0.ops) || []).map(o => ({
    id: o.id,
    kind: o.kind,
    target: o.target,
    body: o.body ? fmtBody(o.body) : "",
    cost: o.body ? bodyCost(o.body) : 0
  }));

  return {
    label: spec.label,
    elapsedMs,
    ticksPerSec: opts.ticks / (elapsedMs / 1000),
    iCpu,
    audit: a,
    errors: sim.errors.length,
    firstError: sim.errors[0] || null,
    spawnEvents,
    byJob,
    byOpKind,
    siteStats: { ticksWithSites, maxSites, ticksWithBuildOp, siteTypeSnapshots },
    damageStats: { damagedRoadTicks, damagedContainerTicks, repairEvents },
    builderStats,
    endOps,
    lastPlan,
    lastRecon
  };
}

function printResult(r, opts) {
  const a = r.audit;
  const pct = v => `${((v / a.potential) * 100).toFixed(2)}%`;
  console.log(`\n========================================================================`);
  console.log(`${r.label} (${a.ticks}t after ${opts.warmup}t warmup) | ${Math.round(r.elapsedMs)}ms (${Math.round(r.ticksPerSec)} t/s) | iCPU=${r.iCpu.toFixed(2)}`);
  console.log(`========================================================================`);
  console.log(
    `  CP=${a.upgraded}e (${(a.upgraded / a.ticks).toFixed(2)} e/t, ${pct(a.upgraded)}) | ` +
      `Spawn=${a.spawnedTotal}e (${(a.spawnedTotal / a.ticks).toFixed(2)} e/t, ${pct(a.spawnedTotal)}) | ` +
      `Built=${a.built}e | Rep=${a.repaired}e | Dec=${a.pileDecay}e (${pct(a.pileDecay)}) | Res=${a.residual} | Err=${r.errors}`
  );
  console.log(
    `  Sites: active ${r.siteStats.ticksWithSites}/${a.ticks}t (max=${r.siteStats.maxSites}) | ` +
      `build-op planned: ${r.siteStats.ticksWithBuildOp}/${a.ticks}t | ` +
      `dmgRoad=${r.damageStats.damagedRoadTicks}t dmgCont=${r.damageStats.damagedContainerTicks}t | ` +
      `builderLive=${r.builderStats.liveTicks}t reassign->build=${r.builderStats.reassignedToBuild}`
  );
  if (Object.keys(r.siteStats.siteTypeSnapshots).length > 0) {
    console.log(`  Site-ticks by type: ${JSON.stringify(r.siteStats.siteTypeSnapshots)}`);
  }

  console.log(`\n  --- Spawned by Op Kind (exact FastSim energy) ---`);
  for (const [k, v] of Object.entries(a.spawnedByOp).sort((x, y) => y[1] - x[1])) {
    const cnt = a.spawnCountByOp[k] || 0;
    console.log(`    ${k.padEnd(24)} x${String(cnt).padEnd(3)} ${String(v).padStart(6)}e  (${pct(v).padStart(6)}, avg ${Math.round(v / Math.max(cnt, 1))}e)`);
  }

  console.log(`\n  --- Spawned by Job + Body (detected on creation) ---`);
  const jobEntries = Object.values(r.byJob).sort((x, y) => y.energy - x.energy);
  for (const j of jobEntries) {
    console.log(`    ${j.job.padEnd(28)} ${j.body.padEnd(10)} x${String(j.count).padEnd(3)} ${String(j.energy).padStart(6)}e (${pct(j.energy).padStart(6)})`);
  }

  console.log(`\n  --- Spawn Timeline (first ${Math.min(opts.maxEvents, r.spawnEvents.length)} of ${r.spawnEvents.length}) ---`);
  const toPrint = opts.events ? r.spawnEvents.slice(0, opts.maxEvents) : r.spawnEvents.filter(e => e.opKind === "build" || e.opKind === "haul" || e.opKind === "roadHaul").slice(0, opts.maxEvents);
  if (toPrint.length === 0) {
    console.log(`    (no matching events; pass --events to see all ${r.spawnEvents.length} spawns)`);
  } else {
    for (const e of toPrint) {
      const siteStr = e.sites > 0 ? `sites=${e.sites}${JSON.stringify(e.siteTypes)}` : `sites=0`;
      console.log(
        `    t=${String(e.tick).padStart(5)} ${e.name.padEnd(14)} ${e.job.padEnd(26)} ${e.body.padEnd(9)} ${String(e.cost).padStart(4)}e ` +
          `liveSame=${e.liveSameJob} tot=${e.totalCreeps} ${siteStr} dmgR=${e.dmgRoads} dmgC=${e.dmgContainers}`
      );
    }
  }

  if (r.lastPlan) console.log(`\n  ${r.lastPlan}`);
  if (r.lastRecon) console.log(`  ${r.lastRecon}`);
  if (r.firstError) console.log(`  FIRST ERROR: ${r.firstError}`);
}

const opts = parseArgs(process.argv.slice(2));
const selected = opts.all ? Object.values(CASES) : [CASES[opts.caseName]];
if (!selected[0]) {
  console.error(`Unknown --case=${opts.caseName}. Valid: ${Object.keys(CASES).join(", ")}`);
  process.exit(1);
}

const results = selected.map(spec => runCase(spec, opts));
if (opts.json) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) printResult(r, opts);
}
