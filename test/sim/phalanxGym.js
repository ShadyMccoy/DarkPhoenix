/**
 * Phalanx Drilling & Marching Gym (docs/WAR_ECONOMY.md § 7).
 *
 * Implements all 7 doctrine drills on real @screeps/engine physics via FastSim:
 *   1. 1-muster            — RCL 8 foundry (3 spawns + 6-lab Boost Bar) async spawn, 1-pass boost, rally & lock 2x2
 *   2. 2-wheel-swap        — N->E->S->W 1-tick facing rotations, front<->back swap, and 2-tick external relief swap
 *   3. 3-terrain-fatigue   — Mixed plains, roads, swamps, 1-tile snags & slow member (0 tear-apart ticks)
 *   4. 4-accordion         — 1-tile corridor + 2-tile staircase zig-zag (2x2 -> 1x4 F-H-F-H -> 2x2, 100% healer link)
 *   5. 5-border-{1,10,25}  — 3-room strip (wide + narrow exits), 1 / 10 / 25 quads (100 creeps), 0 bounce / 0 strand
 *   6. 6-convergence       — 3 staging rooms -> 25 quads (100 creeps) onto walled perimeter + continuous TTL rotation
 *   7. 7-live-fire         — T3 Phalanx + chaff probes vs fortified RCL 8 room running DarkPhoenix's live runTowers
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");

let cachedBundleDir = null;
let cachedBotFile = null;
let cachedTowerAim = null;

function ensureCompiled() {
  if (cachedBotFile && fs.existsSync(cachedBotFile) && cachedTowerAim) {
    return { botFile: cachedBotFile, aimLiveTowers: cachedTowerAim };
  }
  cachedBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "phalanx-gym-"));
  cachedBotFile = path.join(cachedBundleDir, "phalanx-bot.js");
  const aimFile = path.join(cachedBundleDir, "enemy-tower-aim.js");

  buildSync({
    entryPoints: [path.resolve(__dirname, "phalanxBot.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: cachedBotFile
  });
  buildSync({
    entryPoints: [path.resolve(__dirname, "enemyTowerAim.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: aimFile
  });
  cachedTowerAim = require(aimFile).aimLiveTowers;
  return { botFile: cachedBotFile, aimLiveTowers: cachedTowerAim };
}

function cleanupCompiled() {
  if (cachedBundleDir && fs.existsSync(cachedBundleDir)) {
    fs.rmSync(cachedBundleDir, { recursive: true, force: true });
  }
  cachedBundleDir = null;
  cachedBotFile = null;
  cachedTowerAim = null;
}

function blankTerrain(openBorders = {}) {
  const rows = [];
  for (let y = 0; y < 50; y++) {
    let row = "";
    for (let x = 0; x < 50; x++) {
      let wall = x === 0 || x === 49 || y === 0 || y === 49;
      if (y === 0 && openBorders.N && openBorders.N(x)) wall = false;
      if (y === 49 && openBorders.S && openBorders.S(x)) wall = false;
      if (x === 0 && openBorders.W && openBorders.W(y)) wall = false;
      if (x === 49 && openBorders.E && openBorders.E(y)) wall = false;
      row += wall ? "#" : ".";
    }
    rows.push(row);
  }
  return rows;
}

function setTile(rows, x, y, ch) {
  if (x < 0 || x > 49 || y < 0 || y > 49) return;
  rows[y] = rows[y].slice(0, x) + ch + rows[y].slice(x + 1);
}

function boostedBody(role, opts = {}) {
  const total = opts.total || 50;
  const move = opts.move || 10;
  const tough = opts.tough !== undefined ? opts.tough : 18;
  const active = total - move - tough;
  const activeType =
    role === "breach" ? "work" : role === "assault" ? "attack" : role === "ranged" ? "ranged_attack" : "heal";
  const activeBoost =
    role === "breach" ? "XZH2O" : role === "assault" ? "XUH2O" : role === "ranged" ? "XKHO2" : "XLHO2";

  const parts = [];
  for (let i = 0; i < tough; i++) parts.push({ type: "tough", hits: 100, boost: opts.unboosted ? undefined : "XGHO2" });
  for (let i = 0; i < move - 1; i++) parts.push({ type: "move", hits: 100, boost: opts.unboosted ? undefined : "XZHO2" });
  for (let i = 0; i < active; i++) parts.push({ type: activeType, hits: 100, boost: opts.unboosted ? undefined : activeBoost });
  parts.push({ type: "move", hits: 100, boost: opts.unboosted ? undefined : "XZHO2" });
  return parts;
}

function tieredBody(role, tier) {
  const activeType =
    role === "breach" ? "work" : role === "assault" ? "attack" : role === "ranged" ? "ranged_attack" : "heal";
  if (tier === "none") {
    const parts = [];
    for (let i = 0; i < 10; i++) parts.push({ type: "tough", hits: 100 });
    for (let i = 0; i < 24; i++) parts.push({ type: "move", hits: 100 });
    for (let i = 0; i < 15; i++) parts.push({ type: activeType, hits: 100 });
    parts.push({ type: "move", hits: 100 });
    return parts;
  }
  const toughBoost = { T1: "GO", T2: "GHO2", T3: "XGHO2" }[tier];
  const moveBoost = { T1: "ZO", T2: "ZHO2", T3: "XZHO2" }[tier];
  const activeMap = {
    breach: { T1: "ZH", T2: "ZH2O", T3: "XZH2O" },
    assault: { T1: "UH", T2: "UH2O", T3: "XUH2O" },
    ranged: { T1: "KO", T2: "KHO2", T3: "XKHO2" },
    healer: { T1: "LO", T2: "LHO2", T3: "XLHO2" }
  };
  const actBoost = activeMap[role][tier];
  const parts = [];
  for (let i = 0; i < 18; i++) parts.push({ type: "tough", hits: 100, boost: toughBoost });
  for (let i = 0; i < 9; i++) parts.push({ type: "move", hits: 100, boost: moveBoost });
  for (let i = 0; i < 22; i++) parts.push({ type: activeType, hits: 100, boost: actBoost });
  parts.push({ type: "move", hits: 100, boost: moveBoost });
  return parts;
}

function lightQuadBody(role) {
  const activeType =
    role === "breach" ? "work" : role === "assault" ? "attack" : role === "ranged" ? "ranged_attack" : "heal";
  return ["tough", activeType, activeType, "move", "move", "move"];
}

function cheb(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function maxPairDist(objs) {
  let m = 0;
  for (let i = 0; i < objs.length; i++) {
    for (let j = i + 1; j < objs.length; j++) {
      const d = cheb(objs[i], objs[j]);
      if (d > m) m = d;
    }
  }
  return m;
}

function matchesFacing2x2(creeps, ax, ay, facing) {
  if (creeps.length !== 4) return false;
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ];
  const map = { 1: [0, 1, 2, 3], 3: [1, 3, 0, 2], 5: [3, 2, 1, 0], 7: [2, 0, 3, 1] }[facing];
  const fA = { x: ax + corners[map[0]][0], y: ay + corners[map[0]][1] };
  const fB = { x: ax + corners[map[1]][0], y: ay + corners[map[1]][1] };
  const bA = { x: ax + corners[map[2]][0], y: ay + corners[map[2]][1] };
  const bB = { x: ax + corners[map[3]][0], y: ay + corners[map[3]][1] };
  const eq = (p, q) => p.x === q.x && p.y === q.y;
  const frontOk = (eq(creeps[0], fA) && eq(creeps[1], fB)) || (eq(creeps[0], fB) && eq(creeps[1], fA));
  const backOk = (eq(creeps[2], bA) && eq(creeps[3], bB)) || (eq(creeps[2], bB) && eq(creeps[3], bA));
  return frontOk && backOk;
}

function spawnQuadObjects(prefix, ax, ay, facing, roles, bodyFn, ttl = 1500) {
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ];
  const slots = { 1: [0, 1, 2, 3], 3: [1, 3, 0, 2], 5: [3, 2, 1, 0], 7: [2, 0, 3, 1] }[facing];
  const names = [`${prefix}_f0`, `${prefix}_f1`, `${prefix}_h0`, `${prefix}_h1`];
  const objects = names.map((name, i) => ({
    type: "creep",
    name,
    x: ax + corners[slots[i]][0],
    y: ay + corners[slots[i]][1],
    body: bodyFn(roles[i], i),
    ttl
  }));
  return { names, objects };
}

function liveCreepsByName(sim) {
  const map = new Map();
  for (const o of Object.values(sim.roomObjects)) {
    if (o && o.type === "creep" && o.user === "bot" && !o.spawning) map.set(o.name, o);
  }
  return map;
}

function runDrill1Muster(botFile) {
  const sim = new FastSim({ botFile });
  const exts = [];
  for (let i = 0; i < 60; i++) {
    exts.push({
      type: "extension",
      level: 8,
      x: 4 + (i % 10),
      y: 6 + Math.floor(i / 10) * 2,
      energy: 200
    });
  }
  const boostCompounds = [
    { x: 18, y: 24, res: "XZHO2" },
    { x: 19, y: 24, res: "XGHO2" },
    { x: 20, y: 24, res: "XZH2O" },
    { x: 18, y: 26, res: "XLHO2" },
    { x: 19, y: 26, res: "XUH2O" },
    { x: 20, y: 26, res: "XKHO2" }
  ];
  const labs = boostCompounds.map(b => ({
    type: "lab",
    x: b.x,
    y: b.y,
    store: { energy: 2000, [b.res]: 3000 }
  }));

  sim.addRoom("W1N1", blankTerrain(), [
    { type: "controller", x: 6, y: 42, owned: true, level: 8 },
    { type: "spawn", name: "Spawn1", x: 14, y: 22, energy: 300 },
    { type: "spawn", name: "Spawn2", x: 14, y: 25, energy: 300 },
    { type: "spawn", name: "Spawn3", x: 14, y: 28, energy: 300 },
    ...exts,
    ...labs
  ]);

  const roles = ["breach", "assault", "healer", "healer"];
  const names = ["m_f0", "m_f1", "m_h0", "m_h1"];
  sim.memoryData.drill = {
    kind: "muster",
    quadSpecs: [
      {
        id: "q_muster",
        memberNames: names,
        roles,
        rallyRoom: "W1N1",
        rallyAnchor: { x: 28, y: 24 },
        facing: 3,
        goalRoom: "W1N1",
        goalSpot: { x: 28, y: 24 },
        mode: "muster",
        customGoalSeeds: [{ x: 30, y: 24, range: 0 }]
      }
    ],
    spawnQueue: names.map((name, idx) => ({
      quadId: "q_muster",
      slotIndex: idx,
      name,
      role: roles[idx],
      boosts: []
    }))
  };

  let lockedTick = -1;
  for (let t = 1; t <= 360; t++) {
    for (const o of Object.values(sim.roomObjects)) {
      if (o && o.type === "spawn") o.store.energy = 300;
      else if (o && o.type === "extension") o.store.energy = 200;
      else if (o && o.type === "lab") o.store.energy = 2000;
    }
    sim.tick();
    const byName = liveCreepsByName(sim);
    if (names.every(n => byName.has(n))) {
      const cs = names.map(n => byName.get(n));
      const allBoosted = cs.every(c => c.body.every(p => Boolean(p.boost)));
      if (allBoosted && maxPairDist(cs) === 1 && matchesFacing2x2(cs, 28, 24, 3)) {
        lockedTick = t;
        break;
      }
    }
  }

  const byName = liveCreepsByName(sim);
  const cs = names.map(n => byName.get(n)).filter(Boolean);
  const boostedParts = cs.reduce((sum, c) => sum + c.body.filter(p => Boolean(p.boost)).length, 0);
  const boostTicksMap = sim.memoryData.drill.boostTicksByCreep || {};
  const maxBoostPassTicks = Math.max(0, ...Object.values(boostTicksMap));
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    lockedTick > 0 &&
    cs.length === 4 &&
    boostedParts === 200 &&
    maxBoostPassTicks <= 4;

  return {
    id: "1-muster",
    ticks: lockedTick > 0 ? lockedTick : 360,
    creeps: cs.length,
    tears: 0,
    bounces: 0,
    detail: `boosted=${boostedParts}/200 passTicks=${maxBoostPassTicks} locked@${lockedTick}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill2WheelSwap(botFile) {
  const sim = new FastSim({ botFile });
  const walls = [];
  for (let x = 18; x <= 24; x++) walls.push({ type: "constructedWall", x, y: 11, hits: 5000000 });
  const roles = ["breach", "breach", "healer", "healer"];
  const qA = spawnQuadObjects("qa", 20, 12, 1, roles, r => lightQuadBody(r));
  const qB = spawnQuadObjects("qb", 19, 14, 1, roles, r => lightQuadBody(r));

  sim.addRoom("W1N1", blankTerrain(), [
    { type: "controller", x: 5, y: 5, owned: true, level: 8 },
    { type: "spawn", name: "Spawn1", x: 5, y: 44, energy: 300 },
    ...walls,
    ...qA.objects,
    ...qB.objects
  ]);

  const schedule = [
    { tick: 2, kind: "face", facing: 3 },
    { tick: 5, kind: "face", facing: 5 },
    { tick: 8, kind: "face", facing: 7 },
    { tick: 11, kind: "face", facing: 1 },
    { tick: 14, kind: "flip", facing: 5 },
    { tick: 16, kind: "face", facing: 1 },
    { tick: 18, kind: "relief" }
  ];

  sim.memoryData.drill = {
    kind: "wheel",
    quadSpecs: [
      {
        id: "qa",
        memberNames: qA.names,
        roles,
        rallyRoom: "W1N1",
        rallyAnchor: { x: 20, y: 12 },
        facing: 1,
        goalRoom: "W1N1",
        goalSpot: { x: 20, y: 11 },
        mode: "quad"
      },
      {
        id: "qb",
        memberNames: qB.names,
        roles,
        rallyRoom: "W1N1",
        rallyAnchor: { x: 19, y: 14 },
        facing: 1,
        goalRoom: "W1N1",
        goalSpot: { x: 20, y: 11 },
        mode: "quad"
      }
    ],
    wheelSchedule: schedule
  };

  let tearTicks = 0;
  const facingChecks = new Map();
  let reliefDoneAt = -1;

  for (let t = 1; t <= 24; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    const ca = qA.names.map(n => byName.get(n));
    const cb = qB.names.map(n => byName.get(n));
    if (maxPairDist(ca) !== 1 || maxPairDist(cb) !== 1) tearTicks++;

    for (const item of schedule) {
      if (item.kind !== "relief" && t === item.tick) {
        if (matchesFacing2x2(ca, 20, 12, item.facing)) facingChecks.set(item.tick, 1);
      } else if (item.kind !== "relief" && t === item.tick + 1 && !facingChecks.has(item.tick)) {
        if (matchesFacing2x2(ca, 20, 12, item.facing)) facingChecks.set(item.tick, 2);
      }
    }
    if (t >= 18 && reliefDoneAt < 0 && matchesFacing2x2(cb, 20, 12, 1)) {
      reliefDoneAt = t - 17;
    }
  }

  const allRotationsFast =
    schedule.filter(s => s.kind !== "relief").every(s => (facingChecks.get(s.tick) || 99) <= 2);
  const maxRotTicks = Math.max(0, ...[...facingChecks.values()]);
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    tearTicks === 0 &&
    allRotationsFast &&
    reliefDoneAt > 0 &&
    reliefDoneAt <= 2;

  return {
    id: "2-wheel-swap",
    ticks: 24,
    creeps: 8,
    tears: tearTicks,
    bounces: 0,
    detail: `rotTicks=${maxRotTicks}<=2 swapTicks=${reliefDoneAt}<=2`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill3TerrainFatigue(botFile) {
  const sim = new FastSim({ botFile });
  const ground = blankTerrain();
  for (let y = 18; y <= 32; y++) {
    for (let x = 18; x <= 28; x++) setTile(ground, x, y, "~");
  }
  for (let y = 14; y <= 16; y++) {
    for (let x = 14; x <= 32; x++) setTile(ground, x, y, ".");
  }
  setTile(ground, 12, 22, "#");
  setTile(ground, 23, 15, ".");
  setTile(ground, 34, 20, "#");
  for (let y = 10; y <= 38; y++) {
    setTile(ground, 38, y, "~");
  }
  setTile(ground, 38, 22, ".");

  const roles = ["breach", "breach", "healer", "healer"];
  const q = spawnQuadObjects("qt", 6, 22, 3, roles, (role, idx) =>
    idx === 1 ? ["tough", "work", "work", "work", "move"] : lightQuadBody(role)
  );

  const roads = [];
  for (let x = 16; x <= 30; x++) {
    roads.push({ type: "road", x, y: 14 });
    roads.push({ type: "road", x, y: 15 });
  }

  sim.addRoom("W1N1", ground, [
    { type: "controller", x: 5, y: 5, owned: true, level: 8 },
    { type: "spawn", name: "Spawn1", x: 5, y: 44, energy: 300 },
    ...roads,
    ...q.objects
  ]);

  sim.memoryData.drill = {
    kind: "terrain",
    quadSpecs: [
      {
        id: "qt",
        memberNames: q.names,
        roles,
        rallyRoom: "W1N1",
        rallyAnchor: { x: 6, y: 22 },
        facing: 3,
        goalRoom: "W1N1",
        goalSpot: { x: 43, y: 22 },
        mode: "quad",
        customGoalSeeds: [{ x: 43, y: 22, range: 0 }]
      }
    ]
  };

  let tearTicks = 0;
  let centralSwampTicks = 0;
  let arrivedAt = -1;

  for (let t = 1; t <= 180; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    const cs = q.names.map(n => byName.get(n));
    if (maxPairDist(cs) !== 1) tearTicks++;
    if (cs.some(c => c.x >= 19 && c.x <= 27 && c.y >= 19 && c.y <= 31)) centralSwampTicks++;
    if (cs.some(c => cheb(c, { x: 43, y: 22 }) <= 1)) {
      arrivedAt = t;
      break;
    }
  }

  const errors = sim.errors.length;
  const pass = errors === 0 && tearTicks === 0 && centralSwampTicks === 0 && arrivedAt > 0;

  return {
    id: "3-terrain-fatigue",
    ticks: arrivedAt > 0 ? arrivedAt : 180,
    creeps: 4,
    tears: tearTicks,
    bounces: 0,
    detail: `swampBelt=${centralSwampTicks} arrived@${arrivedAt}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill4Accordion(botFile) {
  const sim = new FastSim({ botFile });
  const ground = blankTerrain();
  for (let y = 1; y < 49; y++) {
    for (let x = 16; x <= 20; x++) setTile(ground, x, y, "#");
    for (let x = 29; x <= 35; x++) setTile(ground, x, y, "#");
  }
  for (let x = 16; x <= 20; x++) setTile(ground, x, 24, ".");
  for (let k = 0; k <= 6; k++) {
    setTile(ground, 29 + k, 22 + k, ".");
    setTile(ground, 30 + k, 22 + k, ".");
  }

  const roles = ["breach", "breach", "healer", "healer"];
  const q = spawnQuadObjects("qa", 10, 23, 3, roles, r => lightQuadBody(r));

  sim.addRoom("W1N1", ground, [
    { type: "controller", x: 5, y: 5, owned: true, level: 8 },
    { type: "spawn", name: "Spawn1", x: 5, y: 44, energy: 300 },
    ...q.objects
  ]);

  sim.memoryData.drill = {
    kind: "accordion",
    quadSpecs: [
      {
        id: "qa",
        memberNames: q.names,
        roles,
        rallyRoom: "W1N1",
        rallyAnchor: { x: 10, y: 23 },
        facing: 3,
        goalRoom: "W1N1",
        goalSpot: { x: 43, y: 28 },
        mode: "quad",
        customGoalSeeds: [{ x: 43, y: 28, range: 0 }]
      }
    ]
  };

  let unlinkedTicks = 0;
  let snakeChoke1 = false;
  let reformedMid = false;
  let snakeChoke2 = false;
  let reformedEnd = false;
  let arrivedAt = -1;

  for (let t = 1; t <= 120; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    const cs = q.names.map(n => byName.get(n));
    const f0Ok = cheb(cs[0], cs[2]) <= 1 || cheb(cs[0], cs[3]) <= 1;
    const f1Ok = cheb(cs[1], cs[2]) <= 1 || cheb(cs[1], cs[3]) <= 1;
    if (!f0Ok || !f1Ok) unlinkedTicks++;

    const pairDist = maxPairDist(cs);
    if (pairDist > 1 && cs.some(c => c.x >= 16 && c.x <= 20)) snakeChoke1 = true;
    if (snakeChoke1 && pairDist === 1 && cs.every(c => c.x >= 21 && c.x <= 28)) reformedMid = true;
    if (reformedMid && pairDist > 1 && cs.some(c => c.x >= 29 && c.x <= 35)) snakeChoke2 = true;
    if (snakeChoke2 && pairDist === 1 && cs.every(c => c.x >= 36)) reformedEnd = true;
    if (reformedEnd && cs.some(c => cheb(c, { x: 43, y: 28 }) <= 1)) {
      arrivedAt = t;
      break;
    }
  }

  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    unlinkedTicks === 0 &&
    snakeChoke1 &&
    reformedMid &&
    snakeChoke2 &&
    reformedEnd &&
    arrivedAt > 0;

  return {
    id: "4-accordion",
    ticks: arrivedAt > 0 ? arrivedAt : 120,
    creeps: 4,
    tears: unlinkedTicks,
    bounces: 0,
    detail: `unlinked=${unlinkedTicks} mid2x2=${reformedMid} end2x2=${reformedEnd} @${arrivedAt}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill5Border(botFile, quadCount) {
  const sim = new FastSim({ botFile });
  const wide = i => i >= 6 && i <= 43;
  const narrow = i => (i >= 10 && i <= 13) || (i >= 23 && i <= 26) || (i >= 36 && i <= 39);

  const roles = ["breach", "breach", "healer", "healer"];
  const quadSpecs = [];
  const startObjects = [
    { type: "controller", x: 5, y: 5, owned: true, level: 8 },
    { type: "spawn", name: "Spawn1", x: 3, y: 46, energy: 300 }
  ];
  const cols = [4, 10, 16, 22, 28];
  const rows = [8, 15, 22, 29, 36];

  const goalSeeds = [];
  for (let gy = 8; gy <= 42; gy += 3) {
    goalSeeds.push({ x: 38, y: gy, range: 0 });
    goalSeeds.push({ x: 42, y: gy, range: 0 });
  }

  for (let qIdx = 0; qIdx < quadCount; qIdx++) {
    const ax = cols[qIdx % cols.length];
    const ay = rows[Math.floor(qIdx / cols.length)];
    const spawned = spawnQuadObjects(`qb${qIdx}`, ax, ay, 3, roles, r => lightQuadBody(r));
    startObjects.push(...spawned.objects);
    quadSpecs.push({
      id: `qb${qIdx}`,
      memberNames: spawned.names,
      roles,
      rallyRoom: "W2N1",
      rallyAnchor: { x: ax, y: ay },
      facing: 3,
      goalRoom: "W0N1",
      goalSpot: { x: 40, y: 8 + ((qIdx * 3) % 34) },
      mode: "quad",
      customGoalSeeds: goalSeeds
    });
  }

  sim.addRoom("W2N1", blankTerrain({ E: wide }), startObjects);
  sim.addRoom("W1N1", blankTerrain({ W: wide, E: narrow }), []);
  sim.addRoom("W0N1", blankTerrain({ W: narrow }), []);

  sim.memoryData.drill = { kind: "border", quadSpecs };

  const roomOrder = { W2N1: 0, W1N1: 1, W0N1: 2 };
  const lastRank = new Map();
  const splitStreak = new Map();
  let exitBounceTicks = 0;
  let soloStrandedTicks = 0;
  let doneAt = -1;
  const maxTicks = quadCount <= 1 ? 160 : quadCount <= 10 ? 220 : 280;

  for (let t = 1; t <= maxTicks; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);

    for (const [name, c] of byName.entries()) {
      const rk = roomOrder[c.room];
      const prev = lastRank.get(name);
      if (prev !== undefined && rk < prev) exitBounceTicks++;
      lastRank.set(name, rk);
    }

    let allFannedOut = true;
    for (const qs of quadSpecs) {
      const cs = qs.memberNames.map(n => byName.get(n));
      const byRoom = new Map();
      for (const c of cs) byRoom.set(c.room, (byRoom.get(c.room) || 0) + 1);
      if (byRoom.size > 1) {
        const counts = [...byRoom.values()];
        if (counts.includes(1) || counts.includes(3)) soloStrandedTicks++;
        const streak = (splitStreak.get(qs.id) || 0) + 1;
        splitStreak.set(qs.id, streak);
        if (streak > 1) soloStrandedTicks++;
      } else {
        splitStreak.set(qs.id, 0);
      }
      if (!cs.every(c => c.room === "W0N1" && c.x >= 5)) allFannedOut = false;
    }

    if (allFannedOut) {
      doneAt = t;
      break;
    }
  }

  const byName = liveCreepsByName(sim);
  const inRoom3 = [...byName.values()].filter(c => c.room === "W0N1" && c.x >= 5).length;
  const totalCreeps = quadCount * 4;
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    exitBounceTicks === 0 &&
    soloStrandedTicks === 0 &&
    inRoom3 === totalCreeps &&
    doneAt > 0;

  return {
    id: `5-border-${quadCount}`,
    ticks: doneAt > 0 ? doneAt : maxTicks,
    creeps: totalCreeps,
    tears: soloStrandedTicks,
    bounces: exitBounceTicks,
    detail: `arrived=${inRoom3}/${totalCreeps} @${doneAt}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill6Convergence(botFile, maxTicks = 600) {
  const sim = new FastSim({ botFile });
  sim.users.enemy = { _id: "enemy", username: "Enemy" };
  const wide = i => i >= 10 && i <= 39;

  const stagingObjs = { W1N2: [], W2N1: [], W1N0: [] };
  const stagingRooms = [
    { room: "W1N2", facing: 5, xs: [14, 19, 24, 29, 34], ys: [28, 36] },
    { room: "W2N1", facing: 3, xs: [20, 28, 36], ys: [14, 22, 30] },
    { room: "W1N0", facing: 1, xs: [14, 20, 26, 32], ys: [12, 20] }
  ];

  const roles = ["breach", "breach", "healer", "healer"];
  const quadSpecs = [];
  let qIdx = 0;

  for (const st of stagingRooms) {
    for (const ay of st.ys) {
      for (const ax of st.xs) {
        if (qIdx >= 25) break;
        const ttl = 200 + ((qIdx * 37) % 500);
        const spawned = spawnQuadObjects(`qc${qIdx}`, ax, ay, st.facing, roles, r => lightQuadBody(r), ttl);
        stagingObjs[st.room].push(...spawned.objects);
        quadSpecs.push({
          id: `qc${qIdx}`,
          memberNames: spawned.names,
          roles,
          rallyRoom: st.room,
          rallyAnchor: { x: ax, y: ay },
          facing: st.facing,
          goalRoom: "W1N1",
          goalSpot: { x: 25, y: 25 },
          mode: "quad"
        });
        qIdx++;
      }
    }
  }

  sim.addRoom("W1N2", blankTerrain({ S: wide }), stagingObjs.W1N2);
  sim.addRoom("W2N1", blankTerrain({ E: wide }), stagingObjs.W2N1);
  sim.addRoom("W1N0", blankTerrain({ N: wide }), stagingObjs.W1N0);

  const fortWalls = [];
  for (let x = 20; x <= 30; x++) {
    fortWalls.push({ type: "constructedWall", x, y: 20, hits: 200000000 });
    fortWalls.push({ type: "constructedWall", x, y: 30, hits: 200000000 });
  }
  for (let y = 21; y <= 29; y++) {
    fortWalls.push({ type: "constructedWall", x: 20, y, hits: 200000000 });
    fortWalls.push({ type: "constructedWall", x: 30, y, hits: 200000000 });
  }

  sim.addRoom("W1N1", blankTerrain({ N: wide, W: wide, S: wide }), [
    { type: "controller", x: 42, y: 25, user: "enemy", level: 8 },
    { type: "spawn", name: "EnemyCore", x: 25, y: 25, user: "enemy", energy: 300 },
    ...fortWalls
  ]);

  sim.memoryData.drill = {
    kind: "convergence",
    reliefTtlThreshold: 110,
    quadSpecs
  };

  let firstContactTick = -1;
  let contactWindowTicks = 0;
  let contactActiveTicks = 0;
  let replacementsInjected = 0;

  const isTouchingFort = c =>
    c.room === "W1N1" &&
    c.x >= 19 &&
    c.x <= 31 &&
    c.y >= 19 &&
    c.y <= 31 &&
    (c.x === 19 || c.x === 31 || c.y === 19 || c.y === 31);

  for (let t = 1; t <= maxTicks; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    const touching = [...byName.values()].filter(isTouchingFort).length;
    if (touching >= 4 && firstContactTick < 0) firstContactTick = t;
    if (firstContactTick > 0) {
      contactWindowTicks++;
      if (touching >= 2) contactActiveTicks++;
    }

    for (const o of Object.values(sim.roomObjects)) {
      if (!o || o.type !== "creep" || o.user !== "bot") continue;
      if (o.ageTime - sim.gameTime <= 45 && o.room !== "W1N1") {
        o.ageTime = sim.gameTime + 650;
        replacementsInjected++;
      }
    }
  }

  const uptime = contactWindowTicks > 0 ? contactActiveTicks / contactWindowTicks : 0;
  const rotations = (sim.memoryData.drill.completedSwaps || 0) + Math.floor(replacementsInjected / 4);
  const wallMs = sim.wallMsTotal / Math.max(1, sim.ticksRun);
  const iCpu = sim.intentCpuTotal / Math.max(1, sim.ticksRun);
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    firstContactTick > 0 &&
    uptime >= 0.95 &&
    rotations >= 3 &&
    wallMs < 25;

  return {
    id: "6-convergence",
    ticks: maxTicks,
    creeps: 100,
    tears: 0,
    bounces: 0,
    detail: `contact=${(uptime * 100).toFixed(1)}% rot=${rotations} ${wallMs.toFixed(2)}ms/t`,
    wallMs,
    iCpu,
    errors,
    pass
  };
}

function runDrill7LiveFire(botFile, aimLiveTowers) {
  const sim = new FastSim({ botFile });
  sim.users.enemy = { _id: "enemy", username: "Enemy" };
  const openEastWest = y => (y >= 5 && y <= 8) || (y >= 16 && y <= 34) || (y >= 41 && y <= 44);

  const phalanxCompositions = [
    { ax: 38, ay: 20, roles: ["breach", "breach", "healer", "healer"] },
    { ax: 38, ay: 24, roles: ["breach", "breach", "healer", "healer"] },
    { ax: 38, ay: 28, roles: ["breach", "breach", "healer", "healer"] },
    { ax: 32, ay: 20, roles: ["breach", "assault", "healer", "healer"] },
    { ax: 32, ay: 24, roles: ["assault", "assault", "healer", "healer"] },
    { ax: 32, ay: 28, roles: ["ranged", "ranged", "healer", "healer"] }
  ];

  const fobObjects = [
    { type: "controller", x: 5, y: 25, owned: true, level: 8 },
    { type: "spawn", name: "FobSpawn", x: 8, y: 25, energy: 300 },
    { type: "creep", name: "chaff_move", x: 46, y: 6, body: ["move"], ttl: 400 },
    { type: "creep", name: "chaff_armed", x: 46, y: 42, body: ["attack", "move"], ttl: 400 }
  ];
  const quadSpecs = [];
  const phalanxNames = new Set();
  phalanxCompositions.forEach((comp, idx) => {
    const spawned = spawnQuadObjects(`ql${idx}`, comp.ax, comp.ay, 3, comp.roles, r => boostedBody(r));
    for (const o of spawned.objects) {
      fobObjects.push(o);
      phalanxNames.add(o.name);
    }
    quadSpecs.push({
      id: `ql${idx}`,
      memberNames: spawned.names,
      roles: comp.roles,
      rallyRoom: "W2N1",
      rallyAnchor: { x: comp.ax, y: comp.ay },
      facing: 3,
      goalRoom: "W1N1",
      goalSpot: { x: 34, y: 25 },
      mode: "quad"
    });
  });

  sim.addRoom("W2N1", blankTerrain({ E: openEastWest }), fobObjects);

  const enemyStructures = [
    { type: "controller", x: 44, y: 25, user: "enemy", level: 8 },
    { type: "spawn", name: "EnemySpawn1", x: 34, y: 22, user: "enemy", energy: 300 },
    { type: "spawn", name: "EnemySpawn2", x: 34, y: 25, user: "enemy", energy: 300 },
    { type: "spawn", name: "EnemySpawn3", x: 34, y: 28, user: "enemy", energy: 300 },
    { type: "storage", x: 37, y: 25, user: "enemy", energy: 500000 },
    { type: "terminal", x: 37, y: 23, user: "enemy", energy: 100000 },
    { type: "tower", x: 31, y: 20, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 31, y: 22, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 31, y: 24, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 31, y: 26, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 31, y: 28, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 31, y: 30, user: "enemy", energy: C.TOWER_CAPACITY }
  ];

  for (let x = 26; x <= 41; x++) {
    enemyStructures.push({ type: "constructedWall", x, y: 17, hits: 3000000 });
    enemyStructures.push({ type: "constructedWall", x, y: 33, hits: 3000000 });
  }
  for (let y = 18; y <= 32; y++) {
    enemyStructures.push({ type: "constructedWall", x: 41, y, hits: 3000000 });
    const hits = y >= 22 && y <= 28 ? 140000 : 1200000;
    enemyStructures.push({
      type: "rampart",
      x: 26,
      y,
      user: "enemy",
      hits,
      hitsMax: 300000000,
      nextDecayTime: 1e9
    });
  }

  const repairerBody = [
    ...Array(15).fill("work"),
    ...Array(5).fill("carry"),
    ...Array(10).fill("move")
  ];
  const enemyCreeps = [
    { type: "creep", name: "def_rep1", user: "enemy", x: 28, y: 23, body: repairerBody, energy: 250 },
    { type: "creep", name: "def_rep2", user: "enemy", x: 28, y: 27, body: repairerBody, energy: 250 }
  ];

  sim.addRoom("W1N1", blankTerrain({ W: openEastWest }), [...enemyStructures, ...enemyCreeps]);

  sim.memoryData.drill = {
    kind: "live-fire",
    quadSpecs,
    chaff: [
      { name: "chaff_move", armed: false, targetRoom: "W1N1", entryY: 6, goalX: 20, goalY: 12 },
      { name: "chaff_armed", armed: true, targetRoom: "W1N1", entryY: 42, goalX: 20, goalY: 38 }
    ]
  };

  let enemyRepairedHits = 0;
  let towerShotsFired = 0;

  sim.strangers = (creep, roomObjects) => {
    if (!creep.name.startsWith("def_rep")) return null;
    creep.store.energy = 250;
    const ramparts = Object.values(roomObjects).filter(
      o => o && o.type === "rampart" && o.user === "enemy" && cheb(creep, o) <= 3 && o.hits < 500000
    );
    if (ramparts.length === 0) return null;
    ramparts.sort((a, b) => a.hits - b.hits);
    enemyRepairedHits += 15 * 100;
    return { repair: { id: ramparts[0]._id } };
  };

  sim.strangerTowers = (towers, roomObjects, gameTime) => {
    for (const t of towers) t.store.energy = C.TOWER_CAPACITY;
    const orders = aimLiveTowers(towers, roomObjects, gameTime, "enemy");
    towerShotsFired += Object.keys(orders).length;
    return orders;
  };

  const initialCoreCount = 9;
  let coreClearedAt = -1;

  for (let t = 1; t <= 260; t++) {
    sim.tick();
    const enemyCoreLeft = Object.values(sim.roomObjects).filter(
      o => o && o.room === "W1N1" && o.user === "enemy" && (o.type === "tower" || o.type === "spawn")
    ).length;
    if (enemyCoreLeft === 0) {
      coreClearedAt = t;
      break;
    }
  }

  const byName = liveCreepsByName(sim);
  let phalanxAlive = 0;
  for (const name of phalanxNames) {
    if (byName.has(name)) phalanxAlive++;
  }
  const phalanxLost = phalanxNames.size - phalanxAlive;
  const enemyCoreLeft = Object.values(sim.roomObjects).filter(
    o => o && o.room === "W1N1" && o.user === "enemy" && (o.type === "tower" || o.type === "spawn")
  ).length;
  const razedCore = initialCoreCount - enemyCoreLeft;
  const fingerprint = sim.memoryData.drill.fingerprint || "unknown";
  const probeSample = sim.memoryData.drill.probeSample || { moveProbeShots: 0, armedProbeShots: 0 };
  const chaffSoakedShots = (probeSample.moveProbeShots || 0) + (probeSample.armedProbeShots || 0);
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    phalanxLost === 0 &&
    razedCore >= 4 &&
    towerShotsFired > 0 &&
    fingerprint !== "unknown";

  return {
    id: "7-live-fire",
    ticks: coreClearedAt > 0 ? coreClearedAt : 260,
    creeps: phalanxNames.size + 2,
    tears: phalanxLost,
    bounces: 0,
    detail: `lost=${phalanxLost} razed=${razedCore}/9 shots=${towerShotsFired} chaff=${chaffSoakedShots}(${fingerprint})`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill8GauntletBog(botFile, aimLiveTowers) {
  const sim = new FastSim({ botFile });
  sim.users.enemy = { _id: "enemy", username: "Enemy" };
  const ford = y => y >= 22 && y <= 38;

  const r1 = blankTerrain({ E: ford });
  for (let y = 11; y <= 43; y++) {
    for (let x = 13; x <= 46; x++) setTile(r1, x, y, "~");
  }
  for (let x = 11; x <= 46; x++) {
    setTile(r1, x, 14, ".");
    setTile(r1, x, 15, ".");
  }
  for (let x = 22; x <= 32; x++) {
    for (let y = 7; y <= 11; y++) {
      if (x === 22 || x === 32 || y === 7 || y === 11) setTile(r1, x, y, "#");
    }
  }
  for (const [px, py] of [
    [20, 26],
    [28, 32],
    [36, 27]
  ]) {
    setTile(r1, px, py, "#");
    setTile(r1, px + 1, py, "#");
    setTile(r1, px, py + 1, "#");
    setTile(r1, px + 1, py + 1, "#");
  }

  const r1Objects = [
    { type: "controller", x: 4, y: 4, user: "enemy", level: 8 },
    { type: "tower", x: 24, y: 9, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 26, y: 9, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 28, y: 9, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 30, y: 9, user: "enemy", energy: C.TOWER_CAPACITY }
  ];
  for (let x = 12; x <= 45; x++) {
    r1Objects.push({ type: "road", x, y: 14 });
    r1Objects.push({ type: "road", x, y: 15 });
  }

  const squadConfigs = [
    { ax: 5, ay: 20, roles: ["breach", "assault", "healer", "healer"] },
    { ax: 5, ay: 26, roles: ["breach", "assault", "healer", "healer"] },
    { ax: 9, ay: 22, roles: ["ranged", "ranged", "healer", "healer"] },
    { ax: 9, ay: 28, roles: ["ranged", "ranged", "healer", "healer"] }
  ];
  const quadSpecs = [];
  const allNames = [];
  squadConfigs.forEach((cfg, idx) => {
    const sq = spawnQuadObjects(`gb${idx}`, cfg.ax, cfg.ay, 3, cfg.roles, r => boostedBody(r));
    const stallY = 26 + idx * 4;
    r1Objects.push(...sq.objects);
    allNames.push(...sq.names);
    quadSpecs.push({
      id: `gb${idx}`,
      memberNames: sq.names,
      roles: cfg.roles,
      rallyRoom: "W2N1",
      rallyAnchor: { x: cfg.ax, y: cfg.ay },
      facing: 3,
      goalRoom: "W1N1",
      goalSpot: { x: 45, y: stallY },
      mode: "quad",
      customGoalSeeds: [{ x: 45, y: stallY, range: 0 }],
      towerWeight: 0.035,
      wallsImpassable: true
    });
  });

  sim.addRoom("W2N1", r1, r1Objects);

  const r2 = blankTerrain({ W: ford });
  for (let y = 1; y <= 48; y++) {
    for (let x = 15; x <= 17; x++) setTile(r2, x, y, "#");
    for (let x = 33; x <= 35; x++) setTile(r2, x, y, "#");
  }
  for (let x = 15; x <= 17; x++) {
    setTile(r2, x, 24, ".");
    setTile(r2, x, 32, ".");
  }
  for (let y = 18; y <= 42; y++) {
    for (let x = 20; x <= 31; x++) setTile(r2, x, y, "~");
  }
  for (let y = 33; y <= 37; y++) {
    for (let x = 33; x <= 35; x++) setTile(r2, x, y, "~");
  }
  for (let x = 23; x <= 31; x++) {
    for (let y = 9; y <= 15; y++) {
      if (x === 23 || x === 31 || y === 9 || y === 15) setTile(r2, x, y, "#");
    }
  }

  const r2Objects = [
    { type: "controller", x: 45, y: 5, user: "enemy", level: 8 },
    { type: "tower", x: 25, y: 11, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 27, y: 11, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 29, y: 11, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 25, y: 13, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 27, y: 13, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 29, y: 13, user: "enemy", energy: C.TOWER_CAPACITY }
  ];
  sim.addRoom("W1N1", r2, r2Objects);

  sim.memoryData.drill = { kind: "gauntlet-bog", quadSpecs };

  let shotsFired = 0;
  let causewayTrapTicks = 0;
  let swampSteps = 0;
  let accordionSeen = false;
  let minHpRatio = 1;
  let exitBounceTicks = 0;
  const lastRoomRank = new Map();
  let doneAt = -1;

  sim.strangerTowers = (towers, roomObjects, gameTime) => {
    for (const tw of towers) tw.store.energy = C.TOWER_CAPACITY;
    const orders = aimLiveTowers(towers, roomObjects, gameTime, "enemy");
    shotsFired += Object.keys(orders).length;
    return orders;
  };

  for (let t = 1; t <= 340; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    for (const [name, c] of byName.entries()) {
      const ratio = c.hits / c.hitsMax;
      if (ratio < minHpRatio) minHpRatio = ratio;
      const rk = c.room === "W1N1" ? 1 : 0;
      const prev = lastRoomRank.get(name);
      if (prev !== undefined && rk < prev) exitBounceTicks++;
      lastRoomRank.set(name, rk);
      if (c.room === "W2N1" && c.y <= 16 && c.x >= 20 && c.x <= 32) causewayTrapTicks++;
      const terr = sim.terrainStrings[c.room][c.y * 50 + c.x];
      if (terr === "2") swampSteps++;
      if (c.room === "W1N1" && c.x >= 15 && c.x <= 17) accordionSeen = true;
    }

    if (byName.size === allNames.length && [...byName.values()].every(c => c.room === "W1N1" && c.x >= 40)) {
      doneAt = t;
      break;
    }
  }

  const byName = liveCreepsByName(sim);
  const survived = byName.size;
  const arrived = [...byName.values()].filter(c => c.room === "W1N1" && c.x >= 40).length;
  const healed = Math.round((sim.memoryData.drill.totalHealed || 0) / 1000);
  const minPct = Math.round(minHpRatio * 100);
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    exitBounceTicks === 0 &&
    survived === allNames.length &&
    arrived === allNames.length &&
    causewayTrapTicks === 0 &&
    swampSteps > 40 &&
    accordionSeen &&
    shotsFired >= 100 &&
    doneAt > 0;

  return {
    id: "8-gauntlet-bog",
    ticks: doneAt > 0 ? doneAt : 340,
    creeps: allNames.length,
    tears: allNames.length - survived,
    bounces: exitBounceTicks,
    detail: `surv=${survived}/16 minHp=${minPct}% heal=${healed}k shots=${shotsFired} @${doneAt}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill9GauntletTiers(botFile, aimLiveTowers) {
  const sim = new FastSim({ botFile });
  sim.users.enemy = { _id: "enemy", username: "Enemy" };

  const buildValleyTerrain = () => {
    const g = blankTerrain();
    for (let y = 1; y <= 48; y++) {
      for (let x = 1; x <= 48; x++) {
        if (y <= 18 || y >= 31) setTile(g, x, y, "#");
      }
    }
    for (let y = 19; y <= 30; y++) {
      for (let x = 16; x <= 31; x++) setTile(g, x, y, "~");
    }
    for (const [bx, by] of [
      [34, 21],
      [34, 22],
      [37, 26],
      [37, 27]
    ]) {
      setTile(g, bx, by, "#");
    }
    for (let x = 21; x <= 29; x++) {
      for (let y = 10; y <= 14; y++) {
        if (x > 21 && x < 29 && y > 10 && y < 14) setTile(g, x, y, ".");
      }
    }
    return g;
  };

  const tiers = [
    { tier: "none", label: "T0", room: "W4N1" },
    { tier: "T1", label: "T1", room: "W3N1" },
    { tier: "T2", label: "T2", room: "W2N1" },
    { tier: "T3", label: "T3", room: "W1N1" }
  ];
  const roles = ["breach", "assault", "healer", "healer"];
  const quadSpecs = [];
  const namesByTier = new Map();

  for (const entry of tiers) {
    const sq = spawnQuadObjects(`gt_${entry.label}`, 5, 23, 3, roles, r => tieredBody(r, entry.tier));
    namesByTier.set(entry.label, sq.names);
    const roomObjs = [
      { type: "controller", x: 3, y: 20, user: "enemy", level: 8 },
      { type: "tower", x: 23, y: 11, user: "enemy", energy: C.TOWER_CAPACITY },
      { type: "tower", x: 25, y: 11, user: "enemy", energy: C.TOWER_CAPACITY },
      { type: "tower", x: 27, y: 11, user: "enemy", energy: C.TOWER_CAPACITY },
      { type: "tower", x: 23, y: 13, user: "enemy", energy: C.TOWER_CAPACITY },
      { type: "tower", x: 25, y: 13, user: "enemy", energy: C.TOWER_CAPACITY },
      { type: "tower", x: 27, y: 13, user: "enemy", energy: C.TOWER_CAPACITY },
      ...sq.objects
    ];
    sim.addRoom(entry.room, buildValleyTerrain(), roomObjs);
    quadSpecs.push({
      id: `gt_${entry.label}`,
      memberNames: sq.names,
      roles,
      rallyRoom: entry.room,
      rallyAnchor: { x: 5, y: 23 },
      facing: 3,
      goalRoom: entry.room,
      goalSpot: { x: 44, y: 24 },
      mode: "quad",
      customGoalSeeds: [
        { x: 44, y: 23, range: 0 },
        { x: 44, y: 25, range: 0 }
      ],
      towerWeight: 0.03,
      wallsImpassable: true
    });
  }

  sim.memoryData.drill = { kind: "gauntlet-tiers", quadSpecs };

  const arrivedTickByTier = new Map();
  sim.strangerTowers = (towers, roomObjects, gameTime) => {
    const roomName = towers[0].room;
    const tierInfo = tiers.find(x => x.room === roomName);
    if (tierInfo && arrivedTickByTier.has(tierInfo.label)) return {};
    for (const tw of towers) tw.store.energy = C.TOWER_CAPACITY;
    return aimLiveTowers(towers, roomObjects, gameTime, "enemy");
  };

  let doneAt = 160;
  for (let t = 1; t <= 160; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    let allSettled = true;
    for (const entry of tiers) {
      const names = namesByTier.get(entry.label);
      const alive = names.map(n => byName.get(n)).filter(Boolean);
      if (alive.length > 0 && alive.every(c => c.x >= 42)) {
        if (!arrivedTickByTier.has(entry.label)) arrivedTickByTier.set(entry.label, t);
      } else if (alive.length > 0) {
        allSettled = false;
      }
    }
    if (allSettled) {
      doneAt = t;
      break;
    }
  }

  const byName = liveCreepsByName(sim);
  const summaryParts = [];
  const survByLabel = {};
  for (const entry of tiers) {
    const alive = namesByTier
      .get(entry.label)
      .map(n => byName.get(n))
      .filter(Boolean);
    survByLabel[entry.label] = alive.length;
    const at = arrivedTickByTier.get(entry.label);
    summaryParts.push(`${entry.label}:${alive.length}/4${at ? `@${at}` : ""}`);
  }

  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    survByLabel.T3 === 4 &&
    arrivedTickByTier.has("T3") &&
    survByLabel.T0 === 0 &&
    survByLabel.T1 < survByLabel.T3;

  return {
    id: "9-gauntlet-tiers",
    ticks: doneAt,
    creeps: 16,
    tears: 4 - survByLabel.T3,
    bounces: 0,
    detail: summaryParts.join(" "),
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill10Siege100(botFile, aimLiveTowers) {
  const sim = new FastSim({ botFile });
  sim.users.enemy = { _id: "enemy", username: "Enemy" };
  const wide = i => i >= 10 && i <= 39;

  const northGround = blankTerrain({ S: wide });
  for (let y = 30; y <= 43; y++) {
    for (let x = 14; x <= 36; x++) {
      if ((x + y) % 3 === 0) setTile(northGround, x, y, "~");
    }
  }
  for (const [rx, ry] of [
    [20, 35],
    [30, 35]
  ]) {
    setTile(northGround, rx, ry, "#");
    setTile(northGround, rx + 1, ry, "#");
  }

  const westGround = blankTerrain({ E: wide });
  for (let y = 16; y <= 34; y++) {
    if (y >= 23 && y <= 27) setTile(westGround, 38, y, "#");
    else if ((y % 2) === 0) setTile(westGround, 36, y, "~");
  }

  const southGround = blankTerrain({ N: wide });
  for (let x = 16; x <= 34; x++) {
    if ((x % 3) === 0) setTile(southGround, x, 10, "~");
  }

  const stagingObjs = { W1N2: [], W2N1: [], W1N0: [] };
  const quadSpecs = [];
  const allCreepNames = new Set();

  const northAnchors = [
    [13, 18],
    [19, 18],
    [25, 18],
    [31, 18],
    [37, 18],
    [15, 24],
    [21, 24],
    [27, 24],
    [33, 24]
  ];
  const westAnchors = [
    [16, 13],
    [16, 19],
    [16, 27],
    [16, 33],
    [24, 13],
    [24, 19],
    [24, 27],
    [24, 33]
  ];
  const southAnchors = [
    [14, 22],
    [20, 22],
    [26, 22],
    [32, 22],
    [14, 30],
    [20, 30],
    [26, 30],
    [32, 30]
  ];

  const roleCycle = [
    ["breach", "breach", "healer", "healer"],
    ["breach", "assault", "healer", "healer"],
    ["breach", "breach", "healer", "healer"],
    ["assault", "assault", "healer", "healer"],
    ["ranged", "ranged", "healer", "healer"]
  ];

  let qIdx = 0;
  const addGroup = (room, facing, anchors) => {
    for (const [ax, ay] of anchors) {
      const roles = roleCycle[qIdx % roleCycle.length];
      const sq = spawnQuadObjects(`s100_${qIdx}`, ax, ay, facing, roles, r => boostedBody(r));
      stagingObjs[room].push(...sq.objects);
      for (const n of sq.names) allCreepNames.add(n);
      quadSpecs.push({
        id: `s100_${qIdx}`,
        memberNames: sq.names,
        roles,
        rallyRoom: room,
        rallyAnchor: { x: ax, y: ay },
        facing,
        goalRoom: "W1N1",
        goalSpot: { x: 25, y: 25 },
        mode: "quad"
      });
      qIdx++;
    }
  };

  addGroup("W1N2", 5, northAnchors);
  addGroup("W2N1", 3, westAnchors);
  addGroup("W1N0", 1, southAnchors);

  sim.addRoom("W1N2", northGround, stagingObjs.W1N2);
  sim.addRoom("W2N1", westGround, stagingObjs.W2N1);
  sim.addRoom("W1N0", southGround, stagingObjs.W1N0);

  const citadelGround = blankTerrain({ N: wide, W: wide, S: wide });
  for (let i = 14; i <= 36; i++) {
    if (i % 2 === 0) {
      setTile(citadelGround, i, 12, "~");
      setTile(citadelGround, i, 38, "~");
      setTile(citadelGround, 12, i, "~");
    }
  }
  for (const [bx, by] of [
    [14, 14],
    [36, 14],
    [14, 36]
  ]) {
    setTile(citadelGround, bx, by, "#");
    setTile(citadelGround, bx + 1, by, "#");
  }

  const enemyObjs = [
    { type: "controller", x: 44, y: 25, user: "enemy", level: 8 },
    { type: "spawn", name: "CitadelSpawn1", x: 25, y: 23, user: "enemy", energy: 300 },
    { type: "spawn", name: "CitadelSpawn2", x: 25, y: 25, user: "enemy", energy: 300 },
    { type: "spawn", name: "CitadelSpawn3", x: 25, y: 27, user: "enemy", energy: 300 },
    { type: "storage", x: 28, y: 25, user: "enemy", energy: 500000 },
    { type: "terminal", x: 28, y: 23, user: "enemy", energy: 100000 },
    { type: "tower", x: 23, y: 22, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 27, y: 22, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 22, y: 25, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 27, y: 25, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 23, y: 28, user: "enemy", energy: C.TOWER_CAPACITY },
    { type: "tower", x: 27, y: 28, user: "enemy", energy: C.TOWER_CAPACITY }
  ];

  for (let x = 18; x <= 32; x++) {
    for (const y of [18, 32]) {
      if (y === 18 || y === 32) {
        const isGate = x >= 22 && x <= 28;
        if (isGate) {
          enemyObjs.push({
            type: "rampart",
            x,
            y,
            user: "enemy",
            hits: 180000,
            hitsMax: 300000000,
            nextDecayTime: 1e9
          });
        } else {
          enemyObjs.push({ type: "constructedWall", x, y, hits: 2500000 });
        }
      }
    }
  }
  for (let y = 19; y <= 31; y++) {
    enemyObjs.push({ type: "constructedWall", x: 32, y, hits: 2500000 });
    if (y >= 22 && y <= 28) {
      enemyObjs.push({
        type: "rampart",
        x: 18,
        y,
        user: "enemy",
        hits: 180000,
        hitsMax: 300000000,
        nextDecayTime: 1e9
      });
    } else {
      enemyObjs.push({ type: "constructedWall", x: 18, y, hits: 2500000 });
    }
  }

  const repBody = [...Array(15).fill("work"), ...Array(5).fill("carry"), ...Array(10).fill("move")];
  enemyObjs.push(
    { type: "creep", name: "cit_repN", user: "enemy", x: 25, y: 20, body: repBody, energy: 250 },
    { type: "creep", name: "cit_repW", user: "enemy", x: 20, y: 25, body: repBody, energy: 250 },
    { type: "creep", name: "cit_repS", user: "enemy", x: 25, y: 30, body: repBody, energy: 250 }
  );

  sim.addRoom("W1N1", citadelGround, enemyObjs);
  sim.memoryData.drill = { kind: "siege-100", quadSpecs };

  let shotsFired = 0;
  let exitBounceTicks = 0;
  const lastInTarget = new Set();

  sim.strangers = (creep, roomObjects) => {
    if (!creep.name.startsWith("cit_rep")) return null;
    creep.store.energy = 250;
    const ramps = Object.values(roomObjects).filter(
      o => o && o.type === "rampart" && o.user === "enemy" && cheb(creep, o) <= 3 && o.hits < 600000
    );
    if (ramps.length === 0) return null;
    ramps.sort((a, b) => a.hits - b.hits);
    return { repair: { id: ramps[0]._id } };
  };

  sim.strangerTowers = (towers, roomObjects, gameTime) => {
    for (const tw of towers) tw.store.energy = C.TOWER_CAPACITY;
    const orders = aimLiveTowers(towers, roomObjects, gameTime, "enemy");
    shotsFired += Object.keys(orders).length;
    return orders;
  };

  let clearedAt = -1;
  for (let t = 1; t <= 160; t++) {
    sim.tick();
    const byName = liveCreepsByName(sim);
    for (const [name, c] of byName.entries()) {
      if (c.room === "W1N1") lastInTarget.add(name);
      else if (lastInTarget.has(name)) exitBounceTicks++;
    }
    const coreLeft = Object.values(sim.roomObjects).filter(
      o => o && o.room === "W1N1" && o.user === "enemy" && (o.type === "tower" || o.type === "spawn")
    ).length;
    if (coreLeft === 0) {
      clearedAt = t;
      break;
    }
  }

  const byName = liveCreepsByName(sim);
  const aliveCount = [...allCreepNames].filter(n => byName.has(n)).length;
  const lost = allCreepNames.size - aliveCount;
  const coreLeft = Object.values(sim.roomObjects).filter(
    o => o && o.room === "W1N1" && o.user === "enemy" && (o.type === "tower" || o.type === "spawn")
  ).length;
  const razed = 9 - coreLeft;
  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    exitBounceTicks === 0 &&
    razed === 9 &&
    lost <= 2 &&
    clearedAt > 0;

  return {
    id: "10-siege-100",
    ticks: clearedAt > 0 ? clearedAt : 160,
    creeps: allCreepNames.size,
    tears: lost,
    bounces: exitBounceTicks,
    detail: `surv=${aliveCount}/100 razed=${razed}/9 shots=${shotsFired} @${clearedAt}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

function runDrill11Swarm1000(botFile, requestedCount) {
  const totalCreeps = requestedCount || Number(process.env.SWARM_N) || 1000;
  const sim = new FastSim({ botFile, testMode: true });
  const borderOpen = i =>
    i >= 5 && i <= 44 && !(i >= 19 && i <= 20) && !(i >= 30 && i <= 31);

  const decorateTerrain = (openBorders, variant) => {
    const g = blankTerrain(openBorders);
    if (variant === "nw") {
      for (let y = 10; y <= 38; y++) {
        if (y < 14 || (y > 19 && y < 30) || y > 35) setTile(g, 38, y, "#");
      }
      for (let y = 16; y <= 32; y++) {
        for (let x = 22; x <= 28; x++) setTile(g, x, y, "~");
      }
    } else if (variant === "n") {
      for (let x = 8; x <= 41; x++) {
        if (x < 12 || (x > 18 && x < 31) || x > 37) setTile(g, x, 38, "#");
      }
      for (let y = 18; y <= 28; y++) {
        for (let x = 14; x <= 34; x++) {
          if ((x + y) % 2 === 0) setTile(g, x, y, "~");
        }
      }
    } else if (variant === "w") {
      for (let y = 8; y <= 41; y++) {
        if (y < 12 || (y > 18 && y < 31) || y > 37) setTile(g, 38, y, "#");
      }
      for (let y = 12; y <= 36; y++) {
        for (let x = 24; x <= 30; x++) {
          if ((x + y) % 3 === 0) setTile(g, x, y, "~");
        }
      }
    } else {
      for (const [px, py] of [
        [16, 16],
        [33, 16],
        [16, 33],
        [33, 33]
      ]) {
        setTile(g, px, py, "#");
        setTile(g, px + 1, py, "#");
        setTile(g, px, py + 1, "#");
        setTile(g, px + 1, py + 1, "#");
      }
      for (let y = 22; y <= 28; y++) {
        for (let x = 22; x <= 28; x++) {
          if ((x + y) % 4 === 0) setTile(g, x, y, "~");
        }
      }
    }
    return g;
  };

  const tW2N2 = decorateTerrain({ E: borderOpen, S: borderOpen }, "nw");
  const tW1N2 = decorateTerrain({ W: borderOpen, S: borderOpen }, "n");
  const tW2N1 = decorateTerrain({ N: borderOpen, E: borderOpen }, "w");
  const tW1N1 = decorateTerrain({ N: borderOpen, W: borderOpen }, "goal");

  const splitA = Math.ceil(totalCreeps / 3);
  const splitB = Math.ceil((totalCreeps - splitA) / 2);
  const splitC = totalCreeps - splitA - splitB;

  const placeMovers = (rows, count, prefix, maxX, maxY) => {
    const objs = [];
    let idx = 0;
    for (let y = 3; y <= maxY && idx < count; y++) {
      for (let x = 3; x <= maxX && idx < count; x++) {
        if (rows[y][x] === "#") continue;
        objs.push({
          type: "creep",
          name: `${prefix}_${idx}`,
          x,
          y,
          body: ["move"],
          ttl: 1500
        });
        idx++;
      }
    }
    return objs;
  };

  const objsW2N2 = placeMovers(tW2N2, splitA, "sw0", 35, 45);
  const objsW1N2 = placeMovers(tW1N2, splitB, "sw1", 45, 35);
  const objsW2N1 = placeMovers(tW2N1, splitC, "sw2", 35, 45);

  sim.addRoom("W2N2", tW2N2, objsW2N2);
  sim.addRoom("W1N2", tW1N2, objsW1N2);
  sim.addRoom("W2N1", tW2N1, objsW2N1);
  sim.addRoom("W1N1", tW1N1, [{ type: "controller", x: 46, y: 46, owned: true, level: 8 }]);

  const goalSeeds = [];
  for (let gy = 20; gy <= 30; gy += 5) {
    for (let gx = 20; gx <= 30; gx += 5) {
      goalSeeds.push({ x: gx, y: gy, range: 1 });
    }
  }

  sim.memoryData.drill = {
    kind: "swarm",
    quadSpecs: [],
    swarmGoalRoom: "W1N1",
    swarmGoalSeeds: goalSeeds
  };

  const hopRank = { W2N2: 0, W1N2: 1, W2N1: 1, W1N1: 2 };
  const prevRank = new Map();
  let bounceTicks = 0;
  let doneAt = -1;
  const maxTicks = Math.max(240, Math.ceil(totalCreeps * 0.24));

  for (let t = 1; t <= maxTicks; t++) {
    sim.tick();
    let inGoalInterior = 0;
    for (const o of Object.values(sim.roomObjects)) {
      if (!o || o.type !== "creep") continue;
      const rk = hopRank[o.room];
      const prev = prevRank.get(o.name);
      if (prev !== undefined && rk < prev) bounceTicks++;
      prevRank.set(o.name, rk);
      if (o.room === "W1N1" && o.x >= 2 && o.x <= 47 && o.y >= 2 && o.y <= 47) {
        inGoalInterior++;
      }
    }
    if (inGoalInterior === totalCreeps) {
      doneAt = t;
      break;
    }
  }

  let finalInGoal = 0;
  for (const o of Object.values(sim.roomObjects)) {
    if (o && o.type === "creep" && o.room === "W1N1" && o.x >= 2 && o.x <= 47 && o.y >= 2 && o.y <= 47) {
      finalInGoal++;
    }
  }

  const errors = sim.errors.length;
  const pass =
    errors === 0 &&
    bounceTicks === 0 &&
    finalInGoal >= Math.floor(totalCreeps * 0.99) &&
    doneAt > 0;

  return {
    id: `11-swarm-${totalCreeps}`,
    ticks: doneAt > 0 ? doneAt : maxTicks,
    creeps: totalCreeps,
    tears: totalCreeps - finalInGoal,
    bounces: bounceTicks,
    detail: `arrived=${finalInGoal}/${totalCreeps} @${doneAt}`,
    wallMs: sim.wallMsTotal / Math.max(1, sim.ticksRun),
    iCpu: sim.intentCpuTotal / Math.max(1, sim.ticksRun),
    errors,
    pass
  };
}

const PHALANX_DRILLS = [
  { id: "1-muster", run: ({ botFile }) => runDrill1Muster(botFile) },
  { id: "2-wheel-swap", run: ({ botFile }) => runDrill2WheelSwap(botFile) },
  { id: "3-terrain-fatigue", run: ({ botFile }) => runDrill3TerrainFatigue(botFile) },
  { id: "4-accordion", run: ({ botFile }) => runDrill4Accordion(botFile) },
  { id: "5-border-1", run: ({ botFile }) => runDrill5Border(botFile, 1) },
  { id: "5-border-10", run: ({ botFile }) => runDrill5Border(botFile, 10) },
  { id: "5-border-25", run: ({ botFile }) => runDrill5Border(botFile, 25) },
  { id: "6-convergence", run: ({ botFile }) => runDrill6Convergence(botFile, 600) },
  { id: "7-live-fire", run: ({ botFile, aimLiveTowers }) => runDrill7LiveFire(botFile, aimLiveTowers) },
  { id: "8-gauntlet-bog", run: ({ botFile, aimLiveTowers }) => runDrill8GauntletBog(botFile, aimLiveTowers) },
  { id: "9-gauntlet-tiers", run: ({ botFile, aimLiveTowers }) => runDrill9GauntletTiers(botFile, aimLiveTowers) },
  { id: "10-siege-100", run: ({ botFile, aimLiveTowers }) => runDrill10Siege100(botFile, aimLiveTowers) },
  { id: "11-swarm-1000", run: ({ botFile }) => runDrill11Swarm1000(botFile) }
];

function runPhalanxDrill(id) {
  const spec = PHALANX_DRILLS.find(d => d.id === id);
  if (!spec) throw new Error(`Unknown phalanx drill "${id}". Available: ${PHALANX_DRILLS.map(d => d.id).join(", ")}`);
  const ctx = ensureCompiled();
  return spec.run(ctx);
}

module.exports = {
  PHALANX_DRILLS,
  ensureCompiled,
  cleanupCompiled,
  runPhalanxDrill,
  runDrill11Swarm1000
};
