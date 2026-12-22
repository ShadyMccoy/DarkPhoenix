/**
 * scripts/audit-energy.js — Closed Energy Balance Sheet (must total to 0 residual!).
 *
 * Accounts for EVERY SINGLE energy unit our ops could have mined across:
 *   - 3-source RCL7 (haul only) — steady state (3000t = 2 full creep lives!)
 *   - 3-source RCL7 (4 links)   — steady state (3000t = 2 full creep lives!)
 *   - 4-source RCL7 (4 links)   — steady state (3000t = 2 full creep lives!)
 *   - two-source cold start     — RCL1->2 ramp (2500t from tick 1)
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));

function makeTerrain(withFeatures = true) {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return "#";
      if (withFeatures) {
        if (x === 33 && y >= 24 && y <= 41) return "#";
        if (x >= 13 && x <= 18 && y >= 18 && y <= 22) return "~";
      }
      return ".";
    }).join("")
  );
}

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
  reserve(SPAWN.x, SPAWN.y); reserve(SPAWN.x, SPAWN.y + 2); reserve(SPAWN.x, SPAWN.y - 2);
  reserve(CTRL.x, CTRL.y); reserve(CTRL.x, CTRL.y + 2); reserve(CTRL.x + 1, CTRL.y + 2);
  for (const s of sources) {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) reserve(s.x + dx, s.y + dy);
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

function fmtRow(label, e, ticks, potential) {
  const et = e / ticks;
  const pct = potential > 0 ? (e / potential) * 100 : 0;
  return `  ${label.padEnd(28)} ${String(Math.round(e)).padStart(8)} e   ${et.toFixed(2).padStart(6)} e/t   ${pct.toFixed(2).padStart(6)}%`;
}

function runAudit(title, terrain, objs, warmup, measure) {
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom("W0N0", terrain, objs);
  if (warmup > 0) sim.run(warmup);
  sim.resetAudit("W0N0");
  const i0 = sim.intentCpuTotal;
  sim.run(measure);
  const iCpu = (sim.intentCpuTotal - i0) / measure;
  const a = sim.getEnergyAudit("W0N0");

  console.log(`\n========================================================================`);
  console.log(`${title} (${a.ticks}t window, ${a.sources} sources, iCPU=${iCpu.toFixed(2)})`);
  console.log(`========================================================================`);
  console.log(fmtRow("POTENTIAL (10 e/t x src)", a.potential, a.ticks, a.potential));
  console.log(fmtRow("  - Unmined (gap vs 10e/t)", a.unminedGap, a.ticks, a.potential));
  console.log(fmtRow("  = Harvested", a.harvested, a.ticks, a.potential));
  if (a.spawnRegen > 0) {
    console.log(fmtRow("  + Spawn free regen", a.spawnRegen, a.ticks, a.potential));
  }
  console.log(`  --------------------------------------------------------------------`);
  console.log(fmtRow("ACTUAL TOTAL INFLOW", a.inflows, a.ticks, a.potential));
  console.log(`  --------------------------------------------------------------------`);
  console.log(fmtRow("Upgraded (CP produced)", a.upgraded, a.ticks, a.potential));
  if (a.built > 0) console.log(fmtRow("Built (construction capex)", a.built, a.ticks, a.potential));
  if (a.repaired > 0) console.log(fmtRow("Repaired", a.repaired, a.ticks, a.potential));
  console.log(fmtRow("Creep spawning (TOTAL)", a.spawnedTotal, a.ticks, a.potential));
  const opEntries = Object.entries(a.spawnedByOp).sort((x, y) => y[1] - x[1]);
  for (const [k, v] of opEntries) {
    const cnt = a.spawnCountByOp[k] || 0;
    console.log(fmtRow(`    ${k} (x${cnt})`, v, a.ticks, a.potential));
  }
  console.log(fmtRow("Ground pile decay", a.pileDecay, a.ticks, a.potential));
  const avgShot = a.linkShots > 0 ? Math.round(a.linkSent / a.linkShots) : 0;
  console.log(fmtRow(`Link 3% tax (${a.linkShots}x avg ${avgShot}e)`, a.linkTax, a.ticks, a.potential));
  if (a.tombstoneDecay > 0) console.log(fmtRow("Tombstone decay", a.tombstoneDecay, a.ticks, a.potential));
  if (a.otherDeathLoss > 0) console.log(fmtRow("Other death loss", a.otherDeathLoss, a.ticks, a.potential));
  console.log(fmtRow("Buffer delta (end - start)", a.bufDelta, a.ticks, a.potential));
  console.log(`  --------------------------------------------------------------------`);
  console.log(fmtRow("TOTAL ACCOUNTED OUT", a.accountedOut, a.ticks, a.potential));
  console.log(fmtRow("RESIDUAL (must be 0!)", a.residual, a.ticks, a.potential));
  if (a.unminedRegen > 0) {
    console.log(`  (Source regen rollovers left ${a.unminedRegen} unmined e on source; ${a.ticks}t window)`);
  }
  console.log(`  CP / iCPU: ${(a.upgraded / a.ticks / Math.max(iCpu, 0.01)).toFixed(2)}  |  Unmined + Decay + Tax = ${((a.unminedGap + a.pileDecay + a.linkTax + a.tombstoneDecay) / a.ticks).toFixed(2)} e/t`);
  if (sim.errors.length) console.log(`  ERRORS: ${sim.errors.length} (${sim.errors[0]})`);
}

const t3 = makeTerrain(true);
const THREE = [
  { id: "near", x: 20, y: 29, linkPos: null },
  { id: "mid", x: 9, y: 19, linkPos: { x: 11, y: 19 } },
  { id: "far", x: 43, y: 36, linkPos: { x: 41, y: 36 } }
];
const FOUR = [
  { id: "near", x: 20, y: 29, linkPos: null },
  { id: "northW", x: 10, y: 12, linkPos: null },
  { id: "mid", x: 9, y: 19, linkPos: { x: 11, y: 19 } },
  { id: "far", x: 43, y: 36, linkPos: { x: 41, y: 36 } }
];

runAudit("1) 3-Source RCL7 — Haul Only (steady state)", t3, buildRcl7(t3, THREE, false), 1500, 3000);
runAudit("2) 3-Source RCL7 — 4 Links (steady state)", t3, buildRcl7(t3, THREE, true), 1500, 3000);
runAudit("3) 4-Source RCL7 — 4 Links (steady state)", t3, buildRcl7(t3, FOUR, true), 1500, 3000);
runAudit(
  "4) 2-Source Cold Start (RCL1->2, no containers)",
  makeTerrain(false),
  [
    { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
    { type: "source", x: 15, y: 30 },
    { type: "source", x: 35, y: 30 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
  ],
  0,
  2500
);
