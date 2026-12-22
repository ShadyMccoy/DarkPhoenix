/**
 * scripts/repro-link-relay.js — Minimal repro comparing two converging remote
 * sources WITH vs WITHOUT a free-standing mid-path relay link near the border exit.
 *
 * Usage:
 *   node scripts/repro-link-relay.js [botFile] [ticks]
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 3000);

const openTerrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

function runCase(withRelay) {
  const homeObjs = [
    { type: "controller", x: 35, y: 12, owned: true, level: 5, progress: 0 },
    { type: "link", x: 33, y: 12 }, // controllerLink on east side
    { type: "spawn", name: "Spawn1", x: 35, y: 25, energy: 300 },
    { type: "storage", x: 35, y: 23, energy: 2000 }, // standing storage so planner focuses on steady-state relay
    { type: "source", x: 31, y: 25 },
    { type: "container", x: 32, y: 25, energy: 2000 }
  ];
  if (withRelay) {
    // Free-standing mid-path relay link right inside the West exit toward W2N1!
    homeObjs.push({ type: "link", x: 4, y: 12 });
  }
  let placed = 0;
  for (let r = 2; r <= 8 && placed < 30; r++) {
    for (let x = 35 - r; x <= 35 + r && placed < 30; x++) {
      for (let y = 25 - r; y <= 25 + r && placed < 30; y++) {
        if (Math.max(Math.abs(x - 35), Math.abs(y - 25)) !== r || (x + y) % 2 !== 0) continue;
        if (x <= 1 || x >= 48 || y <= 1 || y >= 48) continue;
        if (homeObjs.some(o => o.x === x && o.y === y)) continue;
        homeObjs.push({ type: "extension", x, y, energy: 50 });
        placed++;
      }
    }
  }
  const remoteObjs = [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 },
    { type: "source", x: 42, y: 10 },
    { type: "container", x: 43, y: 10, energy: 1000 },
    { type: "source", x: 42, y: 18 },
    { type: "container", x: 43, y: 18, energy: 1000 }
  ];

  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom("W1N1", openTerrain, homeObjs);
  sim.addRoom("W2N1", openTerrain, remoteObjs);
  const perf = sim.run(TICKS);
  const aH = sim.getEnergyAudit("W1N1");
  const aR = sim.getEnergyAudit("W2N1");
  const sum = sim.roomSummary("W1N1");
  const label = withRelay ? "WITH relay" : "NO relay  ";
  console.log(
    `[repro-link-relay] ${label} | CP=${aH.upgraded} (${(aH.upgraded / TICKS).toFixed(2)} cp/t) | ` +
      `linkSent=${aH.linkSent} (${aH.linkShots} shots) | tax=${aH.linkTax} | ` +
      `dec=${aH.pileDecay + aR.pileDecay} | iCPU=${perf.avgIntentCpu.toFixed(2)} | ` +
      `res=${aH.residual + aR.residual} | err=${sum.errors}`
  );
  const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
  const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0];
  if (lastPlan) console.log(`  ${lastPlan}`);
  if (lastRecon) console.log(`  ${lastRecon}`);
}

runCase(false);
runCase(true);
