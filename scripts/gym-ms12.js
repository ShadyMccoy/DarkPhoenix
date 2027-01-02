/**
 * Wind-tunnel diagnostic for MS-1 (RCL4 edge-source cliff) and MS-2 (RCL7 over-admission & rot plateau).
 *
 *   npm run build:ops && node scripts/gym-ms12.js           # fast 1-tick plan/dueBill isolation
 *   FULL=1 node scripts/gym-ms12.js [ticks]                 # full dynamic base vs oracleFill strips (default 1500t)
 *   MS=1|2 BODIES=1 OPS=1 node scripts/gym-ms12.js [ticks]
 */
"use strict";

const path = require("path");
const { BORDERED_TERRAIN, EXTENSION_SIZE, extensions, runGymStrip, printTable } = require("../test/sim/gymStrip");

const BOT = path.resolve(__dirname, "../dist/ops-main.js");
const FULL = Boolean(process.env.FULL);
const ONLY = process.env.MS || "both";
const TICKS = Number(process.argv[2] || (FULL ? 1500 : 1));
const SHOW_BODIES = Boolean(process.env.BODIES);
const SHOW_OPS = Boolean(process.env.OPS);

const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const CTRL = { x: 25, y: 10 };

const RIM_SOURCES = [
  { x: 10, y: 3 },
  { x: 40, y: 3 },
  { x: 18, y: 3 },
  { x: 32, y: 3 },
  { x: 3, y: 10 },
  { x: 46, y: 10 },
  { x: 3, y: 20 },
  { x: 46, y: 20 },
  { x: 3, y: 30 },
  { x: 46, y: 30 },
  { x: 3, y: 42 },
  { x: 46, y: 42 },
  { x: 12, y: 46 },
  { x: 38, y: 46 },
  { x: 20, y: 46 },
  { x: 30, y: 46 }
];

const BODYPART_COST = { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 };
const SPAWN_TICKS_PER_PART = 3;
const REPLACE_HORIZON = 30;
const SPAWN_RATE = 500 / 1500;
const SPAWN_HEADROOM = 0.85;

const bodyOf = (w, c, m) => [...Array(w).fill("work"), ...Array(c).fill("carry"), ...Array(m).fill("move")];
const pct = x => `${Math.round(100 * x)}%`;
const cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function partsOf(op) {
  const b = op.inputs?.crew?.body || op.inputs?.body;
  if (!b) return 0;
  return (b.work || 0) + (b.carry || 0) + (b.move || 0) + (b.claim || 0);
}

function opShort(op) {
  const inp = op.inputs || {};
  const b = inp.crew?.body || inp.body;
  const bTag = b ? `${b.work || 0}W${b.carry || 0}C${b.move || 0}M` : "";
  if (op.kind === "mine") return `mine(${op.id.split(":")[1]}) ${op.target}x${bTag}`;
  if (op.kind === "haul" || op.kind === "roadHaul") {
    const to = (inp.toNodeId || "").split(":")[0];
    const from = (inp.supply?.at || "").split(":")[1] || (inp.supply?.at || "").split(":")[0];
    return `${op.kind}(${from}->${to}) ${op.target}x${bTag}`;
  }
  if (op.kind === "upgrade") return `up ${op.target}x${bTag}`;
  if (op.kind === "fill") return `fill ${op.target}x${bTag}`;
  return `${op.kind} ${op.target}x${bTag}`;
}

function summarizePlan(p) {
  if (!p) return null;
  const isSrcHaul = o =>
    (o.kind === "haul" || o.kind === "roadHaul") && !o.inputs?.supply?.at?.startsWith("spawn:");
  const mines = p.ops.filter(o => o.kind === "mine");
  const haulsToSpawn = p.ops.filter(o => isSrcHaul(o) && o.inputs?.toNodeId?.startsWith("spawn:"));
  const haulsToCtrl = p.ops.filter(o => isSrcHaul(o) && o.inputs?.toNodeId?.startsWith("ctrl:"));
  const bridge = p.ops.filter(
    o =>
      (o.kind === "haul" || o.kind === "roadHaul") &&
      o.inputs?.toNodeId?.startsWith("ctrl:") &&
      o.inputs?.supply?.at?.startsWith("spawn:")
  );
  const up = p.ops.filter(o => o.kind === "upgrade");
  const fill = p.ops.filter(o => o.kind === "fill");
  const work = p.ops.filter(o => o.kind === "work");

  const srcDest = new Map();
  for (const h of [...haulsToSpawn, ...haulsToCtrl]) {
    if (h.inputs?.supply?.at) srcDest.set(h.inputs.supply.at, h.inputs.toNodeId.startsWith("ctrl:") ? "ctrl" : "spawn");
  }

  const spawnNaive = { mine: 0, srcHaul: 0, bridge: 0, up: 0, fill: 0, work: 0 };
  for (const o of mines) spawnNaive.mine += (o.target * partsOf(o)) / 1500;
  for (const o of [...haulsToSpawn, ...haulsToCtrl]) spawnNaive.srcHaul += (o.target * partsOf(o)) / 1500;
  for (const o of bridge) spawnNaive.bridge += (o.target * partsOf(o)) / 1500;
  for (const o of up) spawnNaive.up += (o.target * partsOf(o)) / 1500;
  for (const o of fill) spawnNaive.fill += (o.target * partsOf(o)) / 1500;
  for (const o of work) spawnNaive.work += (o.target * partsOf(o)) / 1500;

  return {
    tick: p.tick,
    mines: mines.length,
    haulsToSpawn: haulsToSpawn.length,
    haulsToCtrl: haulsToCtrl.length,
    bridgeCount: bridge.reduce((s, o) => s + o.target, 0),
    bridgeBody: bridge[0] ? `${bridge[0].inputs.crew.body.carry}C${bridge[0].inputs.crew.body.move}M` : "-",
    upCount: up.reduce((s, o) => s + o.target, 0),
    upBody: up[0] ? `${up[0].inputs.crew.body.work}W${up[0].inputs.crew.body.carry}C${up[0].inputs.crew.body.move}M` : "-",
    upCpEach: up[0]?.score?.outputs?.control || 0,
    fillCount: fill.reduce((s, o) => s + o.target, 0),
    workCount: work.reduce((s, o) => s + o.target, 0),
    expectedCpEt: p.expectedCpEt || 0,
    expectedMinedEt: p.expectedMinedEt || 0,
    expectedSpawnLoad: p.expectedSpawnLoad || 0,
    spawnNaive,
    srcDest,
    opsShort: p.ops.filter(o => o.kind !== "spawn").map(opShort)
  };
}

function buildProbeMs1Room(c, i) {
  const objs = [
    { _id: `c${i}`, type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    ...RIM_SOURCES.slice(0, c.sources).map((p, k) => ({ _id: `s${i}_${k}`, type: "source", ...p })),
    { type: "spawn", name: `Spawn${i}`, ...SPAWN, energy: Math.min(300, c.avail) },
    { _id: `bank${i}`, type: "storage", ...BANK, energy: 0 },
    ...extensions(20, 4, { energy: 0 })
  ];
  let rem = Math.max(0, c.avail - 300);
  for (const o of objs) {
    if (o.type === "extension" && rem > 0) {
      const take = Math.min(50, rem);
      o.energy = take;
      rem -= take;
    }
  }
  for (let k = 0; k < 4; k++) {
    const ttl = k < c.nDue ? c.dueTtl : 1400;
    objs.push({
      type: "creep",
      name: `m${i}_${k}`,
      body: bodyOf(5, 0, 1),
      x: RIM_SOURCES[k].x,
      y: RIM_SOURCES[k].y + 1,
      ttl
    });
  }
  return objs;
}

function buildDynamicRoom(c, i) {
  const objs = [
    { _id: `c${i}`, type: "controller", ...CTRL, owned: true, level: c.rcl, progress: 0 },
    ...RIM_SOURCES.slice(0, c.sources).map((p, k) => ({ _id: `s${i}_${k}`, type: "source", ...p })),
    { type: "spawn", name: `Spawn${i}`, ...SPAWN, energy: 300 },
    { _id: `bank${i}`, type: "storage", ...BANK, energy: 0 },
    ...extensions(c.exts, c.rcl)
  ];
  if (c.seed) {
    objs.push(
      { type: "creep", name: `m${i}_0`, body: bodyOf(5, 1, 1), x: RIM_SOURCES[0].x, y: RIM_SOURCES[0].y + 1 },
      { type: "creep", name: `h${i}_0`, body: bodyOf(0, 8, 8), x: SPAWN.x, y: SPAWN.y - 4 },
      { type: "creep", name: `f${i}_0`, body: bodyOf(0, 8, 8), x: BANK.x - 1, y: BANK.y }
    );
  }
  return objs;
}

function seededMemory(c, i, room) {
  if (!c.seed) return undefined;
  return {
    creeps: {
      [`m${i}_0`]: { job: `mine:src:s${i}_0`, arrived: true },
      [`h${i}_0`]: { job: `haul:src:s${i}_0->spawn:${room}`, arrived: true },
      [`f${i}_0`]: { job: `fill:${room}`, arrived: true }
    }
  };
}

function dueBillOf(sim, roomName, posById) {
  const byJob = new Map();
  for (const c of Object.values(sim.roomObjects)) {
    if (!c || c.room !== roomName || c.type !== "creep" || c.spawning) continue;
    const job = (sim.memoryData.creeps[c.name] || {}).job || "";
    const prod = job.startsWith("mine:") || job.startsWith("fill:") || (/^(haul|roadHaul):/.test(job) && !job.includes("->ctrl:"));
    if (!prod) continue;
    if (!byJob.has(job)) byJob.set(job, []);
    byJob.get(job).push(c);
  }
  let bill = 0;
  for (const [job, crew] of byJob) {
    const from = job.split("->")[0].replace(/^[a-zA-Z]+:/, "");
    const target = posById.get(from) || SPAWN;
    const dist = cheb(SPAWN, target);
    const due = crew.filter(c => {
      const carry = c.body.filter(p => p.type === "carry").length;
      const move = c.body.filter(p => p.type === "move").length;
      const pace = move > 0 ? Math.max(1, Math.ceil(((c.body.length - carry - move) * 2) / move)) : 5;
      const ttl = c.ageTime !== undefined ? c.ageTime - sim.gameTime : 1500;
      return ttl <= c.body.length * SPAWN_TICKS_PER_PART + dist * pace + REPLACE_HORIZON;
    });
    if (due.length === 0 || due.length < crew.length) continue;
    for (const c of due) bill += c.body.reduce((s, p) => s + (BODYPART_COST[p.type] || 0), 0);
  }
  return bill;
}

function runMs1Probe() {
  const cases = [
    { name: "full-healthy", rcl: 4, exts: 20, sources: 12, avail: 1300, nDue: 0, dueTtl: 1400 },
    { name: "full-2due", rcl: 4, exts: 20, sources: 12, avail: 1300, nDue: 2, dueTtl: 60 },
    { name: "full-3due", rcl: 4, exts: 20, sources: 12, avail: 1300, nDue: 3, dueTtl: 60 },
    { name: "lag-1due", rcl: 4, exts: 20, sources: 12, avail: 500, nDue: 1, dueTtl: 60 },
    { name: "lag-healthy", rcl: 4, exts: 20, sources: 12, avail: 500, nDue: 0, dueTtl: 1400 }
  ];
  const t0 = Date.now();
  const res = runGymStrip({
    botFile: BOT,
    cases,
    ticks: 1,
    terrain: BORDERED_TERRAIN,
    buildRoom: buildProbeMs1Room,
    initMemory: (_c, i) => ({
      creeps: Object.fromEntries([0, 1, 2, 3].map(k => [`m${i}_${k}`, { job: `mine:src:s${i}_${k}`, arrived: true }]))
    }),
    summarize: (c, _i, base, _rs, sim) => {
      const p = summarizePlan((sim.globals?.opsPlans ?? sim.memoryData?.opsPlans ?? {})[base.room]);
      return { avail: c.avail, bill: c.nDue * 550, plan: p };
    }
  });
  printTable(
    `=== MS-1 PROBE: RCL4 12src dueBill vs energyAvailable (1t, ${Date.now() - t0}ms, errs=${res.errors.length}) ===`,
    [
      { header: "case", width: 14, value: r => r.name },
      { header: "avail", width: 9, value: r => `${r.avail}/1300` },
      { header: "bill", width: 5, value: r => r.bill },
      { header: "repl", width: 5, value: r => (r.bill > r.avail ? "TRUE" : "false") },
      { header: "->ctr", width: 5, value: r => r.plan?.haulsToCtrl ?? "-" },
      { header: "->spn", width: 5, value: r => r.plan?.haulsToSpawn ?? "-" },
      { header: "br", width: 3, value: r => r.plan?.bridgeCount ?? "-" },
      { header: "up", width: 3, value: r => r.plan?.upCount ?? "-" },
      { header: "pCp", width: 5, value: r => (r.plan ? r.plan.expectedCpEt.toFixed(1) : "-") }
    ],
    res.rooms
  );
  if (SHOW_OPS) {
    for (const r of res.rooms) console.log(`  ${r.name}: ${r.plan?.opsShort.join(" | ")}`);
  }
}

function runMs2Probe() {
  const counts = [4, 6, 8, 10, 12, 14, 16];
  const cases = counts.map(n => ({ name: `${n}src`, rcl: 7, exts: 50, sources: n, seed: true }));
  const t0 = Date.now();
  const res = runGymStrip({
    botFile: BOT,
    cases,
    ticks: 1,
    terrain: BORDERED_TERRAIN,
    buildRoom: buildDynamicRoom,
    initMemory: seededMemory,
    summarize: (_c, _i, base, _rs, sim) => {
      const p = summarizePlan((sim.globals?.opsPlans ?? sim.memoryData?.opsPlans ?? {})[base.room]);
      return { plan: p };
    }
  });
  printTable(
    `\n=== MS-2 PROBE: RCL7 1sp + storage + 50ext admission sweep (1t, ${Date.now() - t0}ms, errs=${res.errors.length}) ===`,
    [
      { header: "room", width: 6, value: r => r.name },
      { header: "adm", width: 4, value: r => r.plan?.mines ?? "-" },
      { header: "->ctr", width: 5, value: r => r.plan?.haulsToCtrl ?? "-" },
      { header: "->spn", width: 5, value: r => r.plan?.haulsToSpawn ?? "-" },
      { header: "br", width: 3, value: r => r.plan?.bridgeCount ?? "-" },
      { header: "up", width: 3, value: r => r.plan?.upCount ?? "-" },
      { header: "fl", width: 3, value: r => r.plan?.fillCount ?? "-" },
      { header: "pMin", width: 5, value: r => (r.plan ? r.plan.expectedMinedEt.toFixed(0) : "-") },
      { header: "pCp", width: 5, value: r => (r.plan ? r.plan.expectedCpEt.toFixed(1) : "-") },
      { header: "pSpn%", width: 5, value: r => (r.plan ? pct(r.plan.expectedSpawnLoad / SPAWN_RATE) : "-") },
      { header: "m/h/u/f%", width: 14, value: r => {
        if (!r.plan) return "-";
        const k = r.plan.spawnNaive;
        return `${Math.round((100 * k.mine) / SPAWN_RATE)}/${Math.round((100 * k.srcHaul) / SPAWN_RATE)}/${Math.round((100 * k.up) / SPAWN_RATE)}/${Math.round((100 * k.fill) / SPAWN_RATE)}`;
      }}
    ],
    res.rooms
  );
  const upParts = 17;
  const naivePerEt = upParts / (15 * 1475);
  console.log(
    `upSpawnPerEt(planner.ts:773) = ${upParts}/(15*1475) = ${naivePerEt.toFixed(5)} parts/e ` +
    `(headroom=${pct(SPAWN_HEADROOM)}; ignores arrivalTtl walk loss, fill load added after loop, and bridge haulers)`
  );
  for (const r of res.rooms) {
    if (SHOW_OPS || ["12src", "16src"].includes(r.name)) {
      console.log(`  ${r.name} ops: ${r.plan?.opsShort.join(" | ")}`);
    }
  }
}

function runDynamicSuite(label, cases, ticks, oracleFill) {
  const posById = new Map();
  cases.forEach((c, i) => {
    RIM_SOURCES.slice(0, c.sources).forEach((p, k) => posById.set(`src:s${i}_${k}`, p));
    posById.set(`spawn:W${i}N0`, SPAWN);
  });
  const lastPT = cases.map(() => -1);
  const lastDest = cases.map(() => new Map());
  const t0 = Date.now();
  const res = runGymStrip({
    botFile: BOT,
    cases,
    ticks,
    terrain: BORDERED_TERRAIN,
    buildRoom: buildDynamicRoom,
    initMemory: seededMemory,
    keepSites: new Set(),
    onTick: (sim, t, state, indexOf) => {
      const busy = cases.map(() => false);
      const avail = cases.map(() => 0);
      const cap = cases.map(() => 0);
      const stor = cases.map(() => 0);
      for (const o of Object.values(sim.roomObjects)) {
        if (!o) continue;
        const i = indexOf(o);
        if (Number.isNaN(i)) continue;
        if (o.type === "spawn") {
          if (o.spawning) busy[i] = true;
          if (oracleFill && o.store) o.store.energy = 300;
          avail[i] += o.store?.energy || 0;
          cap[i] += 300;
        } else if (o.type === "extension") {
          const sz = EXTENSION_SIZE[o.level] || 50;
          if (oracleFill && o.store) o.store.energy = sz;
          avail[i] += o.store?.energy || 0;
          cap[i] += sz;
        } else if (o.type === "storage") {
          stor[i] = o.store?.energy || 0;
        }
      }
      for (let i = 0; i < cases.length; i++) {
        const ex = state[i].extra;
        if (!busy[i] && cap[i] > 0 && avail[i] < cap[i]) ex.idleLow = (ex.idleLow || 0) + 1;
        ex.storEnd = stor[i];
        const p = (sim.globals?.opsPlans ?? sim.memoryData?.opsPlans ?? {})[`W${i}N0`];
        if (!p || p.tick === lastPT[i]) continue;
        lastPT[i] = p.tick;
        const sp = summarizePlan(p);
        const bill = dueBillOf(sim, `W${i}N0`, posById);
        ex.replans = (ex.replans || 0) + 1;
        if (bill > avail[i]) ex.repl = (ex.repl || 0) + 1;
        if (bill > cap[i]) ex.billOverCap = (ex.billOverCap || 0) + 1;
        for (const [srcId, dest] of sp.srcDest) {
          const prev = lastDest[i].get(srcId);
          if (prev && prev !== dest) {
            ex.flips = (ex.flips || 0) + 1;
            if (!ex.firstFlip) ex.firstFlip = `t${t}(avail=${avail[i]},bill=${bill})`;
          }
          lastDest[i].set(srcId, dest);
        }
        ex.lastPlan = sp;
      }
    },
    summarize: (_c, _i, base, rs) => {
      const ex = rs.extra;
      const n = Math.max(1, ex.replans || 1);
      return {
        idleLow: (ex.idleLow || 0) / ticks,
        storEnd: ex.storEnd || 0,
        replPct: (ex.repl || 0) / n,
        overCapPct: (ex.billOverCap || 0) / n,
        flips: ex.flips || 0,
        firstFlip: ex.firstFlip || "-",
        rotPct: base.harvestedEt > 0 ? base.rot / base.harvestedEt : 0,
        plan: ex.lastPlan || null
      };
    }
  });
  printTable(
    `\n=== ${label} (${ticks}t, ${Date.now() - t0}ms, errs=${res.errors.length}) ===`,
    [
      { header: "room", width: 8, value: r => r.name },
      { header: "cp/t", width: 5, value: r => r.cpEt.toFixed(1) },
      { header: "harv", width: 5, value: r => r.harvestedEt.toFixed(1) },
      { header: "rot", width: 5, value: r => r.rot.toFixed(1) },
      { header: "rot%", width: 5, value: r => pct(r.rotPct) },
      { header: "busy", width: 5, value: r => pct(r.spawnBusy) },
      { header: "idLow", width: 5, value: r => pct(r.idleLow) },
      { header: "stor", width: 6, value: r => Math.round(r.storEnd) },
      { header: "adm", width: 4, value: r => r.plan?.mines ?? "-" },
      { header: "->ctr", width: 5, value: r => r.plan?.haulsToCtrl ?? "-" },
      { header: "up", width: 3, value: r => r.plan?.upCount ?? "-" },
      { header: "pSpn%", width: 5, value: r => (r.plan ? pct(r.plan.expectedSpawnLoad / SPAWN_RATE) : "-") },
      { header: "flips", width: 5, value: r => r.flips },
      { header: "ovrC%", width: 5, value: r => pct(r.overCapPct) }
    ],
    res.rooms,
    { showBodies: SHOW_BODIES }
  );
  for (const r of res.rooms) {
    if (r.firstFlip !== "-") console.log(`  ${r.name} firstFlip: ${r.firstFlip}`);
  }
}

if (!FULL) {
  if (ONLY !== "2") runMs1Probe();
  if (ONLY !== "1") runMs2Probe();
} else {
  if (ONLY !== "2") {
    const ms1Cases = [8, 12, 16].map(n => ({ name: `${n}src`, rcl: 4, exts: 20, sources: n, seed: true }));
    runDynamicSuite("MS-1 BASE: RCL4 + storage + 20ext", ms1Cases, TICKS, false);
    runDynamicSuite("MS-1 ORACLE-FILL: RCL4 auto-topped spawn+exts", ms1Cases, TICKS, true);
  }
  if (ONLY !== "1") {
    const ms2Cases = [4, 6, 8, 10, 12, 14, 16].map(n => ({ name: `${n}src`, rcl: 7, exts: 50, sources: n, seed: true }));
    runDynamicSuite("MS-2 BASE: RCL7 1sp + storage + 50ext", ms2Cases, TICKS, false);
    runDynamicSuite("MS-2 ORACLE-FILL: RCL7 auto-topped spawn+exts", ms2Cases, TICKS, true);
  }
}
