/**
 * scripts/repro-remote-miner-stall.js — Minimal, fast A/B repro for the remote
 * miner cross-room container-parking stall (`jam=100–177`, `0.00/10.00 e/t`).
 *
 * Root cause isolated:
 *   When the remote room is visible AND the remote source has an adjacent
 *   container AND the miner has 0 CARRY parts, `runSourceMining` calls
 *   `creep.moveTo(park)` directly on the cross-room container instead of
 *   `moveToward(creep, parkPos, 0)`. In FastSim this caches an empty
 *   `_move.path` so the miner stalls next to Spawn1 for its entire lifetime.
 *
 * Usage:
 *   node scripts/repro-remote-miner-stall.js [botFile] [ticks]
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 700);

const openTerrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

function runCase(label, withContainer) {
  const t0 = Date.now();
  const homeObjs = [
    { type: "controller", x: 35, y: 12, owned: true, level: 5, progress: 0 },
    { type: "link", x: 33, y: 12 },
    { type: "spawn", name: "Spawn1", x: 35, y: 25, energy: 300 },
    { type: "storage", x: 35, y: 23, energy: 2000 },
    { type: "source", x: 31, y: 25 },
    { type: "container", x: 32, y: 25, energy: 2000 }
  ];
  const remoteObjs = [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 },
    { type: "source", x: 42, y: 10 }
  ];
  if (withContainer) {
    remoteObjs.push({ type: "container", x: 43, y: 10, energy: 1000 });
  }

  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom("W1N1", openTerrain, homeObjs);
  sim.addRoom("W2N1", openTerrain, remoteObjs);

  const perf = sim.run(TICKS);
  const elapsedMs = Date.now() - t0;

  const remoteSrc = Object.values(sim.roomObjects).find(o => o.type === "source" && o.room === "W2N1");
  const remoteSrcId = remoteSrc ? remoteSrc._id : "";
  const jobPrefix = `mine:src:${remoteSrcId}`;

  const miners = Object.values(sim.roomObjects)
    .filter(o => o.type === "creep" && (sim.memoryData.creeps?.[o.name]?.job || "").startsWith(jobPrefix))
    .map(c => ({
      name: c.name,
      room: c.room,
      x: c.x,
      y: c.y,
      body: c.body.map(b => b.type[0].toUpperCase()).join(""),
      mem: sim.memoryData.creeps?.[c.name] || {}
    }));

  const inRemote = miners.filter(m => m.room === "W2N1").length;
  const arrived = miners.filter(m => m.mem.arrived).length;
  const stuckHome = miners.filter(m => m.room === "W1N1" && m.mem._move && m.mem._move.path === "").length;

  const aH = sim.getEnergyAudit("W1N1");
  const aR = sim.getEnergyAudit("W2N1");
  const sum = sim.roomSummary("W1N1");

  // Pull the latest [RECON] entry for this remote source miner op.
  const recons = sim.consoleLines.filter(l => l.startsWith("[RECON]"));
  let opRecon = "n/a";
  let maxJam = 0;
  for (const line of recons) {
    const part = line.split(" | ").find(p => p.startsWith(jobPrefix));
    if (part) {
      opRecon = part;
      const jm = part.match(/jam=(\d+)/);
      if (jm) maxJam = Math.max(maxJam, Number(jm[1]));
    }
  }

  const status = stuckHome > 0 || (miners.length > 0 && inRemote === 0) ? "STALL" : "OK   ";
  console.log(
    `[${status}] ${label.padEnd(10)} | miners=${miners.length} remote=${inRemote} arr=${arrived} stuckHome=${stuckHome} | ` +
      `harvestR=${aR.harvested} maxJam=${maxJam} | iCPU=${perf.avgIntentCpu.toFixed(2)} | ` +
      `res=${aH.residual + aR.residual} err=${sum.errors} | ${elapsedMs}ms`
  );
  console.log(`   recon: ${opRecon}`);
  if (miners[0]) {
    const m = miners[0];
    console.log(
      `   sample: ${m.name} [${m.body}] @ ${m.room}(${m.x},${m.y}) arr=${Boolean(m.mem.arrived)} _move=${JSON.stringify(m.mem._move || null)}`
    );
  }
}

console.log(`\n=== Remote Miner Stall Min-Repro (${path.basename(BOT_FILE)}, ${TICKS}t) ===`);
runCase("bare", false);
runCase("container", true);
