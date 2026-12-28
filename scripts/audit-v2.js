/**
 * 3x3-v2 Learning-Zone Benchmark (14-source realistic terrain + priced intentCpu & minerals).
 *
 * Modes:
 *   npm run audit:v2                      Full organic 0->20k + RCL5->8 rung-warp + 200k projection
 *   npm run board:v2                      Fast parallel 3-draw RCL5-7 steady-state board (~40s on 4 cores)
 *   node scripts/audit-v2.js [bot] [opts]
 *
 * Options:
 *   --step <stage>        Resumable organic stage: opening|5|6|7|8|merge
 *   --board               Run decoupled 3-draw parallel RCL5-7 board from saved checkpoints
 *   --mode <steady|trans> Checkpoint mode for --board (default steady)
 *   --rung <5|6|7|8>      Run a single rung from its saved checkpoint
 *   --draws <n>           Draws per rung in --board mode (default 3)
 *   --ticks <n>           Steady ticks per draw in --board mode (default 3500)
 *   --rungs <list>        Comma-separated rungs for --board (default 5,6,7)
 *   --cpu-price <n>       Shadow price of 1 intentCpu in e-eq (default 3.0)
 *   --compare <json>      Compare --board output against a baseline board json
 *   --version <tag>       Override output version tag (default: git rev-parse --short HEAD)
 *   --update-fixtures     Write test/fixtures/3x3v2-rcl{5,6,7,8}.json checkpoints
 *   -h, --help            Show usage
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync, execFile } = require("child_process");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3v2, HOME, MAX_HARVEST_ET } = require("../test/sim/world3x3v2");
const {
  DEFAULT_CPU_PRICE,
  CPU_PRICE_GRID,
  bankEnergyOf,
  profitScore,
  nonEnergyStockOf,
  resourceCredit,
  netValuePerTick,
  cpuSensitivity
} = require("../test/sim/profit");
const { cpSustainable, projectRung, getUserGcl, verifyRcl8Cap } = require("./audit-rungs");

const LEVELS = [5, 6, 7, 8];
const T_OPEN = 20000;
const T_RCL5_GUARD = 20000;
const T_TRANS = 3000;
const T_STEADY = 5000;
const WARP_MARGIN = 100;
const WARP_GUARD_TICKS = 500;
const CUM_RCL5 = 585200;
const BAR_RCL5 = C.CONTROLLER_LEVELS[5];
const BAR_RCL6 = C.CONTROLLER_LEVELS[6];
const BAR_RCL7 = C.CONTROLLER_LEVELS[7];
const CUM_RCL6 = CUM_RCL5 + BAR_RCL5;
const CUM_RCL7 = CUM_RCL6 + BAR_RCL6;
const CUM_RCL8 = CUM_RCL7 + BAR_RCL7;
const RCL5_TO_8_CP = BAR_RCL5 + BAR_RCL6 + BAR_RCL7;

const FIXTURES_DIR = path.resolve(__dirname, "../test/fixtures");
const RECORDS_DIR = path.resolve(__dirname, "../records");

function getHomeController(sim) {
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o && o.room === HOME && o.type === "controller") return o;
  }
  return null;
}

function getVersion() {
  const git = cmd => execSync(`git ${cmd}`).toString().trim();
  return git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
}

function checkpointPath(level, version, updateFixtures = false, suffix = "") {
  if (updateFixtures) return path.join(FIXTURES_DIR, `3x3v2-rcl${level}${suffix}.json`);
  return path.join(RECORDS_DIR, `v2-${version}-rcl${level}${suffix}.json`);
}

function resolveBoardCheckpoint(level, version, mode = "steady") {
  const suffixes = mode === "trans" ? [""] : ["-ss", ""];
  for (const s of suffixes) {
    const runCkpt = path.join(RECORDS_DIR, `v2-${version}-rcl${level}${s}.json`);
    if (fs.existsSync(runCkpt)) return runCkpt;
    const fixtureCkpt = path.join(FIXTURES_DIR, `3x3v2-rcl${level}${s}.json`);
    if (fs.existsSync(fixtureCkpt)) return fixtureCkpt;
  }
  throw new Error(`Missing RCL${level} checkpoint; run npm run audit:v2 first.`);
}

const VALID_STEPS = ["opening", "5", "6", "7", "8", "merge"];

function resolveStepCheckpoint(
  level,
  version,
  { recordsDir = RECORDS_DIR, fixturesDir = FIXTURES_DIR, warn = console.warn } = {}
) {
  const runCkpt = path.join(recordsDir, `v2-${version}-rcl${level}.json`);
  if (fs.existsSync(runCkpt)) return runCkpt;
  const fixtureCkpt = path.join(fixturesDir, `3x3v2-rcl${level}.json`);
  if (fs.existsSync(fixtureCkpt)) {
    warn(
      `warning: ${path.relative(process.cwd(), runCkpt)} not found; falling back to committed fixture ${path.relative(process.cwd(), fixtureCkpt)}`
    );
    return fixtureCkpt;
  }
  const prevStep = level === 5 ? "opening" : String(level - 1);
  throw new Error(
    `Missing RCL${level} checkpoint (${path.relative(process.cwd(), runCkpt)}). Run --step ${prevStep} --version ${version} first.`
  );
}

function countRoomState(sim, roomName) {
  let creeps = 0;
  let extensions = 0;
  let links = 0;
  let spawns = 0;
  let towers = 0;
  let towerEnergy = 0;
  let storageEnergy = 0;
  let terminal = 0;
  let labs = 0;
  let extractor = 0;
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "creep") creeps += 1;
    if (o.room !== roomName) continue;
    if (o.type === "extension") extensions += 1;
    else if (o.type === "link") links += 1;
    else if (o.type === "spawn") spawns += 1;
    else if (o.type === "tower") {
      towers += 1;
      towerEnergy += (o.store && o.store.energy) || 0;
    } else if (o.type === "storage") storageEnergy += (o.store && o.store.energy) || 0;
    else if (o.type === "terminal") terminal += 1;
    else if (o.type === "lab") labs += 1;
    else if (o.type === "extractor") extractor += 1;
  }
  return { creeps, extensions, links, spawns, towers, towerEnergy, storageEnergy, terminal, labs, extractor };
}

function totalReservationTicks(sim, userId) {
  let total = 0;
  const now = sim.gameTime;
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o || o.type !== "controller" || !o.reservation) continue;
    if (userId && o.reservation.user && o.reservation.user !== userId) continue;
    if (typeof o.reservation.endTime === "number") {
      total += Math.max(0, o.reservation.endTime - now);
    } else if (typeof o.reservation.ticksToEnd === "number") {
      total += Math.max(0, o.reservation.ticksToEnd);
    }
  }
  return total;
}

function findCreepByName(sim, name) {
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o && o.type === "creep" && o.name === name) return o;
  }
  return null;
}

function runWindow(sim, rooms, ticks, { label = "", cpuPrice = DEFAULT_CPU_PRICE } = {}) {
  sim.resetAudit();
  const errStart = sim.errors.length;
  const userId = (getHomeController(sim) && getHomeController(sim).user) || "bot";
  const gclStart = getUserGcl(sim, userId);
  const intentStart = sim.intentCpuTotal || 0;
  const stockStart = nonEnergyStockOf(sim.roomObjects, HOME);
  const bankStart = bankEnergyOf(sim.roomObjects, HOME);
  const startState = countRoomState(sim, HOME);
  const resStart = totalReservationTicks(sim, userId);
  const seenSpawningNames = new Set();
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o && o.room === HOME && o.type === "spawn" && o.spawning && o.spawning.name) {
      seenSpawningNames.add(o.spawning.name);
    }
  }
  const startTick = sim.gameTime;
  const startLevel = getHomeController(sim).level;
  const t0 = Date.now();

  let spawnBusyTicks = 0;
  let spawnTotalTicks = 0;
  let reserveSpawnEnergy = 0;
  let reserveSpawnCount = 0;
  let botWallMsTotal = 0;
  let ticksRun = 0;

  for (let i = 0; i < ticks; i++) {
    const res = sim.tick();
    ticksRun += 1;
    botWallMsTotal += (res && res.wallMs) || 0;
    let sp = 0;
    let busy = 0;
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (o && o.room === HOME && o.type === "spawn") {
        sp += 1;
        if (o.spawning) {
          busy += 1;
          const name = o.spawning.name;
          if (name && !seenSpawningNames.has(name)) {
            seenSpawningNames.add(name);
            const mem = sim.memoryData && sim.memoryData.creeps ? sim.memoryData.creeps[name] : null;
            const isReserve = (mem && typeof mem.job === "string" && mem.job.startsWith("reserve:")) || name.startsWith("reserve_");
            if (isReserve) {
              const creep = findCreepByName(sim, name);
              if (creep && Array.isArray(creep.body)) {
                let cost = 0;
                for (let b = 0; b < creep.body.length; b++) {
                  cost += C.BODYPART_COST[creep.body[b].type] || 0;
                }
                reserveSpawnEnergy += cost;
                reserveSpawnCount += 1;
              }
            }
          }
        }
      }
    }
    spawnTotalTicks += sp;
    spawnBusyTicks += busy;
    if (label && ticksRun % 1000 === 0 && ticksRun < ticks) {
      const dt = (Date.now() - t0) / 1000;
      console.log(`    [${label}] ${ticksRun}/${ticks}t (${dt.toFixed(0)}s, ${(ticksRun / Math.max(dt, 0.001)).toFixed(1)} t/s)`);
    }
  }

  const energy = {};
  const roomRot = [];
  for (const r of rooms) {
    const a = sim.getEnergyAudit(r);
    if ((a.pileDecay || 0) > 0) roomRot.push({ room: r, rotRate: Number((a.pileDecay / Math.max(1, ticksRun)).toFixed(2)) });
    for (const [k, v] of Object.entries(a)) {
      if (typeof v === "number") energy[k] = (energy[k] || 0) + v;
    }
  }
  roomRot.sort((a, b) => b.rotRate - a.rotRate);

  const homeAudit = sim.getEnergyAudit(HOME);
  const gclDelta = getUserGcl(sim, userId) - gclStart;
  const intentCpuDelta = (sim.intentCpuTotal || 0) - intentStart;
  const stockEnd = nonEnergyStockOf(sim.roomObjects, HOME);
  const bankEnd = bankEnergyOf(sim.roomObjects, HOME);
  const mineralCredit = resourceCredit(stockStart, stockEnd);
  const endState = countRoomState(sim, HOME);
  const resEnd = totalReservationTicks(sim, userId);
  const ctrl = getHomeController(sim);
  const denom = Math.max(1, ticksRun);

  const cpAuditRate = (homeAudit.upgraded || 0) / denom;
  const cpGclRate = gclDelta / denom;
  const intentCpuRate = intentCpuDelta / denom;
  const wallMsRate = botWallMsTotal / denom;
  const mineralCreditRate = mineralCredit / denom;
  const harvestRate = (energy.harvested || 0) / denom;
  const rotRate = (energy.pileDecay || 0) / denom;

  return {
    startTick,
    endTick: sim.gameTime - 1,
    ticks: ticksRun,
    levelStart: startLevel,
    levelEnd: ctrl.level,
    progressEnd: ctrl.progress,
    cpAuditRate,
    cpGclRate,
    harvestRate,
    harvestPctCeil: Number(((100 * harvestRate) / MAX_HARVEST_ET).toFixed(1)),
    rotRate,
    rotSharePct: harvestRate > 0 ? Number(((100 * rotRate) / harvestRate).toFixed(1)) : 0,
    spawnRate: (energy.spawnedTotal || 0) / denom,
    builtTotal: energy.built || 0,
    builtRate: (energy.built || 0) / denom,
    repairedRate: (energy.repaired || 0) / denom,
    linkTaxRate: (energy.linkTax || 0) / denom,
    deathLossRate: ((energy.tombstoneDecay || 0) + (energy.otherDeathLoss || 0)) / denom,
    bufDeltaRate: (energy.bufDelta || 0) / denom,
    intentCpuRate,
    wallMsRate,
    mineralCreditRate,
    bankStart,
    bankEnd,
    spawnBusy: spawnTotalTicks > 0 ? spawnBusyTicks / spawnTotalTicks : 0,
    errors: sim.errors.length - errStart,
    topRotRooms: roomRot.slice(0, 3),
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    cpuPrice,
    ...endState,
    storageStart: startState.storageEnergy,
    storageEnd: endState.storageEnergy,
    resStart,
    resEnd,
    resDelta: resEnd - resStart,
    reserveSpawnRate: reserveSpawnEnergy / denom,
    reserveSpawnCount,
    towersStart: startState.towers,
    towersEnd: endState.towers,
    towerEnergyStart: startState.towerEnergy,
    towerEnergyEnd: endState.towerEnergy,
    towerBufDeltaRate: (endState.towerEnergy - startState.towerEnergy) / denom
  };
}

/**
 * Project combined 0->200k trajectory & net value (with CPU shadow price) from organic opening + rung results.
 */
function summarizeV2({ opening, rungs, cpuPrice = DEFAULT_CPU_PRICE }) {
  const byLevel = new Map(rungs.map(r => [r.level, r]));
  const r5 = byLevel.get(5) || {};
  const r6 = byLevel.get(6) || {};
  const r7 = byLevel.get(7) || {};
  const r8 = byLevel.get(8) || {};

  const cp20 = opening.cp20k;
  const s5 = r5.cpSust || 0;
  const s6 = r6.cpSust || 0;
  const s7 = r7.cpSust || 0;
  const s8 = r8.cpSust || 0;

  const tR5Start = opening.tReachRcl5 || T_OPEN;
  // Build piecewise timeline from 0 -> 20k -> RCL6 -> RCL7 -> RCL8 -> 200k
  const tRcl6 =
    r5.tProj != null && Number.isFinite(r5.tProj)
      ? tR5Start + r5.tProj
      : s5 > 0
        ? T_OPEN + Math.max(0, CUM_RCL6 - cp20) / s5
        : Infinity;
  const tRcl7 =
    Number.isFinite(tRcl6) && r6.tProj != null && Number.isFinite(r6.tProj)
      ? tRcl6 + r6.tProj
      : Number.isFinite(tRcl6) && s6 > 0
        ? tRcl6 + BAR_RCL6 / s6
        : Infinity;
  const tRcl8 =
    Number.isFinite(tRcl7) && r7.tProj != null && Number.isFinite(r7.tProj)
      ? tRcl7 + r7.tProj
      : Number.isFinite(tRcl7) && s7 > 0
        ? tRcl7 + BAR_RCL7 / s7
        : Infinity;

  const atTick = T => {
    if (T <= 0) return 0;
    if (T <= T_OPEN) return (T / T_OPEN) * cp20;
    if (!Number.isFinite(tRcl6)) return cp20;
    if (T <= tRcl6) return cp20 + ((T - T_OPEN) / Math.max(1e-9, tRcl6 - T_OPEN)) * (CUM_RCL6 - cp20);
    if (!Number.isFinite(tRcl7)) return CUM_RCL6;
    if (T <= tRcl7) return CUM_RCL6 + ((T - tRcl6) / Math.max(1e-9, tRcl7 - tRcl6)) * BAR_RCL6;
    if (!Number.isFinite(tRcl8)) return CUM_RCL7;
    if (T <= tRcl8) return CUM_RCL7 + ((T - tRcl7) / Math.max(1e-9, tRcl8 - tRcl7)) * BAR_RCL7;
    return CUM_RCL8 + (T - tRcl8) * Math.max(0, s8);
  };

  // Weighted RCL5-7 steady-state rates (weighted by CP bars: 7.7% / 23.1% / 69.2%)
  const w5 = BAR_RCL5 / RCL5_TO_8_CP;
  const w6 = BAR_RCL6 / RCL5_TO_8_CP;
  const w7 = BAR_RCL7 / RCL5_TO_8_CP;
  const weightedCpSust = w5 * s5 + w6 * s6 + w7 * s7;
  const weightedBuilt = w5 * (r5.builtSs || 0) + w6 * (r6.builtSs || 0) + w7 * (r7.builtSs || 0);
  const weightedIntentCpu = w5 * (r5.intentCpuSs || 0) + w6 * (r6.intentCpuSs || 0) + w7 * (r7.intentCpuSs || 0);
  const weightedMinCredit = w5 * (r5.mineralCreditSs || 0) + w6 * (r6.mineralCreditSs || 0) + w7 * (r7.mineralCreditSs || 0);
  const weightedNetVal = netValuePerTick({
    cpSust: weightedCpSust,
    builtPerTick: weightedBuilt,
    mineralCreditPerTick: weightedMinCredit,
    intentCpuPerTick: weightedIntentCpu,
    cpuPrice
  });

  // Total CPU cost integrated across [0, 200k] using each segment's intentCpu rate
  const segs = [
    [0, T_OPEN, opening.intentCpu20k || 0],
    [T_OPEN, Math.min(200000, tRcl6), r5.intentCpuSs || 0],
    [Math.min(200000, tRcl6), Math.min(200000, tRcl7), r6.intentCpuSs || 0],
    [Math.min(200000, tRcl7), Math.min(200000, tRcl8), r7.intentCpuSs || 0],
    [Math.min(200000, tRcl8), 200000, r8.intentCpuSs || 0]
  ];
  let intentCpu200k = 0;
  for (const [a, b, rate] of segs) {
    if (b > a) intentCpu200k += (b - a) * rate;
  }

  const horizons = Object.fromEntries([20, 40, 80, 120, 160, 200].map(k => [k, Math.round(atTick(k * 1000))]));
  const total200k = horizons[200];
  const netTotal200k = Math.round(total200k - cpuPrice * intentCpu200k);
  const avgRot = rungs.length ? rungs.reduce((s, r) => s + (r.rotSs || 0), 0) / rungs.length : 0;

  return {
    cpuPrice,
    tRcl6: Number.isFinite(tRcl6) ? Math.round(tRcl6) : null,
    tRcl7: Number.isFinite(tRcl7) ? Math.round(tRcl7) : null,
    tRcl8: Number.isFinite(tRcl8) ? Math.round(tRcl8) : null,
    eff0to8: Number.isFinite(tRcl8) && tRcl8 > 0 ? Number((CUM_RCL8 / tRcl8).toFixed(2)) : 0,
    total200k,
    netTotal200k,
    avgIntentCpu200k: Number((intentCpu200k / 200000).toFixed(2)),
    horizons,
    weightedR57: {
      cpSust: Number(weightedCpSust.toFixed(2)),
      builtSs: Number(weightedBuilt.toFixed(2)),
      intentCpu: Number(weightedIntentCpu.toFixed(2)),
      netVal: Number(weightedNetVal.toFixed(2)),
      byCpuPrice: cpuSensitivity({
        cpSust: weightedCpSust,
        builtPerTick: weightedBuilt,
        mineralCreditPerTick: weightedMinCredit,
        intentCpuPerTick: weightedIntentCpu
      })
    },
    rotPerTick: Number(avgRot.toFixed(2))
  };
}

function runOpeningStage(sim, rooms, { cpuPrice }) {
  // 1. Organic 0 -> 20,000 ticks
  console.log(`\n=== Opening 0 -> ${T_OPEN}t ===`);
  const openWin = runWindow(sim, rooms, T_OPEN, { label: "0->20k", cpuPrice });
  const cp20k = sim.roomSummary(HOME).totalCp;
  const rcl20k = getHomeController(sim).level;
  const profit20k = Math.round(
    profitScore({ cp: cp20k, built: openWin.builtTotal, bankStart: openWin.bankStart, bankEnd: openWin.bankEnd, rcl: rcl20k })
  );
  console.log(
    `  20k (${openWin.elapsedSec}s): RCL${rcl20k} CP=${cp20k.toLocaleString()} built=${Math.round(openWin.builtTotal).toLocaleString()} profit=${profit20k.toLocaleString()} (${(profit20k / T_OPEN).toFixed(1)}/t) rot=${openWin.rotRate.toFixed(1)}/t iCPU=${openWin.intentCpuRate.toFixed(2)}/t wall=${openWin.wallMsRate.toFixed(2)}ms err=${openWin.errors}`
  );

  // If RCL < 5 at t=20k, keep running organically until RCL 5
  let extraToRcl5 = 0;
  while (getHomeController(sim).level < 5 && extraToRcl5 < T_RCL5_GUARD) {
    sim.tick();
    extraToRcl5 += 1;
    if (extraToRcl5 % 2000 === 0) {
      const c = getHomeController(sim);
      console.log(`    [to-RCL5] +${extraToRcl5}t RCL${c.level} prog=${c.progress}`);
    }
  }
  const tReachRcl5 = T_OPEN + extraToRcl5;
  if (extraToRcl5 > 0) {
    console.log(`  reached RCL${getHomeController(sim).level} organically at t=${tReachRcl5} (+${extraToRcl5}t past 20k)`);
  }

  return {
    ticks: T_OPEN,
    rcl20k,
    cp20k,
    built20k: Math.round(openWin.builtTotal),
    profit20k,
    rot20k: Number(openWin.rotRate.toFixed(2)),
    intentCpu20k: Number(openWin.intentCpuRate.toFixed(2)),
    wallMs20k: Number(openWin.wallMsRate.toFixed(2)),
    tReachRcl5,
    errors: openWin.errors
  };
}

function runRungStage(sim, rooms, level, { version, cpuPrice, updateFixtures = false, saveEntry = true, srcPath = null, saveNext = false }) {
  const ckpt = saveEntry ? checkpointPath(level, version, updateFixtures) : srcPath || checkpointPath(level, version, updateFixtures);
  if (saveEntry) {
    fs.mkdirSync(path.dirname(ckpt), { recursive: true });
    sim.saveSnapshot(ckpt);
    console.log(`\n=== RCL${level} (t=${sim.gameTime}, prog=${getHomeController(sim).progress}) -> ${path.relative(process.cwd(), ckpt)} ===`);
  } else {
    console.log(`\n=== RCL${level} (t=${sim.gameTime}, prog=${getHomeController(sim).progress}) <- ${path.relative(process.cwd(), ckpt)} ===`);
  }

  const trans = runWindow(sim, rooms, T_TRANS, { label: `RCL${level} trans`, cpuPrice });
  const ssCkpt = checkpointPath(level, version, updateFixtures, "-ss");
  fs.mkdirSync(path.dirname(ssCkpt), { recursive: true });
  sim.saveSnapshot(ssCkpt);
  const ss = runWindow(sim, rooms, T_STEADY, { label: `RCL${level} steady`, cpuPrice });
  const cpSs = level >= 8 ? ss.cpGclRate : ss.cpAuditRate;
  const ctrlAfter = getHomeController(sim);
  const remCp = level >= 8 || ctrlAfter.level > level ? 0 : Math.max(0, (C.CONTROLLER_LEVELS[level] || 0) - ctrlAfter.progress);
  const proj = projectRung({ level, tTrans: T_TRANS, tSteady: T_STEADY, remCp, cpSs, bufDeltaSs: ss.bufDeltaRate });
  const netVal = netValuePerTick({
    cpSust: proj.cpSust,
    builtPerTick: ss.builtRate,
    mineralCreditPerTick: ss.mineralCreditRate,
    intentCpuPerTick: ss.intentCpuRate,
    cpuPrice
  });
  const byCpu = cpuSensitivity({
    cpSust: proj.cpSust,
    builtPerTick: ss.builtRate,
    mineralCreditPerTick: ss.mineralCreditRate,
    intentCpuPerTick: ss.intentCpuRate
  });

  console.log(
    `  steady ${ss.ticks}t (${ss.elapsedSec}s): harv=${ss.harvestRate.toFixed(1)}/t (${ss.harvestPctCeil}%) cp_sust=${proj.cpSust.toFixed(2)}/t iCPU=${ss.intentCpuRate.toFixed(2)}/t netVal(@${cpuPrice})=${netVal.toFixed(2)}/t [@0:${byCpu[0]} @3:${byCpu[3]} @6:${byCpu[6]}] rot=${ss.rotRate.toFixed(2)}/t (${ss.rotSharePct}%) busy=${(100 * ss.spawnBusy).toFixed(0)}% ext=${ss.extensions} links=${ss.links} sp=${ss.spawns} wall=${ss.wallMsRate.toFixed(2)}ms err=${ss.errors}`
  );
  if (ss.topRotRooms.length) {
    console.log(`  topRot: ${ss.topRotRooms.map(x => `${x.room}=${x.rotRate}/t`).join(", ")}`);
  }

  const entry = {
    level,
    checkpoint: path.relative(process.cwd(), ckpt),
    harvestSs: Number(ss.harvestRate.toFixed(2)),
    harvestPctCeil: ss.harvestPctCeil,
    cpSs: Number(cpSs.toFixed(2)),
    bufDeltaSs: Number(ss.bufDeltaRate.toFixed(2)),
    cpSust: Number(proj.cpSust.toFixed(2)),
    mineralCreditSs: Number(ss.mineralCreditRate.toFixed(2)),
    intentCpuSs: Number(ss.intentCpuRate.toFixed(2)),
    wallMsSs: Number(ss.wallMsRate.toFixed(2)),
    netValSs: Number(netVal.toFixed(2)),
    byCpuPrice: byCpu,
    rotSs: Number(ss.rotRate.toFixed(2)),
    rotSharePct: ss.rotSharePct,
    spawnSs: Number(ss.spawnRate.toFixed(2)),
    builtSs: Number(ss.builtRate.toFixed(2)),
    repairedSs: Number(ss.repairedRate.toFixed(2)),
    spawnBusy: Number(ss.spawnBusy.toFixed(3)),
    extensions: ss.extensions,
    links: ss.links,
    spawns: ss.spawns,
    creeps: ss.creeps,
    storageStart: ss.storageStart,
    storageEnd: ss.storageEnd,
    topRotRooms: ss.topRotRooms,
    errors: ss.errors,
    tProj: Number.isFinite(proj.tProj) ? Math.round(proj.tProj) : null,
    transBuilt: Math.round(trans.builtTotal),
    transCpRate: Number((level >= 8 ? trans.cpGclRate : trans.cpAuditRate).toFixed(2))
  };

  // Organic warp to next rung
  if (level < 8) {
    const c = getHomeController(sim);
    let w = 0;
    const neededWarp = c.level === level;
    if (neededWarp) {
      c.progress = C.CONTROLLER_LEVELS[level] - WARP_MARGIN;
      const minDg = sim.gameTime + (C.CONTROLLER_DOWNGRADE[level] || 200000);
      if (!c.downgradeTime || c.downgradeTime < minDg) c.downgradeTime = minDg;
      while (getHomeController(sim).level < level + 1 && w < WARP_GUARD_TICKS) {
        sim.tick();
        w += 1;
      }
      console.log(`  warp -> RCL${getHomeController(sim).level} in ${w}t`);
    }
    const afterWarp = getHomeController(sim);
    if (afterWarp.level < level + 1) {
      console.warn(
        `  warning: warp guard hit (${WARP_GUARD_TICKS}t) without reaching RCL${level + 1} (now RCL${afterWarp.level} progress=${afterWarp.progress})`
      );
    } else if (saveNext) {
      const nextPath = checkpointPath(level + 1, version, updateFixtures);
      fs.mkdirSync(path.dirname(nextPath), { recursive: true });
      sim.saveSnapshot(nextPath);
      console.log(`  saved ${path.relative(process.cwd(), nextPath)}`);
    }
  }

  return entry;
}

function writeV2Report({ version, date, opening, rungs, cpuPrice = DEFAULT_CPU_PRICE, recordsDir = RECORDS_DIR }) {
  const summary = summarizeV2({ opening, rungs, cpuPrice });
  const reportDate = date || new Date().toISOString().slice(0, 10);
  const payload = {
    type: "v2",
    bench: "3x3-v2",
    version,
    date: reportDate,
    home: HOME,
    maxHarvestEt: MAX_HARVEST_ET,
    opening,
    ...summary,
    rungs
  };

  fs.mkdirSync(recordsDir, { recursive: true });
  const jsonFile = path.join(recordsDir, `v2-${version}.json`);
  const mdFile = path.join(recordsDir, `v2-${version}.md`);
  fs.writeFileSync(jsonFile, JSON.stringify(payload, null, 2) + "\n");

  const md = [
    `# 3x3-v2 Learning-Zone Audit (${version})`,
    "",
    `- Opening @ 20k: RCL${opening.rcl20k}, CP=${opening.cp20k.toLocaleString()}, Profit=${opening.profit20k.toLocaleString()} (${(opening.profit20k / T_OPEN).toFixed(1)}/t), iCPU=${opening.intentCpu20k}/t, RCL5 reached at t=${opening.tReachRcl5.toLocaleString()}`,
    `- Projected @ 200k: **${(summary.total200k / 1e6).toFixed(2)}M** raw | **${(summary.netTotal200k / 1e6).toFixed(2)}M** CPU-net (@${cpuPrice} e/iCPU, avg ${summary.avgIntentCpu200k} iCPU/t)`,
    `- Projected 0->RCL8: **${summary.tRcl8 != null ? (summary.tRcl8 / 1000).toFixed(1) + "k" : "inf"}** ticks (Eff **${summary.eff0to8}** CP/t)`,
    `- Weighted RCL5-7: CP_sust **${summary.weightedR57.cpSust}/t**, iCPU **${summary.weightedR57.intentCpu}/t**, NetVal **${summary.weightedR57.netVal}/t** (\`@0: ${summary.weightedR57.byCpuPrice[0]} | @3: ${summary.weightedR57.byCpuPrice[3]} | @6: ${summary.weightedR57.byCpuPrice[6]}\`)`,
    "",
    "| RCL | Harvest (%ceil) | CP_sust | iCPU/t | NetVal @0/@3/@6 | Rot/t (%) | Busy | Ext | Links | Sp | Wall ms | Top Rot Rooms |",
    "|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---|",
    ...rungs.map(
      r =>
        `| RCL${r.level} | ${r.harvestSs.toFixed(1)} (${r.harvestPctCeil}%) | **${r.cpSust.toFixed(2)}** | ${r.intentCpuSs.toFixed(2)} | ${r.byCpuPrice[0]} / **${r.byCpuPrice[3]}** / ${r.byCpuPrice[6]} | ${r.rotSs.toFixed(2)} (${r.rotSharePct}%) | ${(100 * r.spawnBusy).toFixed(0)}% | ${r.extensions} | ${r.links} | ${r.spawns} | ${r.wallMsSs.toFixed(2)} | ${r.topRotRooms.map(x => `${x.room}:${x.rotRate}`).join(", ")} |`
    ),
    ""
  ].join("\n");
  fs.writeFileSync(mdFile, md);

  console.log(`\n=== 3x3-v2 Summary (${version}) ===`);
  console.log(`Projected @ 200k: ${(summary.total200k / 1e6).toFixed(2)}M raw | ${(summary.netTotal200k / 1e6).toFixed(2)}M net (@${cpuPrice})`);
  console.log(`Projected 0->RCL8: ${summary.tRcl8 != null ? (summary.tRcl8 / 1000).toFixed(1) + "k" : "inf"}t (Eff ${summary.eff0to8} CP/t)`);
  console.log(`Weighted RCL5-7: CP=${summary.weightedR57.cpSust}/t | iCPU=${summary.weightedR57.intentCpu}/t | NetVal=${summary.weightedR57.netVal}/t (@0:${summary.weightedR57.byCpuPrice[0]} @3:${summary.weightedR57.byCpuPrice[3]} @6:${summary.weightedR57.byCpuPrice[6]})`);
  console.log(`wrote ${path.relative(process.cwd(), mdFile)}`);
  console.log(`wrote ${path.relative(process.cwd(), jsonFile)}`);

  return { payload, summary, jsonFile, mdFile };
}

function runOrganicV2({ botPath, version, cpuPrice, updateFixtures }) {
  const capCheck = verifyRcl8Cap();
  console.log(`3x3-v2 organic audit (${version}, P_cpu=${cpuPrice}, RCL8 cap=${capCheck.capEnforced})`);

  const sim = new FastSim({ botFile: botPath, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  const rooms = add3x3v2(sim);

  const opening = runOpeningStage(sim, rooms, { cpuPrice });
  const rungs = [];
  for (const level of LEVELS) {
    rungs.push(runRungStage(sim, rooms, level, { version, cpuPrice, updateFixtures, saveEntry: true, saveNext: false }));
  }

  writeV2Report({ version, opening, rungs, cpuPrice });
}

function runOpeningStep({ botPath, version, cpuPrice, updateFixtures }) {
  const capCheck = verifyRcl8Cap();
  console.log(`3x3-v2 step opening (${version}, P_cpu=${cpuPrice}, RCL8 cap=${capCheck.capEnforced})`);

  const sim = new FastSim({ botFile: botPath, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  const rooms = add3x3v2(sim);

  const opening = runOpeningStage(sim, rooms, { cpuPrice });
  const date = new Date().toISOString().slice(0, 10);

  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const openFile = path.join(RECORDS_DIR, `v2-${version}-open.json`);
  fs.writeFileSync(openFile, JSON.stringify({ opening, version, cpuPrice, date }, null, 2) + "\n");

  const rcl5Path = checkpointPath(5, version, updateFixtures);
  fs.mkdirSync(path.dirname(rcl5Path), { recursive: true });
  sim.saveSnapshot(rcl5Path);

  console.log(`wrote ${path.relative(process.cwd(), openFile)}`);
  console.log(`wrote ${path.relative(process.cwd(), rcl5Path)}`);
}

function runRungStep({ botPath, level, version, cpuPrice, updateFixtures }) {
  const srcPath = resolveStepCheckpoint(level, version);
  const sim = FastSim.loadSnapshot(srcPath, { botFile: botPath, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  const rooms = Object.keys(sim.rooms);
  const ctrl = getHomeController(sim);
  if (!ctrl) throw new Error(`No controller found in ${HOME}`);
  console.log(`3x3-v2 step RCL${level} (${version}, from ${path.relative(process.cwd(), srcPath)}, P_cpu=${cpuPrice})`);

  const entry = runRungStage(sim, rooms, level, {
    version,
    cpuPrice,
    updateFixtures,
    saveEntry: false,
    srcPath,
    saveNext: true
  });

  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const out = path.join(RECORDS_DIR, `v2-${version}-rung${level}.json`);
  fs.writeFileSync(out, JSON.stringify(entry, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), out)}`);
}

function mergeV2Step({ version, cpuPrice = null, recordsDir = RECORDS_DIR }) {
  const openFile = path.join(recordsDir, `v2-${version}-open.json`);
  if (!fs.existsSync(openFile)) {
    throw new Error(`Missing opening metadata (${path.relative(process.cwd(), openFile)}). Run --step opening --version ${version} first.`);
  }
  const openData = JSON.parse(fs.readFileSync(openFile, "utf8"));
  if (!openData || !openData.opening) {
    throw new Error(`Invalid opening metadata in ${path.relative(process.cwd(), openFile)}: missing opening field.`);
  }
  const rungs = LEVELS.map(l => {
    const rungFile = path.join(recordsDir, `v2-${version}-rung${l}.json`);
    if (!fs.existsSync(rungFile)) {
      throw new Error(`Missing rung metadata (${path.relative(process.cwd(), rungFile)}). Run --step ${l} --version ${version} first.`);
    }
    return JSON.parse(fs.readFileSync(rungFile, "utf8"));
  });
  const effectiveCpuPrice = cpuPrice != null ? cpuPrice : openData.cpuPrice != null ? openData.cpuPrice : DEFAULT_CPU_PRICE;
  return writeV2Report({
    version,
    date: openData.date,
    opening: openData.opening,
    rungs,
    cpuPrice: effectiveCpuPrice,
    recordsDir
  });
}

function runSingleRungV2({ botPath, level, version, cpuPrice, updateFixtures }) {
  const srcPath = resolveBoardCheckpoint(level, version, "trans");
  const sim = FastSim.loadSnapshot(srcPath, { botFile: botPath, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  const rooms = Object.keys(sim.rooms);
  console.log(`3x3-v2 single rung RCL${level} (${version}, from ${path.relative(process.cwd(), srcPath)}, P_cpu=${cpuPrice})`);
  const trans = runWindow(sim, rooms, T_TRANS, { label: `RCL${level} trans`, cpuPrice });
  const ssCkpt = checkpointPath(level, version, updateFixtures, "-ss");
  fs.mkdirSync(path.dirname(ssCkpt), { recursive: true });
  sim.saveSnapshot(ssCkpt);
  console.log(`  saved steady checkpoint ${path.relative(process.cwd(), ssCkpt)}`);
  const ss = runWindow(sim, rooms, T_STEADY, { label: `RCL${level} steady`, cpuPrice });
  const cpSs = level >= 8 ? ss.cpGclRate : ss.cpAuditRate;
  const ctrlAfter = getHomeController(sim);
  const remCp = level >= 8 || ctrlAfter.level > level ? 0 : Math.max(0, (C.CONTROLLER_LEVELS[level] || 0) - ctrlAfter.progress);
  const proj = projectRung({ level, tTrans: T_TRANS, tSteady: T_STEADY, remCp, cpSs, bufDeltaSs: ss.bufDeltaRate });
  const netVal = netValuePerTick({
    cpSust: proj.cpSust,
    builtPerTick: ss.builtRate,
    mineralCreditPerTick: ss.mineralCreditRate,
    intentCpuPerTick: ss.intentCpuRate,
    cpuPrice
  });
  const byCpu = cpuSensitivity({
    cpSust: proj.cpSust,
    builtPerTick: ss.builtRate,
    mineralCreditPerTick: ss.mineralCreditRate,
    intentCpuPerTick: ss.intentCpuRate
  });
  const entry = {
    level,
    checkpoint: path.relative(process.cwd(), srcPath),
    steadyCheckpoint: path.relative(process.cwd(), ssCkpt),
    harvestSs: Number(ss.harvestRate.toFixed(2)),
    harvestPctCeil: ss.harvestPctCeil,
    cpSs: Number(cpSs.toFixed(2)),
    bufDeltaSs: Number(ss.bufDeltaRate.toFixed(2)),
    cpSust: Number(proj.cpSust.toFixed(2)),
    mineralCreditSs: Number(ss.mineralCreditRate.toFixed(2)),
    intentCpuSs: Number(ss.intentCpuRate.toFixed(2)),
    wallMsSs: Number(ss.wallMsRate.toFixed(2)),
    netValSs: Number(netVal.toFixed(2)),
    byCpuPrice: byCpu,
    rotSs: Number(ss.rotRate.toFixed(2)),
    rotSharePct: ss.rotSharePct,
    spawnSs: Number(ss.spawnRate.toFixed(2)),
    builtSs: Number(ss.builtRate.toFixed(2)),
    repairedSs: Number(ss.repairedRate.toFixed(2)),
    spawnBusy: Number(ss.spawnBusy.toFixed(3)),
    extensions: ss.extensions,
    links: ss.links,
    spawns: ss.spawns,
    creeps: ss.creeps,
    storageStart: ss.storageStart,
    storageEnd: ss.storageEnd,
    topRotRooms: ss.topRotRooms,
    errors: ss.errors,
    tProj: Number.isFinite(proj.tProj) ? Math.round(proj.tProj) : null,
    transBuilt: Math.round(trans.builtTotal),
    transCpRate: Number((level >= 8 ? trans.cpGclRate : trans.cpAuditRate).toFixed(2))
  };
  console.log(
    `  steady ${ss.ticks}t (${ss.elapsedSec}s): harv=${entry.harvestSs}/t (${entry.harvestPctCeil}%) cp_sust=${entry.cpSust}/t iCPU=${entry.intentCpuSs}/t netVal(@${cpuPrice})=${entry.netValSs}/t [@0:${byCpu[0]} @3:${byCpu[3]} @6:${byCpu[6]}] rot=${entry.rotSs}/t (${entry.rotSharePct}%) busy=${(100 * entry.spawnBusy).toFixed(0)}% ext=${entry.extensions} links=${entry.links} sp=${entry.spawns} wall=${entry.wallMsSs}ms err=${entry.errors}`
  );
  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const out = path.join(RECORDS_DIR, `v2-rung-${level}-${version}.json`);
  fs.writeFileSync(out, JSON.stringify(entry, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), out)}`);
}

/** Apply deterministic phase jitter to a loaded snapshot (spawn energy + creep ageTime offset). */
function applyDrawJitter(sim, drawIndex) {
  if (drawIndex <= 0) return;
  const shift = drawIndex * 17;
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "spawn" && o.room === HOME && o.store && o.store.energy > 0) {
      o.store.energy = Math.max(0, o.store.energy - drawIndex * 15);
    } else if (o.type === "creep" && typeof o.ageTime === "number") {
      o.ageTime = Math.max(sim.gameTime + 20, o.ageTime - (shift % 45));
    }
  }
}

function runBoardWorker({ botPath, ckptPath, level, draw, ticks, cpuPrice }) {
  const sim = FastSim.loadSnapshot(ckptPath, { botFile: botPath, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  applyDrawJitter(sim, draw);
  const rooms = Object.keys(sim.rooms);
  // 500t warmup so jittered phase settles, then measure `ticks`
  for (let i = 0; i < 500; i++) sim.tick();
  const ss = runWindow(sim, rooms, ticks, { cpuPrice });
  const cpSs = level >= 8 ? ss.cpGclRate : ss.cpAuditRate;
  const cpSust = cpSustainable(level, cpSs, ss.bufDeltaRate);
  const netVal = netValuePerTick({
    cpSust,
    builtPerTick: ss.builtRate,
    mineralCreditPerTick: ss.mineralCreditRate,
    intentCpuPerTick: ss.intentCpuRate,
    cpuPrice
  });
  return {
    level,
    draw,
    harvestSs: Number(ss.harvestRate.toFixed(2)),
    cpSust: Number(cpSust.toFixed(2)),
    builtSs: Number(ss.builtRate.toFixed(2)),
    intentCpuSs: Number(ss.intentCpuRate.toFixed(2)),
    wallMsSs: Number(ss.wallMsRate.toFixed(2)),
    netVal: Number(netVal.toFixed(2)),
    byCpuPrice: cpuSensitivity({
      cpSust,
      builtPerTick: ss.builtRate,
      mineralCreditPerTick: ss.mineralCreditRate,
      intentCpuPerTick: ss.intentCpuRate
    }),
    rotSs: Number(ss.rotRate.toFixed(2)),
    rotSharePct: ss.rotSharePct,
    spawnBusy: Number(ss.spawnBusy.toFixed(3)),
    topRotRooms: ss.topRotRooms,
    errors: ss.errors,
    elapsedSec: ss.elapsedSec,
    resStart: ss.resStart,
    resEnd: ss.resEnd,
    resD: ss.resDelta,
    resSp: Number(ss.reserveSpawnRate.toFixed(2)),
    towersStart: ss.towersStart,
    towersEnd: ss.towersEnd,
    bufD: Number(ss.bufDeltaRate.toFixed(2)),
    towerBufD: Number(ss.towerBufDeltaRate.toFixed(2))
  };
}

async function runBoard({ botPath, version, levels, draws, ticks, cpuPrice, comparePath, mode = "steady" }) {
  const jobs = [];
  for (const level of levels) {
    const ckptPath = resolveBoardCheckpoint(level, version, mode);
    for (let draw = 0; draw < draws; draw++) {
      jobs.push({ level, draw, ckptPath });
    }
  }

  const t0 = Date.now();
  const queue = [...jobs];
  const results = [];
  const concurrency = Math.min(4, jobs.length);
  const worker = () => {
    const job = queue.shift();
    if (!job) return Promise.resolve();
    return new Promise((resolve, reject) => {
      execFile(
        "node",
        [
          __filename,
          botPath,
          "--board-one",
          String(job.level),
          String(job.draw),
          String(ticks),
          String(cpuPrice),
          job.ckptPath
        ],
        { maxBuffer: 1 << 24 },
        (err, stdout, stderr) => {
          if (err) return reject(new Error(stderr || err.message));
          const parsed = JSON.parse(stdout.trim().split("\n").pop());
          results.push(parsed);
          resolve(worker());
        }
      );
    });
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(1));

  const mean = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0) / Math.max(1, arr.length);
  const spread = (arr, fn) => {
    const vals = arr.map(fn);
    return (Math.max(...vals) - Math.min(...vals)) / 2;
  };

  const byRung = {};
  for (const level of levels) {
    const rows = results.filter(r => r.level === level).sort((a, b) => a.draw - b.draw);
    byRung[level] = {
      level,
      draws: rows,
      cpSustMean: Number(mean(rows, r => r.cpSust).toFixed(2)),
      cpSustSpread: Number(spread(rows, r => r.cpSust).toFixed(2)),
      builtMean: Number(mean(rows, r => r.builtSs || 0).toFixed(2)),
      intentCpuMean: Number(mean(rows, r => r.intentCpuSs).toFixed(2)),
      netValMean: Number(mean(rows, r => r.netVal).toFixed(2)),
      netValSpread: Number(spread(rows, r => r.netVal).toFixed(2)),
      rotMean: Number(mean(rows, r => r.rotSs).toFixed(2)),
      wallMsMean: Number(mean(rows, r => r.wallMsSs).toFixed(2)),
      busyMean: Number(mean(rows, r => r.spawnBusy).toFixed(3)),
      errors: rows.reduce((s, r) => s + r.errors, 0),
      resStartMean: Math.round(mean(rows, r => r.resStart || 0)),
      resEndMean: Math.round(mean(rows, r => r.resEnd || 0)),
      resDMean: Math.round(mean(rows, r => r.resD || 0)),
      resSpMean: Number(mean(rows, r => r.resSp || 0).toFixed(2)),
      towersStart: rows.length ? Math.round(mean(rows, r => r.towersStart || 0)) : 0,
      towersEnd: rows.length ? Math.round(mean(rows, r => r.towersEnd || 0)) : 0,
      bufDMean: Number(mean(rows, r => r.bufD || 0).toFixed(2)),
      towerBufDMean: Number(mean(rows, r => r.towerBufD || 0).toFixed(2))
    };
  }

  const base = comparePath ? JSON.parse(fs.readFileSync(comparePath, "utf8")) : null;
  console.log(`\n3x3-v2 Multi-Draw Board [${mode}] (${version}, ${draws} draws x ${ticks}t, P_cpu=${cpuPrice}, ${elapsedSec}s wall)`);
  console.log("RCL  | NetVal (±spr)    | CP_sust (±spr)   | Built/t | iCPU/t | Rot/t | Busy | Wall  | Err | resD   | resSp | Twr  | bufD   | twrBufD" + (base ? " | Delta vs Base (DrawsUp)" : ""));
  for (const level of levels) {
    const r = byRung[level];
    let cmp = "";
    if (base && base.byRung && base.byRung[level]) {
      const b = base.byRung[level];
      const d = r.netValMean - b.netValMean;
      const up = r.draws.filter((x, i) => b.draws[i] && x.netVal > b.draws[i].netVal).length;
      cmp = ` | ${d >= 0 ? "+" : ""}${d.toFixed(2)} (${up}/${r.draws.length} up)`;
    }
    const resDStr = `${r.resDMean >= 0 ? "+" : ""}${r.resDMean}`;
    const twrStr = `${r.towersStart}->${r.towersEnd}`;
    const bufDStr = `${r.bufDMean >= 0 ? "+" : ""}${r.bufDMean.toFixed(2)}`;
    const twrBufDStr = `${r.towerBufDMean >= 0 ? "+" : ""}${r.towerBufDMean.toFixed(2)}`;
    console.log(
      `RCL${level} | ${r.netValMean.toFixed(2).padStart(6)} (±${r.netValSpread.toFixed(2).padEnd(5)}) | ${r.cpSustMean.toFixed(2).padStart(6)} (±${r.cpSustSpread.toFixed(2).padEnd(5)}) | ${r.builtMean.toFixed(2).padStart(7)} | ${r.intentCpuMean.toFixed(2).padStart(6)} | ${r.rotMean.toFixed(2).padStart(5)} | ${(100 * r.busyMean).toFixed(0).padStart(3)}% | ${r.wallMsMean.toFixed(2).padStart(5)} | ${String(r.errors).padStart(3)} | ${resDStr.padStart(6)} | ${r.resSpMean.toFixed(2).padStart(5)} | ${twrStr.padStart(4)} | ${bufDStr.padStart(6)} | ${twrBufDStr.padStart(7)}${cmp}`
    );
  }

  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const outFile = path.join(RECORDS_DIR, `v2-board-${mode}-${version}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ version, mode, draws, ticks, cpuPrice, elapsedSec, byRung }, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), outFile)}`);
}

function printUsage() {
  console.log(`Usage: node scripts/audit-v2.js [bot] [options]

Options:
  --step <stage>        Run one resumable organic stage: opening|5|6|7|8|merge
                        (writes records/v2-<version>-{open,rung5..8,rcl5..8}.json;
                         merge writes records/v2-<version>.{json,md})
  --board               Run decoupled 3-draw parallel RCL5-7 board from saved checkpoints
  --mode <steady|trans> Checkpoint mode for --board (default steady)
  --rung <5|6|7|8>      Run a single rung and write records/v2-rung-<L>-<version>.json
  --draws <n>           Draws per rung in --board mode (default 3)
  --ticks <n>           Steady ticks per draw in --board mode (default 3500)
  --rungs <list>        Comma-separated rungs for --board (default 5,6,7)
  --cpu-price <n>       Shadow price of 1 intentCpu in e-eq (default 3.0)
  --compare <json>      Compare --board output against a baseline board json
  --version <tag>       Override output version tag (default: git rev-parse --short HEAD)
  --update-fixtures     Write checkpoints to test/fixtures/3x3v2-rcl{5,6,7,8}.json
  -h, --help            Show this help message and exit`);
}

function requireArg(args, i, flag) {
  if (i + 1 >= args.length || args[i + 1].startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return args[i + 1];
}

function parseArgs(args) {
  let help = false;
  let botArg = null;
  let boardMode = false;
  let boardOne = null;
  let onlyRung = null;
  let step = null;
  let mode = "steady";
  let draws = 3;
  let ticks = 3500;
  let levels = [5, 6, 7];
  let cpuPrice = DEFAULT_CPU_PRICE;
  let cpuPriceSet = false;
  let versionArg = null;
  let comparePath = null;
  let updateFixtures = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      help = true;
    } else if (a === "--board") boardMode = true;
    else if (a === "--mode") mode = requireArg(args, i++, "--mode");
    else if (a === "--rung") onlyRung = Number(requireArg(args, i++, "--rung"));
    else if (a === "--step") step = requireArg(args, i++, "--step");
    else if (a === "--board-one") {
      boardOne = {
        level: Number(args[++i]),
        draw: Number(args[++i]),
        ticks: Number(args[++i]),
        cpuPrice: Number(args[++i]),
        ckptPath: args[++i]
      };
    } else if (a === "--draws") draws = Number(requireArg(args, i++, "--draws"));
    else if (a === "--ticks") ticks = Number(requireArg(args, i++, "--ticks"));
    else if (a === "--rungs") levels = requireArg(args, i++, "--rungs").split(",").map(Number);
    else if (a === "--cpu-price") {
      cpuPrice = Number(requireArg(args, i++, "--cpu-price"));
      if (!Number.isFinite(cpuPrice) || cpuPrice < 0) {
        throw new Error(`Invalid --cpu-price value: ${args[i]} (expected non-negative number)`);
      }
      cpuPriceSet = true;
    } else if (a === "--version") versionArg = requireArg(args, i++, "--version");
    else if (a === "--compare") comparePath = path.resolve(requireArg(args, i++, "--compare"));
    else if (a === "--update-fixtures") updateFixtures = true;
    else if (!a.startsWith("--") && !botArg) botArg = a;
  }

  if (!help && step !== null && !VALID_STEPS.includes(step)) {
    throw new Error(`Invalid --step value: ${step} (expected one of ${VALID_STEPS.join("|")})`);
  }
  if (!help && onlyRung !== null && !LEVELS.includes(onlyRung)) {
    throw new Error(`Invalid --rung value: ${onlyRung} (expected one of ${LEVELS.join(", ")})`);
  }
  if (!help && step !== null && (boardMode || onlyRung !== null || boardOne)) {
    throw new Error("--step cannot be combined with --board, --board-one, or --rung");
  }

  return {
    help,
    botArg,
    boardMode,
    boardOne,
    onlyRung,
    step,
    mode,
    draws,
    ticks,
    levels,
    cpuPrice,
    cpuPriceSet,
    versionArg,
    comparePath,
    updateFixtures
  };
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    printUsage();
    return;
  }

  const { botArg, boardMode, boardOne, onlyRung, step, mode, draws, ticks, levels, cpuPrice, cpuPriceSet, versionArg, comparePath, updateFixtures } = parsed;
  const botPath = path.resolve(botArg || path.resolve(__dirname, "../dist/ops-main.js"));
  if (boardOne) {
    console.log(JSON.stringify(runBoardWorker({ botPath, ...boardOne })));
    return;
  }

  const version = versionArg || getVersion();
  if (step === "merge") {
    mergeV2Step({ version, cpuPrice: cpuPriceSet ? cpuPrice : null });
    return;
  }

  require("./stale-bundle")(botPath);
  if (step === "opening") {
    runOpeningStep({ botPath, version, cpuPrice, updateFixtures });
    return;
  }
  if (step !== null) {
    runRungStep({ botPath, level: Number(step), version, cpuPrice, updateFixtures });
    return;
  }
  if (onlyRung !== null) {
    runSingleRungV2({ botPath, level: onlyRung, version, cpuPrice, updateFixtures });
    return;
  }
  if (boardMode) {
    runBoard({ botPath, version, levels, draws, ticks, cpuPrice, comparePath, mode }).catch(err => {
      console.error(err);
      process.exit(1);
    });
    return;
  }

  runOrganicV2({ botPath, version, cpuPrice, updateFixtures });
}

module.exports = {
  VALID_STEPS,
  summarizeV2,
  applyDrawJitter,
  parseArgs,
  resolveStepCheckpoint,
  writeV2Report,
  mergeV2Step,
  CPU_PRICE_GRID
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  }
}
