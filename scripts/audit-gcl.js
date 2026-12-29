/**
 * Phase 2 Multi-Room / Global-GCL Harness (Layers 2, 3, and 4).
 *
 * Assumes veteran account starting GCL (default --gcl 30) so room count is uncapped and
 * exponential branching, bootstrapping, terminal routing, and coordination drive Global ΔGCL.
 *
 * Modes:
 *   npm run audit:gcl                     Layer 3: both 3x3-gcl-open (60k) and 3x3-gcl-rcl8 (40k)
 *   npm run board:gcl                     Layer 2: fast 3-draw parallel multi-room board
 *   npm run research:empire               Layer 4: long horizon (100k+) run with snapshots + JSONL log
 *
 * Options:
 *   --track open|rcl8|all   Select Layer 3 track(s) (default all)
 *   --board                 Run Layer 2 multi-draw parallel board
 *   --long                  With --board: 20,000 ticks a cell. Net/t charges for energy taken from banks but gives
 *                           none for energy put in, so judge pooling on this longer one.
 *   --research              Run Layer 4 long research / telescope run
 *   --world 3x3|5x5         World for --research (default 3x3)
 *   --start open|rcl8       Starting state for --research (default open)
 *   --gcl <n>               Starting GCL level (default 30)
 *   --ticks <n>             Override tick horizon (applies to selected track/board/research)
 *   --open-ticks <n>        Override 3x3-gcl-open horizon (default 60000; board default 10000)
 *   --rcl8-ticks <n>        Override 3x3-gcl-rcl8 horizon (default 40000; board default 5000)
 *   --multi-ticks <n>       Override multi-high-expand board horizon (default 3500)
 *   --draws <n>             Draws per cell in --board mode (default 3)
 *   --cells <list>          Comma-separated board cells (open-sprint,rcl8-expand,multi-high-expand)
 *   --snapshot-every <n>    Snapshot cadence for Layer 3 / Layer 4 (default 5000, 0 disables).
 *                           scripts/drill-gcl.js starts from one.
 *   --window <n>            Telemetry window size for --research JSONL (default 2000)
 *   --cpu-price <n>         Shadow price of 1 intentCpu in e-eq (default 3.0)
 *   --compare <json>        Compare --board output against a baseline board json
 *   --version <tag>         Override output version tag
 *   -h, --help              Show usage
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync, execFile } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3v2, MAX_HARVEST_ET } = require("../test/sim/world3x3v2");
const { add5x5, MAX_HARVEST_5X5_ET } = require("../test/sim/world5x5");
const { makeClusterTerrain, makeOwnedRoomObjects, makeUnownedRoomObjects } = require("../test/sim/expandGyms");
const {
  DEFAULT_CPU_PRICE,
  ownedRoomsOf,
  colonyBankEnergyOf,
  colonyNonEnergyStockOf,
  resourceCredit,
  colonyNetGcl,
  colonyGclSensitivity
} = require("../test/sim/profit");

const DEFAULT_GCL_LEVEL = 30;
const DEFAULT_OPEN_TICKS = 60000;
const DEFAULT_RCL8_TICKS = 40000;
const DEFAULT_BOARD_OPEN_TICKS = 10000;
const DEFAULT_BOARD_RCL8_TICKS = 5000;
const DEFAULT_BOARD_MULTI_TICKS = 3500;
const LONG_BOARD_TICKS = 20000;
const DEFAULT_RESEARCH_TICKS = 100000;
const RCL8_FIXTURE = path.resolve(__dirname, "../test/fixtures/remodel/3x3v2-rcl8-ss.json");
const RECORDS_DIR = path.resolve(__dirname, "../records");

function getVersion() {
  const git = cmd => execSync(`git ${cmd}`).toString().trim();
  return git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
}

function getBotGcl(sim) {
  return (sim.users && sim.users.bot && sim.users.bot.gcl) || (sim.user && sim.user.gcl) || 0;
}

/** Deterministic draw jitter across all owned rooms: emptied extensions, spawn energy and creep ages. */
function applyColonyJitter(sim, drawIndex) {
  if (drawIndex <= 0) return;
  const shift = drawIndex * 19;
  const emptied = {};
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "spawn" && o.user === "bot" && o.store && o.store.energy > 0) {
      o.store.energy = Math.max(0, o.store.energy - drawIndex * 15);
    } else if (o.type === "extension" && o.user === "bot" && o.store && o.store.energy > 0) {
      emptied[o.room] = (emptied[o.room] || 0) + 1;
      if (emptied[o.room] <= drawIndex * 3) o.store.energy = 0;
    } else if (o.type === "creep" && typeof o.ageTime === "number") {
      o.ageTime = Math.max(sim.gameTime + 20, o.ageTime - (shift % 45));
    }
  }
}

/** Build the 3x RCL8 + unowned 2-source cluster used in board cell `multi-high-expand`. */
function buildMultiHighExpandSim({ botPath, gclLevel }) {
  const sim = new FastSim({ botFile: botPath, gclLevel, logConsole: false, audit: true });
  const rooms = ["W1N1", "W0N1", "W2N2", "W1N2", "W0N2"];
  sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 250000, terminal: true, terminalEnergy: 80000 }));
  sim.addRoom("W0N1", makeClusterTerrain("W0N1", rooms), makeOwnedRoomObjects("W0N1", { rcl: 8, storageEnergy: 250000, terminal: true, terminalEnergy: 80000 }));
  sim.addRoom("W2N2", makeClusterTerrain("W2N2", rooms), makeOwnedRoomObjects("W2N2", { rcl: 8, storageEnergy: 250000, terminal: true, terminalEnergy: 80000 }));
  sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeUnownedRoomObjects());
  sim.addRoom("W0N2", makeClusterTerrain("W0N2", rooms), makeUnownedRoomObjects({ sources: [[25, 25]] }));
  return { sim, maxHarvestEt: 90 };
}

function buildTrackSim({ track, world = "3x3", botPath, gclLevel }) {
  if (track === "rcl8") {
    const sim = FastSim.loadSnapshot(RCL8_FIXTURE, { botFile: botPath, gclLevel, logConsole: false, audit: true });
    return { sim, maxHarvestEt: MAX_HARVEST_ET, startLabel: "3x3v2-rcl8-ss" };
  }
  const sim = new FastSim({ botFile: botPath, gclLevel, logConsole: false, audit: true });
  if (world === "5x5") {
    add5x5(sim);
    return { sim, maxHarvestEt: MAX_HARVEST_5X5_ET, startLabel: "5x5-open" };
  }
  add3x3v2(sim);
  return { sim, maxHarvestEt: MAX_HARVEST_ET, startLabel: "3x3v2-open" };
}

/**
 * Pure summary helper for a colony GCL run (unit-tested in audit-gcl.test.ts).
 */
function summarizeGclRun({
  bench,
  version,
  date,
  ticks,
  gclLevelStart,
  maxHarvestEt,
  gclDelta,
  mineralCredit = 0,
  intentCpu,
  harvestedTotal,
  builtTotal,
  rotTotal,
  terminalSentEnergy = 0,
  terminalTax = 0,
  terminalSends = 0,
  reverseSends = 0,
  bankStart = 0,
  bankEnd = 0,
  wallMsTotal = 0,
  errors = 0,
  ownedEnd = [],
  milestones = {},
  checkpoints = [],
  cpuPrice = DEFAULT_CPU_PRICE
}) {
  const denom = Math.max(1, ticks);
  const bankDelta = bankEnd - bankStart;
  const netGcl = Math.round(colonyNetGcl({ gclDelta, built: builtTotal, mineralCredit, bankDelta, intentCpu, cpuPrice }));
  const sens = colonyGclSensitivity({ gclDelta, built: builtTotal, mineralCredit, bankDelta, intentCpu, ticks });
  const harvestEt = harvestedTotal / denom;
  const gclPerTick = gclDelta / denom;
  const intentCpuPerTick = intentCpu / denom;

  return {
    type: "gcl",
    bench,
    version,
    date,
    ticks,
    gclLevelStart,
    cpuPrice,
    maxHarvestEt,
    score: Math.round(gclDelta),
    horizons: Object.fromEntries(checkpoints.filter(c => c.tick % 20000 === 0).map(c => [c.tick / 1000, c.gclDelta])),
    gclDelta: Math.round(gclDelta),
    gclPerTick: Number(gclPerTick.toFixed(2)),
    mineralCredit: Math.round(mineralCredit),
    intentCpuTotal: Number(intentCpu.toFixed(1)),
    intentCpuPerTick: Number(intentCpuPerTick.toFixed(2)),
    gclPerIntentCpu: intentCpu > 0 ? Number((gclDelta / intentCpu).toFixed(2)) : 0,
    netGcl,
    netGclPerTick: Number((netGcl / denom).toFixed(2)),
    byCpuPriceTotal: sens.total,
    byCpuPricePerTick: sens.perTick,
    harvestEt: Number(harvestEt.toFixed(2)),
    harvestPctCeil: maxHarvestEt > 0 ? Number(((100 * harvestEt) / maxHarvestEt).toFixed(1)) : 0,
    builtTotal: Math.round(builtTotal),
    rotPerTick: Number((rotTotal / denom).toFixed(2)),
    terminalSends,
    terminalSentEnergy: Math.round(terminalSentEnergy),
    terminalTax: Math.round(terminalTax),
    terminalTaxPerTick: Number((terminalTax / denom).toFixed(2)),
    reverseSends,
    bankStart: Math.round(bankStart),
    bankEnd: Math.round(bankEnd),
    bufDelta: Math.round(bankEnd - bankStart),
    ownedRoomsEnd: ownedEnd.length,
    totalSpawnsEnd: ownedEnd.reduce((s, r) => s + r.spawns, 0),
    terminalsEnd: ownedEnd.filter(r => r.hasTerminal).length,
    rclsEnd: ownedEnd.map(r => `${r.room}:R${r.level}`).join(","),
    wallMsPerTick: Number((wallMsTotal / denom).toFixed(2)),
    errors,
    milestones,
    checkpoints
  };
}

function runColonySim(
  sim,
  {
    bench,
    version,
    ticks,
    gclLevelStart,
    maxHarvestEt,
    cpuPrice = DEFAULT_CPU_PRICE,
    checkpointStep = 10000,
    snapshotEvery = 0,
    snapshotPrefix = null,
    jsonlFile = null,
    windowSize = 2000,
    quiet = false
  }
) {
  sim.resetAudit();
  const rooms = Object.keys(sim.rooms);
  const gclStart = getBotGcl(sim);
  const intentStart = sim.intentCpuTotal || 0;
  const bankStart = colonyBankEnergyOf(sim.roomObjects);
  const stockStart = colonyNonEnergyStockOf(sim.roomObjects);
  const errStart = sim.errors.length;

  let terminalSends = 0;
  let terminalSentEnergy = 0;
  let terminalTax = 0;
  let reverseSends = 0;
  const seenPairs = new Set();
  const prevOnTerminalSend = sim.onTerminalSend;
  sim.onTerminalSend = ev => {
    terminalSends += 1;
    terminalTax += ev.cost || 0;
    if (ev.resourceType === "energy") terminalSentEnergy += ev.amount || 0;
    const fwd = `${ev.from}->${ev.to}`;
    const rev = `${ev.to}->${ev.from}`;
    if (seenPairs.has(rev)) reverseSends += 1;
    seenPairs.add(fwd);
    if (prevOnTerminalSend) prevOnTerminalSend(ev);
  };

  const milestones = {
    tRoom2: null,
    tSpawn2: null,
    tRoom3: null,
    tRoom5: null,
    tTerm1: null,
    tTerm2: null,
    t50pctHarv: null,
    t80pctHarv: null,
    t1mGcl: null,
    t5mGcl: null
  };
  const checkpoints = [];
  const t0 = Date.now();
  let wallMsTotal = 0;

  let winGclPrev = gclStart;
  let winIntentPrev = intentStart;
  let winHarvPrev = 0;
  let winBuiltPrev = 0;
  let winRotPrev = 0;
  let winTermSentPrev = 0;
  let winTermTaxPrev = 0;
  let winWallPrev = 0;

  const readAuditTotals = () => {
    let harvested = 0;
    let built = 0;
    let rot = 0;
    for (const r of rooms) {
      const a = sim.getEnergyAudit(r);
      harvested += a.harvested || 0;
      built += a.built || 0;
      rot += a.pileDecay || 0;
    }
    return { harvested, built, rot };
  };

  for (let i = 1; i <= ticks; i++) {
    const res = sim.tick();
    wallMsTotal += (res && res.wallMs) || 0;

    if (i % 100 === 0 || i === ticks) {
      const owned = ownedRoomsOf(sim.roomObjects);
      const totalSpawns = owned.reduce((s, r) => s + r.spawns, 0);
      const terms = owned.filter(r => r.hasTerminal).length;
      const gclNow = getBotGcl(sim) - gclStart;
      if (milestones.tRoom2 === null && owned.length >= 2) milestones.tRoom2 = i;
      if (milestones.tSpawn2 === null && totalSpawns >= 2 && owned.length >= 2) milestones.tSpawn2 = i;
      if (milestones.tRoom3 === null && owned.length >= 3) milestones.tRoom3 = i;
      if (milestones.tRoom5 === null && owned.length >= 5) milestones.tRoom5 = i;
      if (milestones.tTerm1 === null && terms >= 1) milestones.tTerm1 = i;
      if (milestones.tTerm2 === null && terms >= 2) milestones.tTerm2 = i;
      if (milestones.t1mGcl === null && gclNow >= 1e6) milestones.t1mGcl = i;
      if (milestones.t5mGcl === null && gclNow >= 5e6) milestones.t5mGcl = i;
    }

    if (windowSize > 0 && (i % windowSize === 0 || i === ticks)) {
      const span = i % windowSize === 0 ? windowSize : i % windowSize;
      const totals = readAuditTotals();
      const gclNow = getBotGcl(sim);
      const intentNow = sim.intentCpuTotal || 0;
      const wHarvEt = (totals.harvested - winHarvPrev) / span;
      if (milestones.t50pctHarv === null && wHarvEt >= 0.5 * maxHarvestEt) milestones.t50pctHarv = i;
      if (milestones.t80pctHarv === null && wHarvEt >= 0.8 * maxHarvestEt) milestones.t80pctHarv = i;

      if (jsonlFile) {
        const owned = ownedRoomsOf(sim.roomObjects);
        const wGcl = gclNow - winGclPrev;
        const wBuilt = totals.built - winBuiltPrev;
        const wIntent = intentNow - winIntentPrev;
        const wNet = colonyNetGcl({ gclDelta: wGcl, built: wBuilt, intentCpu: wIntent, cpuPrice });
        fs.appendFileSync(
          jsonlFile,
          JSON.stringify({
            type: "window",
            tick: i,
            span,
            gclCum: gclNow - gclStart,
            gclRate: Number((wGcl / span).toFixed(2)),
            builtRate: Number((wBuilt / span).toFixed(2)),
            netRate: Number((wNet / span).toFixed(2)),
            iCpuRate: Number((wIntent / span).toFixed(2)),
            harvestEt: Number(wHarvEt.toFixed(2)),
            rotEt: Number(((totals.rot - winRotPrev) / span).toFixed(2)),
            ownedRooms: owned.length,
            spawns: owned.reduce((s, r) => s + r.spawns, 0),
            terminals: owned.filter(r => r.hasTerminal).length,
            rcls: owned.map(r => `${r.room}:R${r.level}`).join(","),
            termSent: terminalSentEnergy - winTermSentPrev,
            termTax: terminalTax - winTermTaxPrev,
            reverseSends,
            wallMs: Number(((wallMsTotal - winWallPrev) / span).toFixed(2)),
            errors: sim.errors.length - errStart
          }) + "\n"
        );
      }

      winGclPrev = gclNow;
      winIntentPrev = intentNow;
      winHarvPrev = totals.harvested;
      winBuiltPrev = totals.built;
      winRotPrev = totals.rot;
      winTermSentPrev = terminalSentEnergy;
      winTermTaxPrev = terminalTax;
      winWallPrev = wallMsTotal;
    }

    if (checkpointStep > 0 && (i % checkpointStep === 0 || i === ticks)) {
      const totals = readAuditTotals();
      const gclNow = getBotGcl(sim) - gclStart;
      const intentNow = (sim.intentCpuTotal || 0) - intentStart;
      const owned = ownedRoomsOf(sim.roomObjects);
      const netNow = Math.round(colonyNetGcl({ gclDelta: gclNow, built: totals.built, intentCpu: intentNow, cpuPrice }));
      checkpoints.push({
        tick: i,
        gclDelta: Math.round(gclNow),
        netGcl: netNow,
        gclPerTick: Number((gclNow / i).toFixed(2)),
        intentCpuPerTick: Number((intentNow / i).toFixed(2)),
        harvestEt: Number((totals.harvested / i).toFixed(2)),
        rotEt: Number((totals.rot / i).toFixed(2)),
        ownedRooms: owned.length,
        spawns: owned.reduce((s, r) => s + r.spawns, 0),
        terminals: owned.filter(r => r.hasTerminal).length,
        rcls: owned.map(r => `${r.room}:R${r.level}`).join(",")
      });
      if (!quiet) {
        const dt = (Date.now() - t0) / 1000;
        console.log(
          `  [${bench}] t=${i}/${ticks} (${dt.toFixed(0)}s, ${(i / Math.max(dt, 0.001)).toFixed(1)} t/s) ` +
            `ΔGCL=${Math.round(gclNow).toLocaleString()} (${(gclNow / i).toFixed(1)}/t) ` +
            `Net@${cpuPrice}=${netNow.toLocaleString()} iCPU=${(intentNow / i).toFixed(2)}/t ` +
            `rooms=${owned.length} sp=${owned.reduce((s, r) => s + r.spawns, 0)} rcls=[${owned.map(r => r.level).join(",")}]`
        );
      }
    }

    if (snapshotEvery > 0 && snapshotPrefix && (i % snapshotEvery === 0 || i === ticks)) {
      const snapFile = `${snapshotPrefix}-t${i}.json`;
      sim.saveSnapshot(snapFile);
    }
  }

  const totals = readAuditTotals();
  const gclDelta = getBotGcl(sim) - gclStart;
  const intentCpu = (sim.intentCpuTotal || 0) - intentStart;
  const bankEnd = colonyBankEnergyOf(sim.roomObjects);
  const stockEnd = colonyNonEnergyStockOf(sim.roomObjects);
  const mineralCredit = resourceCredit(stockStart, stockEnd);
  const ownedEnd = ownedRoomsOf(sim.roomObjects);
  const date = new Date().toISOString().slice(0, 10);

  return summarizeGclRun({
    bench,
    version,
    date,
    ticks,
    gclLevelStart,
    maxHarvestEt,
    gclDelta,
    mineralCredit,
    intentCpu,
    harvestedTotal: totals.harvested,
    builtTotal: totals.built,
    rotTotal: totals.rot,
    terminalSentEnergy,
    terminalTax,
    terminalSends,
    reverseSends,
    bankStart,
    bankEnd,
    wallMsTotal,
    errors: sim.errors.length - errStart,
    ownedEnd,
    milestones,
    checkpoints,
    cpuPrice
  });
}

function writeTrackReport(payload) {
  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const baseName = `gcl-${payload.bench.replace(/^3x3-gcl-/, "")}-${payload.version}`;
  const jsonFile = path.join(RECORDS_DIR, `${baseName}.json`);
  const mdFile = path.join(RECORDS_DIR, `${baseName}.md`);
  fs.writeFileSync(jsonFile, JSON.stringify(payload, null, 2) + "\n");

  const m = payload.milestones || {};
  const fmtM = v => `${(v / 1e6).toFixed(2)}M`;
  const md = [
    `# ${payload.bench} Colony GCL Audit (${payload.version})`,
    "",
    `- Start: GCL ${payload.gclLevelStart} | Horizon: **${payload.ticks.toLocaleString()}t** | Max Harvest: ${payload.maxHarvestEt} e/t`,
    `- Global ΔGCL: **${fmtM(payload.gclDelta)}** (${payload.gclPerTick}/t) | CPU-Net (@${payload.cpuPrice}): **${fmtM(payload.netGcl)}** (${payload.netGclPerTick}/t)`,
    `- CPU Sensitivity (total): \`@0: ${fmtM(payload.byCpuPriceTotal[0])} | @3: ${fmtM(payload.byCpuPriceTotal[3])} | @6: ${fmtM(payload.byCpuPriceTotal[6])}\` | iCPU: ${payload.intentCpuPerTick}/t | ΔGCL/iCPU: ${payload.gclPerIntentCpu}`,
    `- Final Colony: **${payload.ownedRoomsEnd} rooms**, **${payload.totalSpawnsEnd} spawns**, **${payload.terminalsEnd} terminals** (\`${payload.rclsEnd}\`)`,
    `- Harvest: ${payload.harvestEt}/t (${payload.harvestPctCeil}%) | Rot: ${payload.rotPerTick}/t | TermSent: ${payload.terminalSentEnergy.toLocaleString()}e (tax ${payload.terminalTax.toLocaleString()}e, pong=${payload.reverseSends}) | Wall: ${payload.wallMsPerTick}ms/t | Err: ${payload.errors}`,
    `- Milestones: room2=${m.tRoom2 ?? "—"}, spawn2=${m.tSpawn2 ?? "—"}, room3=${m.tRoom3 ?? "—"}, room5=${m.tRoom5 ?? "—"}, term1=${m.tTerm1 ?? "—"}, 50%harv=${m.t50pctHarv ?? "—"}, 80%harv=${m.t80pctHarv ?? "—"}, 1M=${m.t1mGcl ?? "—"}, 5M=${m.t5mGcl ?? "—"}`,
    "",
    "| Tick | ΔGCL | Net ΔGCL | ΔGCL/t | iCPU/t | Harv/t | Rot/t | Rooms | Spawns | RCLs |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ...(payload.checkpoints || []).map(
      c =>
        `| ${c.tick.toLocaleString()} | ${c.gclDelta.toLocaleString()} | ${c.netGcl.toLocaleString()} | ${c.gclPerTick.toFixed(1)} | ${c.intentCpuPerTick.toFixed(2)} | ${c.harvestEt.toFixed(1)} | ${c.rotEt.toFixed(1)} | ${c.ownedRooms} | ${c.spawns} | \`${c.rcls}\` |`
    ),
    ""
  ].join("\n");
  fs.writeFileSync(mdFile, md);
  return { jsonFile, mdFile };
}

function runBoardWorker({ botPath, cell, draw, ticks, gclLevel, cpuPrice }) {
  let sim;
  let maxHarvestEt;
  if (cell === "open-sprint") {
    ({ sim, maxHarvestEt } = buildTrackSim({ track: "open", world: "3x3", botPath, gclLevel }));
  } else if (cell === "rcl8-expand") {
    ({ sim, maxHarvestEt } = buildTrackSim({ track: "rcl8", world: "3x3", botPath, gclLevel }));
  } else if (cell === "multi-high-expand") {
    ({ sim, maxHarvestEt } = buildMultiHighExpandSim({ botPath, gclLevel }));
  } else {
    throw new Error(`Unknown board cell: ${cell}`);
  }
  applyColonyJitter(sim, draw);
  const res = runColonySim(sim, {
    bench: cell,
    version: "board",
    ticks,
    gclLevelStart: gclLevel,
    maxHarvestEt,
    cpuPrice,
    checkpointStep: 0,
    windowSize: 0,
    quiet: true
  });
  return { cell, draw, ...res };
}

async function runBoard({ botPath, version, cells, draws, cellTicks, gclLevel, cpuPrice, comparePath }) {
  const jobs = [];
  for (const cell of cells) {
    for (let draw = 0; draw < draws; draw++) {
      jobs.push({ cell, draw, ticks: cellTicks[cell] });
    }
  }
  const t0 = Date.now();
  const queue = [...jobs];
  const results = [];
  const concurrency = Math.min(4, jobs.length || 1);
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
          job.cell,
          String(job.draw),
          String(job.ticks),
          String(gclLevel),
          String(cpuPrice)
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

  const byCell = {};
  for (const cell of cells) {
    const rows = results.filter(r => r.cell === cell).sort((a, b) => a.draw - b.draw);
    byCell[cell] = {
      cell,
      ticks: cellTicks[cell],
      draws: rows,
      netGclMean: Math.round(mean(rows, r => r.netGcl)),
      netGclSpread: Math.round(spread(rows, r => r.netGcl)),
      netRateMean: Number(mean(rows, r => r.netGclPerTick).toFixed(2)),
      netRateSpread: Number(spread(rows, r => r.netGclPerTick).toFixed(2)),
      gclRateMean: Number(mean(rows, r => r.gclPerTick).toFixed(2)),
      gclRateSpread: Number(spread(rows, r => r.gclPerTick).toFixed(2)),
      intentCpuMean: Number(mean(rows, r => r.intentCpuPerTick).toFixed(2)),
      roomsMean: Number(mean(rows, r => r.ownedRoomsEnd).toFixed(1)),
      spawnsMean: Number(mean(rows, r => r.totalSpawnsEnd).toFixed(1)),
      rotMean: Number(mean(rows, r => r.rotPerTick).toFixed(2)),
      bankRateMean: Number(mean(rows, r => r.bufDelta / Math.max(1, r.ticks)).toFixed(2)),
      termTaxMean: Number(mean(rows, r => r.terminalTaxPerTick).toFixed(2)),
      reverseSends: rows.reduce((s, r) => s + r.reverseSends, 0),
      wallMsMean: Number(mean(rows, r => r.wallMsPerTick).toFixed(2)),
      errors: rows.reduce((s, r) => s + r.errors, 0)
    };
  }

  const base = comparePath ? JSON.parse(fs.readFileSync(comparePath, "utf8")) : null;
  console.log(`\nGCL Multi-Room Board (${version}, ${draws} draws, GCL=${gclLevel}, P_cpu=${cpuPrice}, ${elapsedSec}s wall)`);
  console.log(
    "Cell              | Ticks | Net/t (±spr)     | GCL/t (±spr)     | iCPU/t | Rms/Sp | Rot/t | Bank/t  | Tax/t | Pong | Wall  | Err" +
      (base ? " | Delta Net/t (DrawsUp)" : "")
  );
  for (const cell of cells) {
    const r = byCell[cell];
    let cmp = "";
    if (base && base.byCell && base.byCell[cell]) {
      const b = base.byCell[cell];
      const d = r.netRateMean - b.netRateMean;
      const up = r.draws.filter((x, i) => b.draws[i] && x.netGclPerTick > b.draws[i].netGclPerTick).length;
      cmp = ` | ${d >= 0 ? "+" : ""}${d.toFixed(2)} (${up}/${r.draws.length} up)`;
    }
    console.log(
      `${cell.padEnd(17)} | ${String(r.ticks).padStart(5)} | ${r.netRateMean.toFixed(2).padStart(6)} (±${r.netRateSpread.toFixed(2).padEnd(5)}) | ` +
        `${r.gclRateMean.toFixed(2).padStart(6)} (±${r.gclRateSpread.toFixed(2).padEnd(5)}) | ${r.intentCpuMean.toFixed(2).padStart(6)} | ` +
        `${r.roomsMean.toFixed(1)}/${r.spawnsMean.toFixed(1).padEnd(3)} | ${r.rotMean.toFixed(2).padStart(5)} | ` +
        `${r.bankRateMean.toFixed(1).padStart(7)} | ${r.termTaxMean.toFixed(2).padStart(5)} | ` +
        `${String(r.reverseSends).padStart(4)} | ${r.wallMsMean.toFixed(2).padStart(5)} | ${String(r.errors).padStart(3)}${cmp}`
    );
  }

  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const outFile = path.join(RECORDS_DIR, `gcl-board-${version}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ version, gclLevel, draws, cellTicks, cpuPrice, elapsedSec, byCell }, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), outFile)}`);
}

function runResearch({ botPath, version, world, start, ticks, gclLevel, cpuPrice, snapshotEvery, windowSize }) {
  const { sim, maxHarvestEt, startLabel } = buildTrackSim({ track: start, world, botPath, gclLevel });
  const bench = `research-${world}-${start}`;
  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const jsonlFile = path.join(RECORDS_DIR, `${bench}-${version}.jsonl`);
  const snapPrefix = snapshotEvery > 0 ? path.join(RECORDS_DIR, `${bench}-${version}`) : null;
  const meta = { type: "meta", bench, startLabel, world, start, version, ticks, gclLevel, cpuPrice, maxHarvestEt };
  fs.writeFileSync(jsonlFile, JSON.stringify(meta) + "\n");

  console.log(`\n=== Layer 4 Research Run: ${bench} (${version}, ${ticks.toLocaleString()}t, GCL=${gclLevel}, P_cpu=${cpuPrice}) ===`);
  const summary = runColonySim(sim, {
    bench,
    version,
    ticks,
    gclLevelStart: gclLevel,
    maxHarvestEt,
    cpuPrice,
    checkpointStep: Math.min(10000, Math.max(2000, Math.floor(ticks / 5))),
    snapshotEvery,
    snapshotPrefix: snapPrefix,
    jsonlFile,
    windowSize
  });
  fs.appendFileSync(jsonlFile, JSON.stringify({ type: "summary", ...summary }) + "\n");

  const summaryFile = path.join(RECORDS_DIR, `${bench}-${version}.json`);
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), jsonlFile)}`);
  console.log(`wrote ${path.relative(process.cwd(), summaryFile)}`);
}

function main() {
  const args = process.argv.slice(2);
  let botArg = null;
  let track = "all";
  let boardMode = false;
  let longBoard = false;
  let boardOne = null;
  let researchMode = false;
  let world = "3x3";
  let start = "open";
  let gclLevel = DEFAULT_GCL_LEVEL;
  let ticksOverride = null;
  let openTicks = null;
  let rcl8Ticks = null;
  let multiTicks = DEFAULT_BOARD_MULTI_TICKS;
  let draws = 3;
  let cells = ["open-sprint", "rcl8-expand", "multi-high-expand"];
  let snapshotEvery = 5000;
  let windowSize = 2000;
  let cpuPrice = DEFAULT_CPU_PRICE;
  let comparePath = null;
  let versionArg = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node scripts/audit-gcl.js [bot] [--track open|rcl8|all] [--board [--long]] [--research] [--world 3x3|5x5] [--start open|rcl8] [--gcl 30] [--ticks N] [--draws N] [--cells list] [--snapshot-every N] [--cpu-price 3] [--compare json] [--version tag]"
      );
      return;
    } else if (a === "--track") track = args[++i];
    else if (a === "--board") boardMode = true;
    else if (a === "--long") longBoard = true;
    else if (a === "--research") researchMode = true;
    else if (a === "--world") world = args[++i];
    else if (a === "--start") start = args[++i];
    else if (a === "--gcl") gclLevel = Number(args[++i]);
    else if (a === "--ticks") ticksOverride = Number(args[++i]);
    else if (a === "--open-ticks") openTicks = Number(args[++i]);
    else if (a === "--rcl8-ticks") rcl8Ticks = Number(args[++i]);
    else if (a === "--multi-ticks") multiTicks = Number(args[++i]);
    else if (a === "--draws") draws = Number(args[++i]);
    else if (a === "--cells") cells = args[++i].split(",").filter(Boolean);
    else if (a === "--snapshot-every") snapshotEvery = Number(args[++i]);
    else if (a === "--window") windowSize = Number(args[++i]);
    else if (a === "--cpu-price") cpuPrice = Number(args[++i]);
    else if (a === "--compare") comparePath = path.resolve(args[++i]);
    else if (a === "--version") versionArg = args[++i];
    else if (a === "--board-one") {
      boardOne = {
        cell: args[++i],
        draw: Number(args[++i]),
        ticks: Number(args[++i]),
        gclLevel: Number(args[++i]),
        cpuPrice: Number(args[++i])
      };
    } else if (!a.startsWith("--") && !botArg) botArg = a;
  }

  const botPath = path.resolve(botArg || path.resolve(__dirname, "../dist/ops-main.js"));
  if (boardOne) {
    console.log(JSON.stringify(runBoardWorker({ botPath, ...boardOne })));
    return;
  }

  require("./stale-bundle")(botPath);
  const version = versionArg || getVersion();

  if (boardMode && longBoard) {
    ticksOverride = ticksOverride || LONG_BOARD_TICKS;
    multiTicks = ticksOverride;
  }
  if (boardMode) {
    const cellTicks = {
      "open-sprint": openTicks || ticksOverride || DEFAULT_BOARD_OPEN_TICKS,
      "rcl8-expand": rcl8Ticks || ticksOverride || DEFAULT_BOARD_RCL8_TICKS,
      "multi-high-expand": multiTicks || ticksOverride || DEFAULT_BOARD_MULTI_TICKS
    };
    runBoard({ botPath, version, cells, draws, cellTicks, gclLevel, cpuPrice, comparePath }).catch(err => {
      console.error(err);
      process.exit(1);
    });
    return;
  }

  if (researchMode) {
    runResearch({
      botPath,
      version,
      world,
      start,
      ticks: ticksOverride || DEFAULT_RESEARCH_TICKS,
      gclLevel,
      cpuPrice,
      snapshotEvery,
      windowSize
    });
    return;
  }

  const tracks = track === "all" ? ["open", "rcl8"] : [track];
  for (const tr of tracks) {
    const bench = tr === "rcl8" ? "3x3-gcl-rcl8" : "3x3-gcl-open";
    const ticks =
      tr === "rcl8"
        ? rcl8Ticks || ticksOverride || DEFAULT_RCL8_TICKS
        : openTicks || ticksOverride || DEFAULT_OPEN_TICKS;
    const { sim, maxHarvestEt } = buildTrackSim({ track: tr, world: "3x3", botPath, gclLevel });
    console.log(`\n=== Layer 3 Champion Track: ${bench} (${version}, ${ticks.toLocaleString()}t, GCL=${gclLevel}, P_cpu=${cpuPrice}) ===`);
    const snapPrefix = snapshotEvery > 0 ? path.join(RECORDS_DIR, `gcl-${tr}-${version}`) : null;
    const payload = runColonySim(sim, {
      bench,
      version,
      ticks,
      gclLevelStart: gclLevel,
      maxHarvestEt,
      cpuPrice,
      checkpointStep: Math.min(10000, Math.max(1000, Math.floor(ticks / 4))),
      snapshotEvery,
      snapshotPrefix: snapPrefix,
      windowSize: Math.min(2000, ticks)
    });
    const { jsonFile, mdFile } = writeTrackReport(payload);
    console.log(
      `Summary ${bench}: ΔGCL=${(payload.gclDelta / 1e6).toFixed(2)}M (${payload.gclPerTick}/t) | ` +
        `Net@${cpuPrice}=${(payload.netGcl / 1e6).toFixed(2)}M (${payload.netGclPerTick}/t) | ` +
        `iCPU=${payload.intentCpuPerTick}/t | rooms=${payload.ownedRoomsEnd} sp=${payload.totalSpawnsEnd}`
    );
    console.log(`wrote ${path.relative(process.cwd(), mdFile)}`);
    console.log(`wrote ${path.relative(process.cwd(), jsonFile)}`);
  }
}

module.exports = {
  DEFAULT_GCL_LEVEL,
  summarizeGclRun,
  applyColonyJitter,
  buildMultiHighExpandSim,
  buildTrackSim,
  runColonySim
};

if (require.main === module) main();
