/**
 * scripts/repro-rcl7-link-decay.js — Fast sandbox for diagnosing rcl7:3src-links
 * ground pile decay (7.6% / 6,836e vs 0.4%–1.8% on the other 3 RCL7 worlds).
 *
 * Pinpoints:
 *   - Exact (x, y) tiles where energy decays, total decayed e, peak pile size,
 *     and nearest landmark (source, controller, link, container, storage, spawn).
 *   - Attribution of pile growth to nearby creeps (job, body, carried energy, TTL)
 *     and whether adjacent link/container/storage buffers were full.
 *   - Side-by-side comparison mode (--all) against 4src-links / 3src-haul / 2far-links.
 *
 * Usage:
 *   node scripts/repro-rcl7-link-decay.js [options] [botFile]
 *
 * Options:
 *   --warmup=N      Warmup ticks before measurement window (default: 1500)
 *   --ticks=N       Measurement window ticks (default: 3000)
 *   --case=NAME     One of: 3src-links (default), 4src-links, 2far-links, 3src-haul
 *   --all           Run all 4 RCL7 worlds for comparison
 *   --top=N         Show top N decaying tiles (default: 12)
 *   --events        Print largest pile-growth spike events
 *   --max-events=N  Cap printed spike events (default: 25)
 *   --json          Emit JSON summary
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

function parseArgs(argv) {
  const opts = {
    botFile: path.resolve(__dirname, "../dist/ops-main.js"),
    warmup: 1500,
    ticks: 3000,
    caseName: "3src-links",
    all: false,
    top: 12,
    events: false,
    maxEvents: 25,
    json: false
  };
  for (const arg of argv) {
    if (arg === "--all") opts.all = true;
    else if (arg === "--events") opts.events = true;
    else if (arg === "--json") opts.json = true;
    else if (arg.startsWith("--warmup=")) opts.warmup = Number(arg.slice(9));
    else if (arg.startsWith("--ticks=")) opts.ticks = Number(arg.slice(8));
    else if (arg.startsWith("--case=")) opts.caseName = arg.slice(7);
    else if (arg.startsWith("--top=")) opts.top = Number(arg.slice(6));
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

const TWO_FAR = [
  { x: 6, y: 42, linkPos: { x: 8, y: 42 } },
  { x: 44, y: 42, linkPos: { x: 42, y: 42 } }
];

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

function buildRcl7(terrain, sources, withLinks) {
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
  return objs;
}

function cheb(ax, ay, bx, by) {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function nearestLandmark(x, y, landmarks) {
  let best = null;
  let bestD = Infinity;
  for (const lm of landmarks) {
    const d = cheb(x, y, lm.x, lm.y);
    if (d < bestD) {
      bestD = d;
      best = lm;
    }
  }
  return best ? `${best.label}@(${best.x},${best.y}) d=${bestD}` : "unknown";
}

const CASES = {
  "2far-links": { label: "rcl7:2far-links", terrain: bordered(), objects: buildRcl7(bordered(), TWO_FAR, true) },
  "3src-haul": { label: "rcl7:3src-haul", terrain: t3, objects: buildRcl7(t3, THREE, false) },
  "3src-links": { label: "rcl7:3src-links", terrain: t3, objects: buildRcl7(t3, THREE, true) },
  "4src-links": { label: "rcl7:4src-links", terrain: t3, objects: buildRcl7(t3, FOUR, true) }
};

function runCase(spec, opts) {
  const sim = new FastSim({ botFile: opts.botFile, logConsole: false, audit: true });
  sim.addRoom("W0N0", spec.terrain, spec.objects);
  if (opts.warmup > 0) sim.run(opts.warmup);
  sim.resetAudit("W0N0");

  // Index static landmarks once
  const landmarks = [];
  let srcIdx = 0;
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || o.room !== "W0N0") continue;
    if (o.type === "source") landmarks.push({ label: `src${srcIdx++}`, x: o.x, y: o.y, type: "source" });
    else if (o.type === "controller") landmarks.push({ label: "ctrl", x: o.x, y: o.y, type: "controller" });
    else if (o.type === "spawn") landmarks.push({ label: "spawn", x: o.x, y: o.y, type: "spawn" });
    else if (o.type === "storage") landmarks.push({ label: "storage", x: o.x, y: o.y, type: "storage" });
    else if (o.type === "link") landmarks.push({ label: "link", x: o.x, y: o.y, type: "link" });
    else if (o.type === "container") landmarks.push({ label: "container", x: o.x, y: o.y, type: "container" });
  }

  const t0 = process.hrtime.bigint();
  const i0 = sim.intentCpuTotal;

  const tileStats = {}; // "x,y" -> { x, y, landmark, estDecay, ticksPresent, peak, sumAmount, added, byJob: {}, nearFullBufTicks }
  const jobDecayEst = {};
  const spikes = [];

  const getTile = (x, y) => {
    const key = `${x},${y}`;
    if (!tileStats[key]) {
      tileStats[key] = {
        key,
        x,
        y,
        landmark: nearestLandmark(x, y, landmarks),
        estDecay: 0,
        ticksPresent: 0,
        peak: 0,
        sumAmount: 0,
        added: 0,
        byJob: {},
        nearFullBufTicks: 0
      };
    }
    return tileStats[key];
  };

  for (let i = 0; i < opts.ticks; i++) {
    const pilesBefore = new Map();
    const creepsBefore = [];
    const bufsBefore = [];

    for (const o of Object.values(sim.roomObjects)) {
      if (!o || o.room !== "W0N0") continue;
      if (o.type === "energy" && o.resourceType === "energy") {
        const k = `${o.x},${o.y}`;
        pilesBefore.set(k, (pilesBefore.get(k) || 0) + (o.energy || 0));
      } else if (o.type === "creep" && !o.spawning) {
        const mem = (sim.memoryData.creeps && sim.memoryData.creeps[o.name]) || {};
        creepsBefore.push({
          name: o.name,
          job: mem.job || "other",
          x: o.x,
          y: o.y,
          energy: (o.store && o.store.energy) || 0,
          ttl: o.ageTime ? o.ageTime - sim.gameTime : null
        });
      } else if (o.type === "link" || o.type === "container" || o.type === "storage") {
        const cap = o.type === "link" ? 800 : o.type === "container" ? 2000 : 1000000;
        const e = (o.store && o.store.energy) || 0;
        bufsBefore.push({ type: o.type, x: o.x, y: o.y, energy: e, cap, cd: o.cooldown || 0 });
      }
    }

    sim.tick();

    const pilesAfter = new Map();
    for (const o of Object.values(sim.roomObjects)) {
      if (!o || o.room !== "W0N0") continue;
      if (o.type === "energy" && o.resourceType === "energy") {
        const k = `${o.x},${o.y}`;
        pilesAfter.set(k, (pilesAfter.get(k) || 0) + (o.energy || 0));
      }
    }

    const allKeys = new Set([...pilesBefore.keys(), ...pilesAfter.keys()]);
    for (const k of allKeys) {
      const [xs, ys] = k.split(",");
      const x = Number(xs);
      const y = Number(ys);
      const before = pilesBefore.get(k) || 0;
      const after = pilesAfter.get(k) || 0;
      const ts = getTile(x, y);

      // Screeps decays Math.ceil(amount / 1000) per tick on existing ground energy piles
      const decayed = before > 0 ? Math.min(before, Math.ceil(before / 1000)) : 0;
      if (decayed > 0) {
        ts.estDecay += decayed;
        ts.ticksPresent++;
        ts.sumAmount += before;
        if (before > ts.peak) ts.peak = before;

        // Attribute decaying energy to the creep standing on or adjacent to this tile
        const onTile = creepsBefore.find(c => c.x === x && c.y === y);
        const adj = onTile || creepsBefore.find(c => cheb(c.x, c.y, x, y) <= 1);
        const job = adj ? adj.job : "(unattended)";
        ts.byJob[job] = (ts.byJob[job] || 0) + decayed;
        jobDecayEst[job] = (jobDecayEst[job] || 0) + decayed;

        const nearFull = bufsBefore.some(b => cheb(b.x, b.y, x, y) <= 2 && b.energy >= b.cap * 0.9);
        if (nearFull) ts.nearFullBufTicks++;
      }

      const expectedAfterDecay = before - decayed;
      const delta = after - expectedAfterDecay;
      if (delta > 0) {
        ts.added += delta;
        if (delta >= 15) {
          const onTile = creepsBefore.find(c => c.x === x && c.y === y);
          const nearBuf = bufsBefore.find(b => cheb(b.x, b.y, x, y) <= 2);
          spikes.push({
            tick: sim.gameTime,
            x,
            y,
            delta,
            totalAfter: after,
            landmark: ts.landmark,
            creep: onTile ? `${onTile.name}(${onTile.job}, e=${onTile.energy}, ttl=${onTile.ttl})` : "none",
            buf: nearBuf ? `${nearBuf.type}@(${nearBuf.x},${nearBuf.y}) ${nearBuf.energy}/${nearBuf.cap} cd=${nearBuf.cd}` : "none"
          });
        }
      }
    }
  }

  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const iCpu = (sim.intentCpuTotal - i0) / opts.ticks;
  const a = sim.getEnergyAudit("W0N0");

  const tiles = Object.values(tileStats)
    .filter(t => t.estDecay > 0 || t.added > 0)
    .sort((x, y) => y.estDecay - x.estDecay);

  const estDecayTotal = tiles.reduce((s, t) => s + t.estDecay, 0);
  const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0] || "";
  const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0] || "";

  // End-state buffer snapshot
  const endBufs = [];
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || o.room !== "W0N0") continue;
    if (o.type === "link" || o.type === "container" || o.type === "storage") {
      endBufs.push({ type: o.type, x: o.x, y: o.y, energy: (o.store && o.store.energy) || 0, cd: o.cooldown || 0 });
    }
  }

  return {
    label: spec.label,
    elapsedMs,
    ticksPerSec: opts.ticks / (elapsedMs / 1000),
    iCpu,
    audit: a,
    estDecayTotal,
    errors: sim.errors.length,
    firstError: sim.errors[0] || null,
    tiles,
    jobDecayEst,
    spikes,
    endBufs,
    lastPlan,
    lastRecon
  };
}

function printResult(r, opts) {
  const a = r.audit;
  const pct = v => `${((v / a.potential) * 100).toFixed(2)}%`;
  const avgShot = a.linkShots > 0 ? Math.round(a.linkSent / a.linkShots) : 0;
  console.log(`\n========================================================================`);
  console.log(`${r.label} (${a.ticks}t after ${opts.warmup}t warmup) | ${Math.round(r.elapsedMs)}ms (${Math.round(r.ticksPerSec)} t/s) | iCPU=${r.iCpu.toFixed(2)}`);
  console.log(`========================================================================`);
  console.log(
    `  CP=${a.upgraded}e (${(a.upgraded / a.ticks).toFixed(2)} e/t, ${pct(a.upgraded)}) | ` +
      `Decay=${a.pileDecay}e (${pct(a.pileDecay)}, est=${r.estDecayTotal}e) | ` +
      `LinkTax=${a.linkTax}e (${a.linkShots}x avg ${avgShot}e) | ` +
      `Spn=${a.spawnedTotal}e (${pct(a.spawnedTotal)}) | Res=${a.residual} | Err=${r.errors}`
  );

  console.log(`\n  --- Top Decaying Tiles (showing ${Math.min(opts.top, r.tiles.length)} of ${r.tiles.length}) ---`);
  for (const t of r.tiles.slice(0, opts.top)) {
    const share = a.pileDecay > 0 ? ((t.estDecay / Math.max(r.estDecayTotal, 1)) * 100).toFixed(1) : "0.0";
    const avgAmt = t.ticksPresent > 0 ? Math.round(t.sumAmount / t.ticksPresent) : 0;
    const jobs = Object.entries(t.byJob)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 2)
      .map(([j, v]) => `${j}:${v}e`)
      .join(", ");
    console.log(
      `    (${String(t.x).padStart(2)},${String(t.y).padStart(2)}) ${String(t.estDecay).padStart(5)}e (${share.padStart(5)}%) ` +
        `peak=${String(t.peak).padStart(4)} avg=${String(avgAmt).padStart(4)} ticks=${String(t.ticksPresent).padStart(4)} ` +
        `fullBuf=${String(t.nearFullBufTicks).padStart(4)} | ${t.landmark.padEnd(21)} | ${jobs}`
    );
  }

  console.log(`\n  --- Decay Attribution by Nearby Job (est.) ---`);
  for (const [job, v] of Object.entries(r.jobDecayEst).sort((x, y) => y[1] - x[1]).slice(0, 8)) {
    const share = r.estDecayTotal > 0 ? ((v / r.estDecayTotal) * 100).toFixed(1) : "0.0";
    console.log(`    ${job.padEnd(28)} ${String(v).padStart(6)}e (${share.padStart(5)}%)`);
  }

  if (opts.events) {
    console.log(`\n  --- Largest Pile Growth Spikes (top ${Math.min(opts.maxEvents, r.spikes.length)} of ${r.spikes.length}) ---`);
    for (const s of r.spikes.slice(0, opts.maxEvents)) {
      console.log(
        `    t=${String(s.tick).padStart(5)} (${String(s.x).padStart(2)},${String(s.y).padStart(2)}) +${String(s.delta).padStart(4)}e -> ${String(s.totalAfter).padStart(4)}e ` +
          `| ${s.landmark.padEnd(20)} | ${s.creep} | buf=${s.buf}`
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
