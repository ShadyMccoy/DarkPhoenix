/**
 * scripts/bench-early-rcl.js — Fast 4-world cold-start / early-RCL harness.
 *
 * Runs 4 diverse cold worlds (1000t and 2500t checkpoints) with closed
 * 0-residual energy audits in ~15 seconds total so we can iterate rapidly
 * on low-tick / early-RCL hypotheses (see early_rcl_hypotheses.md).
 *
 * Usage:
 *   node scripts/bench-early-rcl.js [botFile] [ticks]
 */
"use strict";

const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runParallel } = require("../test/sim/runParallel");

function runWorld(def, botFile, early, ticks) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(def.room, def.terrain, def.objects);
  sim.run(early);
  const a1 = sim.getEnergyAudit(def.room);
  sim.run(ticks - early);
  const a = sim.getEnergyAudit(def.room);
  const sum = sim.roomSummary(def.room);
  const avgIcpu = sim.intentCpuTotal / ticks;
  return { name: def.name, a1, a, sum, avgIcpu };
}

if (!isMainThread) {
  const { def, botFile, early, ticks } = workerData.task;
  parentPort.postMessage(runWorld(def, botFile, early, ticks));
} else {
  const args = process.argv.slice(2);
  let jobs;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--jobs" && args[i + 1]) {
      jobs = Number(args[++i]);
    } else if (args[i].startsWith("--jobs=")) {
      jobs = Number(args[i].slice(7));
    } else {
      positional.push(args[i]);
    }
  }

  const BOT_FILE = path.resolve(positional[0] || path.resolve(__dirname, "../dist/ops-main.js"));
  const TICKS = Number(positional[1] || 2500);
  const EARLY = Math.min(1000, TICKS);

  function bordered(fillFn) {
    return Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) =>
        x === 0 || x === 49 || y === 0 || y === 49 ? "#" : fillFn ? fillFn(x, y) : "."
      ).join("")
    );
  }

  const WORLDS = [
    {
      name: "two-source",
      room: "W0N0",
      terrain: bordered(),
      objects: [
        { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
        { type: "source", x: 15, y: 30 },
        { type: "source", x: 35, y: 30 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    },
    {
      name: "asymmetric",
      room: "W0N0",
      terrain: bordered(),
      objects: [
        { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
        { type: "source", x: 22, y: 22 },
        { type: "source", x: 45, y: 45 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    },
    {
      name: "swamp-barrier",
      room: "W0N0",
      terrain: bordered((x, y) => (y >= 31 && y <= 40 ? "~" : ".")),
      objects: [
        { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
        { type: "source", x: 25, y: 46 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    },
    {
      name: "4src-open",
      room: "W0N0",
      terrain: bordered(),
      objects: [
        { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
        { type: "source", x: 10, y: 10 },
        { type: "source", x: 40, y: 10 },
        { type: "source", x: 10, y: 40 },
        { type: "source", x: 40, y: 40 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    }
  ];

  const tasks = WORLDS.map(def => ({ def, botFile: BOT_FILE, early: EARLY, ticks: TICKS }));
  runParallel(tasks, __filename, {
    jobs,
    runSerial: t => runWorld(t.def, t.botFile, t.early, t.ticks)
  }).then(
    results => {
      let totCpEarly = 0;
      let totCp = 0;
      let totBld = 0;
      let totSpn = 0;
      let totDec = 0;
      let totUnm = 0;
      let totPot = 0;
      let totIcpu = 0;
      let totRes = 0;
      let totErr = 0;

      console.log(`\n=== Early-RCL Harness (${path.basename(BOT_FILE)}, ${EARLY}t / ${TICKS}t) ===`);
      console.log("World            CP@1k  CP@2.5k   Bld   Useful   Unm%   Dec%   Spn%  iCPU  Res Err");
      console.log("-----------------------------------------------------------------------------------");

      for (const r of results) {
        const { a1, a, sum, avgIcpu } = r;
        const pot = a.potential;
        const useful = a.upgraded + a.built;

        totCpEarly += a1.upgraded;
        totCp += a.upgraded;
        totBld += a.built;
        totSpn += a.spawnedTotal;
        totDec += a.pileDecay;
        totUnm += a.unminedGap;
        totPot += pot;
        totIcpu += avgIcpu;
        totRes += Math.abs(a.residual);
        totErr += sum.errors;

        console.log(
          `${r.name.padEnd(16)} ${String(a1.upgraded).padStart(5)}  ${String(a.upgraded).padStart(7)} ${String(a.built).padStart(5)}  ${String(useful).padStart(7)}  ` +
            `${((a.unminedGap / pot) * 100).toFixed(1).padStart(5)}  ${((a.pileDecay / pot) * 100).toFixed(1).padStart(5)}  ${((a.spawnedTotal / pot) * 100).toFixed(1).padStart(5)}  ` +
            `${avgIcpu.toFixed(2).padStart(4)}  ${String(a.residual).padStart(3)} ${String(sum.errors).padStart(3)}`
        );
      }

      console.log("-----------------------------------------------------------------------------------");
      const totUseful = totCp + totBld;
      console.log(
        `TOTAL            ${String(totCpEarly).padStart(5)}  ${String(totCp).padStart(7)} ${String(totBld).padStart(5)}  ${String(totUseful).padStart(7)}  ` +
          `${((totUnm / totPot) * 100).toFixed(1).padStart(5)}  ${((totDec / totPot) * 100).toFixed(1).padStart(5)}  ${((totSpn / totPot) * 100).toFixed(1).padStart(5)}  ` +
          `${(totIcpu / WORLDS.length).toFixed(2).padStart(4)}  ${String(totRes).padStart(3)} ${String(totErr).padStart(3)}`
      );
    },
    err => {
      console.error(err);
      process.exit(1);
    }
  );
}
