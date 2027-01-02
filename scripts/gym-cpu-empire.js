#!/usr/bin/env node
/**
 * Large-empire CPU scaling gym (50 or 100 owned colonies, ~50% of the map owned)
 * with Cold-Reset Wake telemetry and Op CPU Budget Report.
 *
 * Examples:
 *   npm run gym:cpu:50
 *   npm run gym:cpu:100
 *   node scripts/gym-cpu-empire.js --owned 50 --ticks 25 --bucket 5000
 *   node scripts/gym-cpu-empire.js --owned 100 --ticks 20 --bucket 0 --cpu-limit 300
 */
"use strict";

const fs = require("fs");
const path = require("path");
require("../test/register-esbuild");
const { FastSim } = require("../test/sim/fastSim");
const { addEmpireCpuWorld } = require("../test/sim/worldEmpireCpu");
const { formatOpCpuBudgetReport, summarizeOpCpuBudget, varianceSnapshot } = require("../src/ops/cpu");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_BOT = path.resolve(ROOT, "dist/ops-main.js");

function parseArgs(argv) {
  const opts = {
    botFile: DEFAULT_BOT,
    ownedCount: 50,
    width: null,
    height: null,
    level: 5,
    mixedRcl: false,
    seeded: true,
    claimRooms: true,
    ticks: 25,
    maxWakeTicks: null,
    cpuLimit: 300,
    bucket: 5000,
    fog: true,
    json: false
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--owned") {
      opts.ownedCount = Number(argv[++i]);
    } else if (a === "--grid") {
      const m = /^(\d+)x(\d+)$/i.exec(argv[++i] || "");
      if (!m) throw new Error("Expected --grid <WxH>, e.g. 10x10 or 20x10");
      opts.width = Number(m[1]);
      opts.height = Number(m[2]);
    } else if (a === "--bot") {
      opts.botFile = path.resolve(argv[++i]);
    } else if (a === "--level") {
      opts.level = Number(argv[++i]);
    } else if (a === "--mixed-rcl") {
      opts.mixedRcl = true;
    } else if (a === "--bare") {
      opts.seeded = false;
    } else if (a === "--no-claim") {
      opts.claimRooms = false;
    } else if (a === "--claim") {
      opts.claimRooms = true;
    } else if (a === "--ticks") {
      opts.ticks = Number(argv[++i]);
    } else if (a === "--max-wake-ticks") {
      opts.maxWakeTicks = Number(argv[++i]);
    } else if (a === "--cpu-limit") {
      opts.cpuLimit = Number(argv[++i]);
    } else if (a === "--bucket") {
      opts.bucket = Number(argv[++i]);
    } else if (a === "--no-fog") {
      opts.fog = false;
    } else if (a === "--json") {
      opts.json = true;
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  if (opts.maxWakeTicks === null) opts.maxWakeTicks = Math.max(60, opts.ownedCount * 2);
  return opts;
}

function runEmpireCpuGym(opts) {
  if (!fs.existsSync(opts.botFile)) {
    throw new Error(`Bot bundle not found at ${opts.botFile}. Run: npm run build:ops`);
  }

  const gclLevel = opts.claimRooms ? opts.ownedCount + 2 : opts.ownedCount;
  const sim = new FastSim({
    botFile: opts.botFile,
    gclLevel,
    cpuLimit: opts.cpuLimit,
    bucket: opts.bucket,
    fog: opts.fog,
    deterministicCpu: false,
    logConsole: false
  });

  const world = addEmpireCpuWorld(sim, {
    ownedCount: opts.ownedCount,
    width: opts.width,
    height: opts.height,
    level: opts.level,
    mixedRcl: opts.mixedRcl,
    seeded: opts.seeded
  });
  if (!opts.claimRooms) sim.memoryData.claimRooms = false;

  // Phase 1: Cold-start wake until all owned colonies have planned (or maxWakeTicks reached).
  const coldTicks = [];
  let allAwakeAtTick = null;
  for (let t = 1; t <= opts.maxWakeTicks; t++) {
    const res = sim.tick();
    const plannedCount = Object.keys(sim.globals.opsPlans || {}).length;
    coldTicks.push({
      tick: t,
      wallMs: res.wallMs,
      intentCpu: res.intentCpu,
      combinedCpu: res.wallMs + res.intentCpu,
      plannedRooms: plannedCount
    });
    if (plannedCount >= world.ownedCount) {
      allAwakeAtTick = t;
      break;
    }
  }

  // Reset room ledgers right after cold wake so the steady-state Op CPU Budget Report reflects pure steady-state ticks.
  const ledgers = sim.globals.opsLedger || {};
  for (const room of Object.keys(ledgers)) {
    delete ledgers[room];
  }

  // Phase 2: Steady-state measured window.
  const steadySamples = [];
  const steadyWallMs = [];
  const steadyIntentCpu = [];
  for (let i = 0; i < opts.ticks; i++) {
    const res = sim.tick();
    steadyWallMs.push(res.wallMs);
    steadyIntentCpu.push(res.intentCpu);
    const lastSample = sim.globals.opsLastCpuSample ? sim.globals.opsLastCpuSample() : null;
    if (lastSample) {
      steadySamples.push({ ...lastSample });
    } else {
      steadySamples.push({
        tick: sim.gameTime - 1,
        limit: opts.cpuLimit,
        bucket: sim.bucket,
        total: res.wallMs + res.intentCpu,
        memory: 0,
        nodes: 0,
        placement: 0,
        plan: 0,
        ops: 0,
        empire: 0,
        traffic: 0,
        owned: world.ownedCount,
        awake: Object.keys(sim.globals.opsPlans || {}).length,
        creeps: Object.values(sim.roomObjects).filter(o => o && o.type === "creep" && o.user === "bot").length,
        replans: 0
      });
    }
  }

  const snapVariances = varianceSnapshot(sim.globals.opsVariance, sim.globals.opsLedger);
  const opsCpuMem = sim.memoryData.opsCpu || { resets: 1, skippedTicks: 0, errors: [] };
  const mean = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const max = arr => (arr.length ? Math.max(...arr) : 0);

  const budgetSummary = summarizeOpCpuBudget(snapVariances, steadySamples, {
    limit: opts.cpuLimit,
    resets: opsCpuMem.resets || 1,
    skippedTicks: opsCpuMem.skippedTicks || 0,
    errors: (opsCpuMem.errors || []).length
  });

  const memoryBytes = Buffer.byteLength(JSON.stringify(sim.memoryData), "utf8");
  const opsCpuBytes = Buffer.byteLength(JSON.stringify(sim.memoryData.opsCpu || {}), "utf8");

  return {
    world,
    coldWake: {
      ticksToAllAwake: allAwakeAtTick,
      ticksRun: coldTicks.length,
      tick1WallMs: coldTicks[0] ? coldTicks[0].wallMs : 0,
      maxWallMs: max(coldTicks.map(c => c.wallMs)),
      maxCombinedCpu: max(coldTicks.map(c => c.combinedCpu)),
      meanWallMs: mean(coldTicks.map(c => c.wallMs)),
      timeline: coldTicks
    },
    steady: {
      ticks: opts.ticks,
      scriptMeanMs: mean(steadyWallMs),
      scriptMaxMs: max(steadyWallMs),
      intentMeanCpu: mean(steadyIntentCpu),
      combinedMeanCpu: mean(steadyWallMs) + mean(steadyIntentCpu),
      msPerOwnedRoom: world.ownedCount > 0 ? mean(steadyWallMs) / world.ownedCount : 0,
      cpuPerOwnedRoom: world.ownedCount > 0 ? (mean(steadyWallMs) + mean(steadyIntentCpu)) / world.ownedCount : 0
    },
    memoryBytes,
    opsCpuBytes,
    simErrors: sim.errors.slice(),
    loopErrors: (opsCpuMem.errors || []).slice(),
    budgetSummary
  };
}

function formatEmpireReport(result) {
  const { world, coldWake, steady, memoryBytes, opsCpuBytes, simErrors, budgetSummary } = result;
  const pctOwned = (world.ownedRatio * 100).toFixed(1);
  const wakeTrail = coldWake.timeline.map(c => `t${c.tick}:${c.plannedRooms}(${c.wallMs.toFixed(0)}ms)`).join(" ");
  const lines = [
    `=== Empire CPU Gym: ${world.ownedCount}/${world.roomCount} rooms owned (${pctOwned}%), ${world.width}x${world.height}, sources=${world.totalSources} ===`,
    `Cold Restart Wake: all ${world.ownedCount} rooms awake in ${coldWake.ticksToAllAwake ?? `>${coldWake.ticksRun}`} ticks ` +
      `(t1=${coldWake.tick1WallMs.toFixed(1)} ms, maxWall=${coldWake.maxWallMs.toFixed(1)} ms, maxCombined=${coldWake.maxCombinedCpu.toFixed(1)} CPU, meanWall=${coldWake.meanWallMs.toFixed(1)} ms)`,
    `  wake progression: ${wakeTrail}`,
    `Steady State (${steady.ticks}t): script=${steady.scriptMeanMs.toFixed(2)} ms/t (${steady.msPerOwnedRoom.toFixed(2)} ms/room)  ` +
      `intents=${steady.intentMeanCpu.toFixed(2)} CPU/t  combined=${steady.combinedMeanCpu.toFixed(2)} CPU/t (${steady.cpuPerOwnedRoom.toFixed(2)} CPU/room)`,
    `Memory: ${(memoryBytes / 1024).toFixed(1)} KB total (Memory.opsCpu=${opsCpuBytes} B)  simErrors=${simErrors.length}`,
    "",
    formatOpCpuBudgetReport(budgetSummary)
  ];
  return lines.join("\n");
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  const res = runEmpireCpuGym(opts);
  if (opts.json) console.log(JSON.stringify(res, null, 2));
  else console.log(formatEmpireReport(res));
  if (res.simErrors.length > 0) process.exit(1);
}

module.exports = { parseArgs, runEmpireCpuGym, formatEmpireReport };
