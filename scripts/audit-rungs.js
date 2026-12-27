/**
 * RCL5 -> RCL8 Rung-Warp + 5,000t Steady-State Projection benchmark (W6-5).
 *
 *   npm run audit:rungs                     build, run from test/fixtures/3x3-t20000.json
 *   node scripts/audit-rungs.js [bot]       run with an explicit bundle path
 *   node scripts/audit-rungs.js --rung 5    run one rung (5 starts from 3x3-t20000.json)
 *   node scripts/audit-rungs.js --from <p>  start from an explicit snapshot path
 *   node scripts/audit-rungs.js --update-fixtures
 *                                           write test/fixtures/3x3-rcl{5,6,7,8}.json instead of records/
 *   node scripts/audit-rungs.js --help      show usage and exit
 *
 * By default saves per-run checkpoints to records/rungs-<version>-rcl{5,6,7,8}.json
 * (never mutating git-tracked test/fixtures/3x3-rcl*.json unless --update-fixtures
 * is passed) and writes records/rungs-<version>.md and records/rungs-<version>.json.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3, HOME } = require("../test/sim/world3x3");

const LEVELS = [5, 6, 7, 8];
const T_START = 20000;
const T_TRANS = 3000;
const T_STEADY = 5000;
const WARP_MARGIN = 100;
const WARP_GUARD_TICKS = 500;
const RCL8_CAP = C.CONTROLLER_MAX_UPGRADE_PER_TICK || 15;
const RCL5_TO_8_CP = C.CONTROLLER_LEVELS[5] + C.CONTROLLER_LEVELS[6] + C.CONTROLLER_LEVELS[7];

const FIXTURES_DIR = path.resolve(__dirname, "../test/fixtures");
const RECORDS_DIR = path.resolve(__dirname, "../records");

/**
 * Anti-mirage sustainable CP/t rate for a rung.
 * - RCL5-7: draining storage penalizes; surplus banked gets 0 credit.
 * - RCL8: capped at 15 CP/t upgrade plus net banked surplus e/t.
 */
function cpSustainable(level, cpSs, bufDeltaSs) {
  if (level >= 8) {
    return Math.min(RCL8_CAP, cpSs) + Math.max(0, bufDeltaSs);
  }
  return cpSs + Math.min(0, bufDeltaSs);
}

/**
 * Project ticks to complete a single rung from its transition, steady-state, and remaining CP.
 */
function projectRung({ level, tTrans, tSteady, remCp, cpSs, bufDeltaSs }) {
  const cpSust = cpSustainable(level, cpSs, bufDeltaSs);
  const clampedRem = Math.max(0, remCp);
  const tRem = level >= 8 ? 0 : clampedRem <= 0 ? 0 : cpSust > 0 ? clampedRem / cpSust : Infinity;
  const tProj = level >= 8 ? tTrans + tSteady : tTrans + tSteady + tRem;
  return { cpSust, remCp: clampedRem, tRem, tProj };
}

/**
 * Compute aggregate RCL5->8 projection metrics.
 * Accounts for RCL5 progress already earned by t=20000 by returning both
 * 15,795,000 / T_proj_5_to_8 and remainingFromT20k / T_proj_5_to_8.
 */
function summarizeProjection(rungs, t20kProgress = 0, tStart = T_START) {
  const climbRungs = rungs.filter(r => r.level >= 5 && r.level <= 7);
  const tProj5to8 = climbRungs.reduce((sum, r) => sum + r.tProj, 0);
  const remainingFromT20k = Math.max(0, RCL5_TO_8_CP - t20kProgress);
  const finite = Number.isFinite(tProj5to8) && tProj5to8 > 0;
  const effCpPerTick = finite ? RCL5_TO_8_CP / tProj5to8 : 0;
  const effRemainingCpPerTick = finite ? remainingFromT20k / tProj5to8 : 0;
  const tProj0to8 = finite ? tStart + tProj5to8 : Infinity;
  const rotPerTick = rungs.length ? rungs.reduce((s, r) => s + r.rotSs, 0) / rungs.length : 0;
  return {
    rcl5to8Cp: RCL5_TO_8_CP,
    t20kProgress,
    remainingFromT20k,
    tProj5to8,
    tProj0to8,
    effCpPerTick,
    effRemainingCpPerTick,
    rotPerTick
  };
}

/**
 * Verify directly in FastSim whether @screeps/engine enforces the 15 CP/t cap at RCL8.
 * Returns { capEnforced, actualGclDelta, auditUpgraded, cap, bugAuditZero }.
 */
function verifyRcl8Cap(botCode = "module.exports.loop = function() { for (const c of Object.values(Game.creeps)) { if (c.room.controller) c.upgradeController(c.room.controller); } };") {
  const probe = new FastSim({ botCode, logConsole: false, audit: true });
  const terrain = Array.from({ length: 50 }, () => ".".repeat(50));
  probe.addRoom("W0N0", terrain, [
    { type: "controller", x: 25, y: 25, owned: true, level: 8, progress: 0 },
    { type: "creep", name: "u1", x: 25, y: 24, body: Array(30).fill("work").concat(["carry", "move"]), energy: 50 }
  ]);
  const gclBefore = getUserGcl(probe);
  probe.resetAudit();
  probe.tick();
  const actualGclDelta = getUserGcl(probe) - gclBefore;
  const auditUpgraded = probe.getEnergyAudit("W0N0").upgraded;
  return {
    cap: RCL8_CAP,
    actualGclDelta,
    auditUpgraded,
    capEnforced: actualGclDelta === RCL8_CAP,
    bugAuditZero: actualGclDelta > 0 && auditUpgraded === 0
  };
}

function getHomeController(sim) {
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (o && o.room === HOME && o.type === "controller") return o;
  }
  return null;
}

/**
 * Read real user GCL from sim.users[userId] (FastSim.loadSnapshot breaks object identity
 * between sim.user and sim.users.bot after JSON.parse).
 */
function getUserGcl(sim, userId = "bot") {
  const u = (sim.users && sim.users[userId]) || sim.user;
  return (u && u.gcl) || 0;
}

function countRoomState(sim, roomName) {
  let creeps = 0;
  let extensions = 0;
  let links = 0;
  let spawns = 0;
  let containers = 0;
  let storage = 0;
  let storageEnergy = 0;
  let terminal = 0;
  let sites = 0;
  let pileEnergy = 0;
  let busySpawns = 0;
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "creep") creeps += 1;
    if (o.room !== roomName) continue;
    if (o.type === "extension") extensions += 1;
    else if (o.type === "link") links += 1;
    else if (o.type === "spawn") {
      spawns += 1;
      if (o.spawning) busySpawns += 1;
    } else if (o.type === "container") containers += 1;
    else if (o.type === "storage") {
      storage += 1;
      storageEnergy += (o.store && o.store.energy) || 0;
    } else if (o.type === "terminal") terminal += 1;
    else if (o.type === "constructionSite") sites += 1;
    else if (o.type === "energy") pileEnergy += o.energy || 0;
  }
  return { creeps, extensions, links, spawns, containers, storage, storageEnergy, terminal, sites, pileEnergy, busySpawns };
}

function runWindow(sim, rooms, ticks, label = "") {
  sim.resetAudit();
  const errStart = sim.errors.length;
  const userId = (getHomeController(sim) && getHomeController(sim).user) || "bot";
  const gclStart = getUserGcl(sim, userId);
  const startState = countRoomState(sim, HOME);
  const startTick = sim.gameTime;
  const startLevel = getHomeController(sim).level;
  const t0 = Date.now();
  let spawnBusyTicks = 0;
  let spawnTotalTicks = 0;
  let maxGclPerTick = 0;
  let ticksRun = 0;
  let earlyLevelUp = null;

  for (let i = 0; i < ticks; i++) {
    const gclPrev = getUserGcl(sim, userId);
    sim.tick();
    ticksRun += 1;
    const gclGain = getUserGcl(sim, userId) - gclPrev;
    if (gclGain > maxGclPerTick) maxGclPerTick = gclGain;
    let sp = 0;
    let busy = 0;
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (o && o.room === HOME && o.type === "spawn") {
        sp += 1;
        if (o.spawning) busy += 1;
      }
    }
    spawnTotalTicks += sp;
    spawnBusyTicks += busy;
    const curLevel = getHomeController(sim).level;
    if (earlyLevelUp === null && curLevel > startLevel) {
      earlyLevelUp = { tick: sim.gameTime - 1, level: curLevel };
    }
    if (label && ticksRun % 1000 === 0 && ticksRun < ticks) {
      const dt = (Date.now() - t0) / 1000;
      console.log(`    [${label}] ${ticksRun}/${ticks}t (${dt.toFixed(0)}s, ${(ticksRun / Math.max(dt, 0.001)).toFixed(1)} t/s)`);
    }
  }

  const energy = {};
  for (const r of rooms) {
    for (const [k, v] of Object.entries(sim.getEnergyAudit(r))) {
      if (typeof v === "number") energy[k] = (energy[k] || 0) + v;
    }
  }
  const homeAudit = sim.getEnergyAudit(HOME);
  const gclDelta = getUserGcl(sim, userId) - gclStart;
  const endState = countRoomState(sim, HOME);
  const ctrl = getHomeController(sim);
  const denom = Math.max(1, ticksRun);
  const cpAuditTotal = homeAudit.upgraded || 0;
  const cpAuditRate = cpAuditTotal / denom;
  const cpGclRate = gclDelta / denom;
  const rawResidual = energy.residual || 0;
  const unrecordedRcl8Cp = Math.max(0, gclDelta - cpAuditTotal);
  const adjustedResidual = rawResidual - unrecordedRcl8Cp;

  return {
    startTick,
    endTick: sim.gameTime - 1,
    ticks: ticksRun,
    levelStart: startLevel,
    levelEnd: ctrl.level,
    progressEnd: ctrl.progress,
    earlyLevelUp,
    cpAudit: cpAuditTotal,
    cpAuditRate,
    cpGcl: gclDelta,
    cpGclRate,
    maxGclPerTick,
    harvestRate: (energy.harvested || 0) / denom,
    spawnRegenRate: (energy.spawnRegen || 0) / denom,
    rotRate: (energy.pileDecay || 0) / denom,
    spawnRate: (energy.spawnedTotal || 0) / denom,
    builtTotal: energy.built || 0,
    builtRate: (energy.built || 0) / denom,
    repairedRate: (energy.repaired || 0) / denom,
    linkTaxRate: (energy.linkTax || 0) / denom,
    deathLossRate: ((energy.tombstoneDecay || 0) + (energy.otherDeathLoss || 0)) / denom,
    bufDelta: energy.bufDelta || 0,
    bufDeltaRate: (energy.bufDelta || 0) / denom,
    homeBufDeltaRate: (homeAudit.bufDelta || 0) / denom,
    spawnBusy: spawnTotalTicks > 0 ? spawnBusyTicks / spawnTotalTicks : 0,
    errors: sim.errors.length - errStart,
    residual: rawResidual,
    adjustedResidual,
    storageStart: startState.storageEnergy,
    storageEnd: endState.storageEnergy,
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    ...endState
  };
}

function fmt(n, d = 1) {
  return Number.isFinite(n) ? n.toFixed(d) : "inf";
}

function getVersion() {
  const git = cmd => execSync(`git ${cmd}`).toString().trim();
  return git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
}

function checkpointPath(level, version, updateFixtures = false) {
  if (updateFixtures) {
    return path.join(FIXTURES_DIR, `3x3-rcl${level}.json`);
  }
  return path.join(RECORDS_DIR, `rungs-${version}-rcl${level}.json`);
}

function resolveSrcPath(onlyRung, version, fromArg = null, warn = console.warn) {
  const t20kPath = path.join(FIXTURES_DIR, "3x3-t20000.json");
  if (fromArg) return path.resolve(fromArg);
  if (onlyRung === 5) return t20kPath;
  const runCkpt = path.join(RECORDS_DIR, `rungs-${version}-rcl${onlyRung}.json`);
  if (fs.existsSync(runCkpt)) return runCkpt;
  const fixtureCkpt = path.join(FIXTURES_DIR, `3x3-rcl${onlyRung}.json`);
  warn(
    `warning: ${path.relative(process.cwd(), runCkpt)} not found; falling back to committed fixture ${path.relative(process.cwd(), fixtureCkpt)}`
  );
  return fixtureCkpt;
}

function runSingleRung(
  sim,
  rooms,
  level,
  { saveEntry = true, saveNext = true, version = "dev", updateFixtures = false, srcPath = null } = {}
) {
  const ctrl = getHomeController(sim);
  const ckptPath = checkpointPath(level, version, updateFixtures);
  const entryCkptPath = saveEntry ? ckptPath : srcPath || ckptPath;
  if (saveEntry) {
    fs.mkdirSync(path.dirname(ckptPath), { recursive: true });
    sim.saveSnapshot(ckptPath);
    console.log(
      `\n=== RCL${level} (t=${sim.gameTime}, progress=${ctrl.progress}) -> saved ${path.relative(process.cwd(), ckptPath)} ===`
    );
  } else {
    console.log(`\n=== RCL${level} (t=${sim.gameTime}, progress=${ctrl.progress}) ===`);
  }

  const trans = runWindow(sim, rooms, T_TRANS, `RCL${level} trans`);
  const transCpRate = level >= 8 ? trans.cpGclRate : trans.cpAuditRate;
  console.log(
    `  trans  ${trans.ticks}t (${trans.elapsedSec}s): cp=${fmt(transCpRate)}/t (gcl=${fmt(trans.cpGclRate)}/t) built=${Math.round(trans.builtTotal)} rot=${fmt(trans.rotRate)}/t spawn=${fmt(trans.spawnRate)}/t ext=${trans.extensions} links=${trans.links} spawns=${trans.spawns} busy=${(100 * trans.spawnBusy).toFixed(0)}% err=${trans.errors}`
  );
  if (trans.earlyLevelUp) {
    console.warn(`  warning: crossed to RCL${trans.earlyLevelUp.level} organically during transition at t=${trans.earlyLevelUp.tick}`);
  }

  const ss = runWindow(sim, rooms, T_STEADY, `RCL${level} steady`);
  const cpSs = level >= 8 ? ss.cpGclRate : ss.cpAuditRate;
  const ctrlAfterSs = getHomeController(sim);
  const remCp =
    level >= 8 || ctrlAfterSs.level > level
      ? 0
      : Math.max(0, (C.CONTROLLER_LEVELS[level] || 0) - ctrlAfterSs.progress);
  const proj = projectRung({
    level,
    tTrans: T_TRANS,
    tSteady: T_STEADY,
    remCp,
    cpSs,
    bufDeltaSs: ss.bufDeltaRate
  });

  console.log(
    `  steady ${ss.ticks}t (${ss.elapsedSec}s): harvest=${fmt(ss.harvestRate)}/t cp=${fmt(cpSs)}/t (audit=${fmt(ss.cpAuditRate)} gcl=${fmt(ss.cpGclRate)} max=${ss.maxGclPerTick}) rot=${fmt(ss.rotRate)}/t spawn=${fmt(ss.spawnRate)}/t rep=${fmt(ss.repairedRate)}/t bufDelta=${fmt(ss.bufDeltaRate)}/t cp_sust=${fmt(proj.cpSust)}/t busy=${(100 * ss.spawnBusy).toFixed(0)}% storage=${Math.round(ss.storageStart / 1000)}k->${Math.round(ss.storageEnd / 1000)}k err=${ss.errors} res=${ss.adjustedResidual}`
  );
  if (level < 8) {
    console.log(`  proj   remCP=${Math.round(proj.remCp).toLocaleString()} tRem=${fmt(proj.tRem, 0)}t tProj=${fmt(proj.tProj, 0)}t`);
  }
  if (ss.earlyLevelUp) {
    console.warn(`  warning: crossed to RCL${ss.earlyLevelUp.level} organically during steady state at t=${ss.earlyLevelUp.tick}`);
  }

  let warpTicks = 0;
  if (level < 8) {
    const targetCtrl = getHomeController(sim);
    if (targetCtrl.level === level) {
      const nextBar = C.CONTROLLER_LEVELS[level];
      targetCtrl.progress = nextBar - WARP_MARGIN;
      const minDowngrade = sim.gameTime + (C.CONTROLLER_DOWNGRADE[level] || 200000);
      if (!targetCtrl.downgradeTime || targetCtrl.downgradeTime < minDowngrade) {
        targetCtrl.downgradeTime = minDowngrade;
      }
      while (getHomeController(sim).level < level + 1 && warpTicks < WARP_GUARD_TICKS) {
        sim.tick();
        warpTicks += 1;
      }
      const afterWarp = getHomeController(sim);
      if (afterWarp.level !== level + 1) {
        console.warn(
          `  warning: warp guard hit (${WARP_GUARD_TICKS}t) without reaching RCL${level + 1} (now RCL${afterWarp.level} progress=${afterWarp.progress})`
        );
      } else {
        console.log(`  warp   reached RCL${afterWarp.level} organically in ${warpTicks}t (t=${sim.gameTime})`);
        if (saveNext) {
          const nextPath = checkpointPath(afterWarp.level, version, updateFixtures);
          fs.mkdirSync(path.dirname(nextPath), { recursive: true });
          sim.saveSnapshot(nextPath);
          console.log(`  saved  ${path.relative(process.cwd(), nextPath)}`);
        }
      }
    }
  }

  return {
    level,
    checkpoint: path.relative(path.resolve(__dirname, ".."), entryCkptPath),
    tTrans: T_TRANS,
    tSteady: T_STEADY,
    harvestSs: Number(ss.harvestRate.toFixed(2)),
    cpSs: Number(cpSs.toFixed(2)),
    cpAuditSs: Number(ss.cpAuditRate.toFixed(2)),
    cpGclSs: Number(ss.cpGclRate.toFixed(2)),
    maxGclPerTick: ss.maxGclPerTick,
    rotSs: Number(ss.rotRate.toFixed(2)),
    spawnSs: Number(ss.spawnRate.toFixed(2)),
    builtSs: Number(ss.builtRate.toFixed(2)),
    repairedSs: Number(ss.repairedRate.toFixed(2)),
    linkTaxSs: Number(ss.linkTaxRate.toFixed(2)),
    deathLossSs: Number(ss.deathLossRate.toFixed(2)),
    bufDeltaSs: Number(ss.bufDeltaRate.toFixed(2)),
    cpSust: Number(proj.cpSust.toFixed(2)),
    spawnBusy: Number(ss.spawnBusy.toFixed(3)),
    extensions: ss.extensions,
    links: ss.links,
    spawns: ss.spawns,
    containers: ss.containers,
    storage: ss.storage,
    storageStart: ss.storageStart,
    storageEnd: ss.storageEnd,
    terminal: ss.terminal,
    creeps: ss.creeps,
    errors: ss.errors,
    residual: ss.residual,
    adjustedResidual: ss.adjustedResidual,
    remCp: Math.round(proj.remCp),
    tRem: Number.isFinite(proj.tRem) ? Math.round(proj.tRem) : null,
    tProj: Number.isFinite(proj.tProj) ? Math.round(proj.tProj) : null,
    warpTicks,
    transition: {
      ticks: trans.ticks,
      cp: Number((level >= 8 ? trans.cpGcl : trans.cpAudit).toFixed(0)),
      cpRate: Number(transCpRate.toFixed(2)),
      built: Math.round(trans.builtTotal),
      rotRate: Number(trans.rotRate.toFixed(2)),
      spawnRate: Number(trans.spawnRate.toFixed(2)),
      extensions: trans.extensions,
      links: trans.links,
      spawns: trans.spawns,
      storageEnd: trans.storageEnd,
      creeps: trans.creeps,
      spawnBusy: Number(trans.spawnBusy.toFixed(3)),
      errors: trans.errors,
      residual: trans.residual,
      adjustedResidual: trans.adjustedResidual
    }
  };
}

function writeAggregateReport(rungs, t20kProgress, capCheck, version, startLabel = "test/fixtures/3x3-t20000.json") {
  const summary = summarizeProjection(rungs, t20kProgress, T_START);
  const date = new Date().toISOString().slice(0, 10);

  const payload = {
    type: "rungs",
    version,
    date,
    home: HOME,
    tStart: T_START,
    tTrans: T_TRANS,
    tSteady: T_STEADY,
    rcl8CapCheck: capCheck,
    ...summary,
    tProj5to8: Number.isFinite(summary.tProj5to8) ? Math.round(summary.tProj5to8) : null,
    tProj0to8: Number.isFinite(summary.tProj0to8) ? Math.round(summary.tProj0to8) : null,
    effCpPerTick: Number(summary.effCpPerTick.toFixed(2)),
    effRemainingCpPerTick: Number(summary.effRemainingCpPerTick.toFixed(2)),
    rotPerTick: Number(summary.rotPerTick.toFixed(2)),
    rungs
  };

  const md = [
    `# 3x3 RCL5 -> RCL8 Rung-Warp Projection (${version})`,
    "",
    `- Start snapshot: \`${startLabel}\` (t=${T_START}, RCL5 progress=${t20kProgress.toLocaleString()})`,
    `- Windows per rung: ${T_TRANS}t transition + ${T_STEADY}t steady-state`,
    `- RCL5->8 bar: **${RCL5_TO_8_CP.toLocaleString()}** CP (${summary.remainingFromT20k.toLocaleString()} remaining from t=${T_START})`,
    `- Effective RCL5->8 CP/t (full 15,795,000 / T_proj_5_to_8): **${payload.effCpPerTick.toFixed(2)}**`,
    `- Effective remaining CP/t (remainingFromT20k / T_proj_5_to_8): **${payload.effRemainingCpPerTick.toFixed(2)}**`,
    `- Projected ticks 5->8 (from t=${T_START}): **${payload.tProj5to8 !== null ? payload.tProj5to8.toLocaleString() : "inf"}**`,
    `- Projected ticks 0->RCL8: **${payload.tProj0to8 !== null ? payload.tProj0to8.toLocaleString() : "inf"}** (${payload.tProj0to8 !== null ? (payload.tProj0to8 / 1000).toFixed(1) : "inf"}k)`,
    `- Avg steady-state rot/t (RCL5-8): **${payload.rotPerTick.toFixed(2)}**`,
    `- FastSim RCL8 15 CP/t cap enforced: **${capCheck.capEnforced}** (30W probe gclDelta=${capCheck.actualGclDelta}, audit.upgraded=${capCheck.auditUpgraded}${capCheck.bugAuditZero ? " — NOTE: FastSim audit.upgraded ignores RCL8 upgrades because controller.progress stays 0; script tracks real CP via sim.users[userId].gcl delta" : ""})`,
    "",
    "## Steady-State Summary (5,000t window per rung)",
    "",
    "| RCL | Harvest | CP_ss (GCL) | CP_ss (audit) | bufDelta | CP_sust | Rot | Spawn | Build | Repair | Busy | Ext | Links | Spawns | Storage | RemCP | T_proj | Warp | Err | AdjRes |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|",
    ...rungs.map(
      r =>
        `| RCL${r.level} | ${r.harvestSs.toFixed(1)} | ${r.cpGclSs.toFixed(2)} | ${r.cpAuditSs.toFixed(2)} | ${r.bufDeltaSs.toFixed(2)} | **${r.cpSust.toFixed(2)}** | ${r.rotSs.toFixed(2)} | ${r.spawnSs.toFixed(1)} | ${r.builtSs.toFixed(1)} | ${r.repairedSs.toFixed(2)} | ${(100 * r.spawnBusy).toFixed(0)}% | ${r.extensions} | ${r.links} | ${r.spawns} | ${Math.round(r.storageStart / 1000)}k->${Math.round(r.storageEnd / 1000)}k | ${r.remCp.toLocaleString()} | ${r.tProj !== null ? r.tProj.toLocaleString() : "inf"} | ${r.warpTicks}t | ${r.errors} | ${r.adjustedResidual} |`
    ),
    "",
    "## Transition Summary (3,000t window per rung)",
    "",
    "| RCL | CP | CP/t | Built | Rot/t | Spawn/t | Busy | Ext | Links | Spawns | Creeps | Err |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...rungs.map(r => {
      const t = r.transition;
      return `| RCL${r.level} | ${t.cp.toLocaleString()} | ${t.cpRate.toFixed(2)} | ${t.built.toLocaleString()} | ${t.rotRate.toFixed(2)} | ${t.spawnRate.toFixed(1)} | ${(100 * t.spawnBusy).toFixed(0)}% | ${t.extensions} | ${t.links} | ${t.spawns} | ${t.creeps} | ${t.errors} |`;
    }),
    ""
  ].join("\n");

  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const mdFile = path.join(RECORDS_DIR, `rungs-${version}.md`);
  const jsonFile = path.join(RECORDS_DIR, `rungs-${version}.json`);
  fs.writeFileSync(mdFile, md);
  fs.writeFileSync(jsonFile, JSON.stringify(payload, null, 2) + "\n");

  console.log(`\n=== Summary (${version}) ===`);
  console.log(`Eff RCL5->8 CP/t (15,795,000 / T_proj_5_to_8): ${payload.effCpPerTick.toFixed(2)}`);
  console.log(`Eff remaining CP/t (${summary.remainingFromT20k.toLocaleString()} / T_proj_5_to_8): ${payload.effRemainingCpPerTick.toFixed(2)}`);
  console.log(`Projected 5->8: ${payload.tProj5to8 !== null ? payload.tProj5to8.toLocaleString() : "inf"}t | 0->RCL8: ${payload.tProj0to8 !== null ? payload.tProj0to8.toLocaleString() : "inf"}t`);
  console.log(`wrote ${path.relative(process.cwd(), mdFile)}`);
  console.log(`wrote ${path.relative(process.cwd(), jsonFile)}`);
}

function printUsage() {
  console.log(`Usage: node scripts/audit-rungs.js [bot] [options]

Options:
  --rung <5|6|7|8>    Run a single rung and write records/rung-<L>-<version>.json
                      (--rung 5 starts from test/fixtures/3x3-t20000.json unless --from is set;
                       --rung 6/7/8 load records/rungs-<version>-rcl<L>.json first, falling back
                       to test/fixtures/3x3-rcl<L>.json with a warning)
  --from <path>       Override the starting snapshot path
  --version <tag>     Override output version tag (default: git rev-parse --short HEAD)
  --update-fixtures   Write checkpoints to test/fixtures/3x3-rcl{5,6,7,8}.json instead of
                      records/rungs-<version>-rcl{5,6,7,8}.json
  --no-save-next      Skip saving the warped next-rung entry snapshot in --rung mode
  --merge             Merge records/rung-{5,6,7,8}-<version>.json into records/rungs-<version>.{md,json}
  -h, --help          Show this help message and exit`);
}

function main() {
  const args = process.argv.slice(2);
  let botArg = null;
  let onlyRung = null;
  let mergeMode = false;
  let noSaveNext = false;
  let fromArg = null;
  let versionArg = null;
  let updateFixtures = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help" || args[i] === "-h") {
      printUsage();
      return;
    } else if (args[i] === "--rung") {
      if (i + 1 >= args.length) throw new Error("Missing level for --rung");
      onlyRung = Number(args[++i]);
    } else if (args[i] === "--from") {
      if (i + 1 >= args.length) throw new Error("Missing path for --from");
      fromArg = args[++i];
    } else if (args[i] === "--version") {
      if (i + 1 >= args.length) throw new Error("Missing tag for --version");
      versionArg = args[++i];
    } else if (args[i] === "--update-fixtures") updateFixtures = true;
    else if (args[i] === "--merge") mergeMode = true;
    else if (args[i] === "--no-save-next") noSaveNext = true;
    else if (!args[i].startsWith("--") && !botArg) botArg = args[i];
  }

  if (onlyRung !== null && !LEVELS.includes(onlyRung)) {
    throw new Error(`Invalid --rung value: ${onlyRung} (expected one of ${LEVELS.join(", ")})`);
  }

  const version = versionArg || getVersion();
  const capCheck = verifyRcl8Cap();
  console.log(
    `RCL8 cap check: enforced=${capCheck.capEnforced} (30W creep gclDelta=${capCheck.actualGclDelta}, cap=${capCheck.cap}, audit.upgraded=${capCheck.auditUpgraded})`
  );

  const t20kPath = path.join(FIXTURES_DIR, "3x3-t20000.json");
  const startPath = fromArg ? path.resolve(fromArg) : t20kPath;
  const startLabel = path.relative(path.resolve(__dirname, ".."), startPath);

  if (mergeMode) {
    const t20kSnap = JSON.parse(fs.readFileSync(startPath, "utf8"));
    const t20kCtrl = Object.values(t20kSnap.roomObjects).find(o => o && o.room === HOME && o.type === "controller");
    const t20kProgress = t20kCtrl && t20kCtrl.level === 5 ? t20kCtrl.progress : 0;
    const rungs = LEVELS.map(l => JSON.parse(fs.readFileSync(path.join(RECORDS_DIR, `rung-${l}-${version}.json`), "utf8")));
    writeAggregateReport(rungs, t20kProgress, capCheck, version, startLabel);
    return;
  }

  const botPath = path.resolve(botArg || path.resolve(__dirname, "../dist/ops-main.js"));
  require("./stale-bundle")(botPath);

  if (onlyRung !== null) {
    const srcPath = resolveSrcPath(onlyRung, version, fromArg);
    const sim = FastSim.loadSnapshot(srcPath, { botFile: botPath, logConsole: false, audit: true });
    sim.memoryData.claimRooms = false;
    const rooms = Object.keys(sim.rooms);
    const ctrl = getHomeController(sim);
    if (!ctrl) throw new Error(`No controller found in ${HOME}`);
    console.log(`loaded ${path.relative(process.cwd(), srcPath)} at t=${sim.gameTime} RCL${ctrl.level} progress=${ctrl.progress}`);
    const entry = runSingleRung(sim, rooms, onlyRung, {
      saveEntry: onlyRung === 5,
      saveNext: !noSaveNext,
      version,
      updateFixtures,
      srcPath
    });
    fs.mkdirSync(RECORDS_DIR, { recursive: true });
    const out = path.join(RECORDS_DIR, `rung-${onlyRung}-${version}.json`);
    fs.writeFileSync(out, JSON.stringify(entry, null, 2) + "\n");
    console.log(`wrote ${path.relative(process.cwd(), out)}`);
    return;
  }

  if (!fromArg && !fs.existsSync(t20kPath)) {
    console.log(`missing ${path.relative(process.cwd(), t20kPath)}, generating from add3x3 (${T_START} ticks)...`);
    const gen = new FastSim({ botFile: botPath, logConsole: false });
    gen.memoryData.claimRooms = false;
    add3x3(gen);
    gen.run(T_START);
    gen.saveSnapshot(t20kPath);
    console.log(`wrote ${path.relative(process.cwd(), t20kPath)}`);
  }

  const sim = FastSim.loadSnapshot(startPath, { botFile: botPath, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  const rooms = Object.keys(sim.rooms);
  const startCtrl = getHomeController(sim);
  if (!startCtrl) throw new Error(`No controller found in ${HOME}`);
  console.log(`loaded ${path.relative(process.cwd(), startPath)} at t=${sim.gameTime} RCL${startCtrl.level} progress=${startCtrl.progress}`);
  if (startCtrl.level !== 5) {
    console.warn(`warning: expected RCL5 at t=${T_START}, got RCL${startCtrl.level}`);
  }
  const t20kProgress = startCtrl.level === 5 ? startCtrl.progress : 0;

  const rungs = [];
  for (const level of LEVELS) {
    const entry = runSingleRung(sim, rooms, level, {
      saveEntry: true,
      saveNext: false,
      version,
      updateFixtures,
      srcPath: startPath
    });
    rungs.push(entry);
  }
  writeAggregateReport(rungs, t20kProgress, capCheck, version, startLabel);
}

module.exports = {
  RCL5_TO_8_CP,
  RCL8_CAP,
  cpSustainable,
  projectRung,
  summarizeProjection,
  verifyRcl8Cap,
  getUserGcl,
  checkpointPath,
  resolveSrcPath
};

if (require.main === module) {
  main();
}
