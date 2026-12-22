/**
 * scripts/audit-all.js — Full 13-world 0-residual energy leak sweep.
 *
 * Runs every cold-start (RCL1->2), high-RCL steady-state (RCL7 haul/links),
 * and 4-source stress world through FastSim with exact energy conservation,
 * prints one compact row per world, and ranks the biggest energy leaks!
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim, parseTerrain } = require("../test/sim/fastSim");
const { runParallel } = require("../test/sim/runParallel");

function runWorld(w, botFile) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(w.room, w.terrain, w.objects);
  if (w.warmup > 0) sim.run(w.warmup);
  sim.resetAudit(w.room);
  const i0 = sim.intentCpuTotal;
  sim.run(w.ticks);
  const iCpu = (sim.intentCpuTotal - i0) / w.ticks;
  const a = sim.getEnergyAudit(w.room);
  return { name: w.name, group: w.group, iCpu, a, errors: sim.errors.length };
}

if (!isMainThread) {
  const { w, botFile } = workerData.task;
  parentPort.postMessage(runWorld(w, botFile));
  return;
}

const _args = process.argv.slice(2);
let JOBS;
const _positional = [];
for (let i = 0; i < _args.length; i++) {
  if (_args[i] === "--jobs" && _args[i + 1]) {
    JOBS = Number(_args[++i]);
  } else if (_args[i].startsWith("--jobs=")) {
    JOBS = Number(_args[i].slice(7));
  } else {
    _positional.push(_args[i]);
  }
}

const BOT_FILE = path.resolve(_positional[0] || path.resolve(__dirname, "../dist/ops-main.js"));
const COLD_TICKS = Number(_positional[1] || 2500);

function bordered(fillFn) {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) =>
      x === 0 || x === 49 || y === 0 || y === 49 ? "#" : fillFn ? fillFn(x, y) : "."
    ).join("")
  );
}

function findSpawnSpot(terrain, avoid, preferred) {
  const arr = parseTerrain(terrain);
  const blocked = (x, y) => {
    if (x < 3 || x > 46 || y < 3 || y > 46) return true;
    if (arr[y * 50 + x] & 1) return true;
    for (const a of avoid) if (Math.max(Math.abs(a.x - x), Math.abs(a.y - y)) <= 2) return true;
    return false;
  };
  if (preferred && !blocked(preferred.x, preferred.y)) return preferred;
  for (let r = 0; r <= 20; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (!blocked(25 + dx, 25 + dy)) return { x: 25 + dx, y: 25 + dy };
      }
    }
  }
  return { x: 25, y: 25 };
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

const suite = [
  // Cold-start synthetic (4)
  {
    name: "cold:two-source",
    group: "cold",
    room: "W0N0",
    terrain: bordered(),
    objects: [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 15, y: 30 },
      { type: "source", x: 35, y: 30 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ],
    warmup: 0,
    ticks: COLD_TICKS
  },
  {
    name: "cold:asymmetric",
    group: "cold",
    room: "W0N0",
    terrain: bordered(),
    objects: [
      { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
      { type: "source", x: 22, y: 22 },
      { type: "source", x: 45, y: 45 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ],
    warmup: 0,
    ticks: COLD_TICKS
  },
  {
    name: "cold:swamp-barrier",
    group: "cold",
    room: "W0N0",
    terrain: bordered((x, y) => (y >= 31 && y <= 40 ? "~" : ".")),
    objects: [
      { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
      { type: "source", x: 25, y: 46 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ],
    warmup: 0,
    ticks: COLD_TICKS
  },
  {
    name: "cold:three-chamber",
    group: "cold",
    room: "W0N0",
    terrain: bordered((x, y) => {
      if (y === 16 && !(x >= 24 && x <= 25)) return "#";
      if (y === 34 && !(x >= 10 && x <= 11)) return "#";
      return ".";
    }),
    objects: [
      { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
      { type: "source", x: 40, y: 42 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ],
    warmup: 0,
    ticks: COLD_TICKS
  }
];

// Cold-start real shard rooms (4)
for (const rf of [
  { file: "shard3-W12N42.json", label: "cold:W12N42", spawn: { x: 26, y: 22 } },
  { file: "shard3-W13N8.json", label: "cold:W13N8", spawn: { x: 38, y: 18 } },
  { file: "shard3-W1N6.json", label: "cold:W1N6", spawn: { x: 28, y: 30 } },
  { file: "shard3-W21N9.json", label: "cold:W21N9", spawn: { x: 19, y: 12 } }
]) {
  const p = path.resolve(__dirname, "../test/fixtures/real-rooms", rf.file);
  if (!fs.existsSync(p)) continue;
  const fix = JSON.parse(fs.readFileSync(p, "utf8"));
  const ctrl = (fix.objects || []).find(o => o.type === "controller");
  const srcs = (fix.objects || []).filter(o => o.type === "source");
  if (!ctrl || srcs.length === 0) continue;
  const spawn = findSpawnSpot(fix.terrain, [ctrl, ...srcs], rf.spawn);
  suite.push({
    name: rf.label,
    group: "cold",
    room: fix.room,
    terrain: fix.terrain,
    objects: [
      { type: "controller", x: ctrl.x, y: ctrl.y, owned: true, level: 1, progress: 0 },
      ...srcs.map(s => ({ type: "source", x: s.x, y: s.y })),
      { type: "spawn", name: "Spawn1", x: spawn.x, y: spawn.y, energy: 300 }
    ],
    warmup: 0,
    ticks: COLD_TICKS
  });
}

// 4-source RCL1 cold start
suite.push({
  name: "cold:4src-open",
  group: "cold",
  room: "W1N1",
  terrain: bordered(),
  objects: [
    { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
    { type: "source", x: 10, y: 10 },
    { type: "source", x: 40, y: 10 },
    { type: "source", x: 10, y: 40 },
    { type: "source", x: 40, y: 40 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
  ],
  warmup: 0,
  ticks: COLD_TICKS
});

// High-RCL steady-state worlds (4)
suite.push(
  {
    name: "rcl7:2far-links",
    group: "steady",
    room: "W0N0",
    terrain: bordered(),
    objects: buildRcl7(bordered(), [
      { x: 6, y: 42, linkPos: { x: 8, y: 42 } },
      { x: 44, y: 42, linkPos: { x: 42, y: 42 } }
    ], true),
    warmup: 1500,
    ticks: 3000
  },
  {
    name: "rcl7:3src-haul",
    group: "steady",
    room: "W0N0",
    terrain: t3,
    objects: buildRcl7(t3, THREE, false),
    warmup: 1500,
    ticks: 3000
  },
  {
    name: "rcl7:3src-links",
    group: "steady",
    room: "W0N0",
    terrain: t3,
    objects: buildRcl7(t3, THREE, true),
    warmup: 1500,
    ticks: 3000
  },
  {
    name: "rcl7:4src-links",
    group: "steady",
    room: "W0N0",
    terrain: t3,
    objects: buildRcl7(t3, FOUR, true),
    warmup: 1500,
    ticks: 3000
  }
);

console.log(`\n=== Full Energy-Leak Sweep (${path.basename(BOT_FILE)}, ${suite.length} worlds) ===`);
console.log(
  `${"World".padEnd(19)} ${"Pot".padStart(5)} ${"CP/t".padStart(6)} ${"CP%".padStart(5)} ` +
    `${"Unm%".padStart(5)} ${"Dec%".padStart(5)} ${"Spn%".padStart(5)} ${"Tax%".padStart(4)} ` +
    `${"Bld%".padStart(4)} ${"iCPU".padStart(5)} ${"CP/C".padStart(5)} ${"Res".padStart(4)} ${"Err".padStart(3)}`
);
console.log("-".repeat(92));

const totals = {
  cold: { pot: 0, cp: 0, unm: 0, dec: 0, spn: 0, tax: 0, bld: 0, reg: 0, iCpu: 0, ticks: 0 },
  steady: { pot: 0, cp: 0, unm: 0, dec: 0, spn: 0, tax: 0, bld: 0, reg: 0, iCpu: 0, ticks: 0 }
};

const tasks = suite.map(w => ({ w, botFile: BOT_FILE }));
runParallel(tasks, __filename, {
  jobs: JOBS,
  runSerial: t => runWorld(t.w, t.botFile)
}).then(
  results => {
    for (const r of results) {
      const { a, iCpu, errors } = r;
      const g = totals[r.group];
      g.pot += a.potential;
      g.cp += a.upgraded;
      g.unm += a.unminedGap;
      g.dec += a.pileDecay;
      g.spn += a.spawnedTotal;
      g.tax += a.linkTax;
      g.bld += a.built;
      g.reg += a.spawnRegen;
      g.iCpu += iCpu;
      g.ticks += a.ticks;

      const pct = v => ((v / a.potential) * 100).toFixed(1).padStart(5);
      const cpEt = a.upgraded / a.ticks;
      console.log(
        `${r.name.padEnd(19)} ${String(Math.round(a.potential / a.ticks)).padStart(5)} ${cpEt.toFixed(2).padStart(6)} ${pct(a.upgraded)} ` +
          `${pct(a.unminedGap)} ${pct(a.pileDecay)} ${pct(a.spawnedTotal)} ${((a.linkTax / a.potential) * 100).toFixed(1).padStart(4)} ` +
          `${((a.built / a.potential) * 100).toFixed(1).padStart(4)} ${iCpu.toFixed(2).padStart(5)} ${(cpEt / Math.max(iCpu, 0.01)).toFixed(2).padStart(5)} ` +
          `${String(a.residual).padStart(4)} ${String(errors).padStart(3)}`
      );
    }

    for (const [grp, g] of Object.entries(totals)) {
      const p = v => ((v / g.pot) * 100).toFixed(2);
      const count = suite.filter(w => w.group === grp).length;
      console.log(`\n--- ${grp.toUpperCase()} AGGREGATE (pot=${g.pot} e) ---`);
      console.log(
        `  Upgraded CP: ${g.cp} e (${p(g.cp)}%)  |  iCPU avg: ${(g.iCpu / count).toFixed(2)}  |  ` +
          `CP/iCPU: ${(g.cp / (g.iCpu * (g.ticks / count))).toFixed(2)}`
      );
      const leaks = [
        ["Ground pile decay", g.dec],
        ["Unmined source gap", g.unm],
        ["Creep spawning", g.spn],
        ["Link 3% tax", g.tax],
        ["Build capex", g.bld]
      ].sort((a, b) => b[1] - a[1]);
      console.log(`  Ranked sinks/leaks: ${leaks.map(([k, v]) => `${k}=${v}e (${p(v)}%)`).join(" | ")}`);
    }
  },
  err => {
    console.error(err);
    process.exit(1);
  }
);
