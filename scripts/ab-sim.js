/**
 * scripts/ab-sim.js — Champion vs Challenger A/B harness on FastSim.
 *
 * Usage:
 *   node scripts/ab-sim.js [ticks=2500] [championJs] [challengerJs]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim, parseTerrain } = require("../test/sim/fastSim");
const { runParallel } = require("../test/sim/runParallel");

function runOne(botFile, world, ticks) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(world.room, world.terrain, world.objects);
  const perf = sim.run(ticks);
  const sum = sim.roomSummary(world.room);
  const cpPerIntent = sim.intentCpuTotal > 0 ? sum.totalCp / sim.intentCpuTotal : 0;
  return { perf, sum, cpPerIntent, consoleTail: sim.consoleLines.slice(-4), errors: sim.errors };
}

if (!isMainThread) {
  const { botFile, world, ticks } = workerData.task;
  parentPort.postMessage(runOne(botFile, world, ticks));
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

  const TICKS = Number(positional[0] || 2500);
  const CHAMPION = path.resolve(positional[1] || path.resolve(__dirname, "../dist/champion-rung1.js"));
  const CHALLENGER = path.resolve(positional[2] || path.resolve(__dirname, "../dist/ops-main.js"));

  function bordered(fillFn) {
    return Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) =>
        x === 0 || x === 49 || y === 0 || y === 49 ? "#" : fillFn ? fillFn(x, y) : "."
      ).join("")
    );
  }

  /** Find a valid open spawn tile near room center (avoiding walls/sources/ctrl). */
  function findSpawnSpot(terrain, avoid, preferred) {
    const arr = parseTerrain(terrain);
    const blocked = (x, y) => {
      if (x < 3 || x > 46 || y < 3 || y > 46) return true;
      if (arr[y * 50 + x] & 1) return true;
      for (const a of avoid) {
        if (Math.max(Math.abs(a.x - x), Math.abs(a.y - y)) <= 2) return true;
      }
      return false;
    };
    if (preferred && !blocked(preferred.x, preferred.y)) return preferred;
    for (let r = 0; r <= 20; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = 25 + dx;
          const y = 25 + dy;
          if (!blocked(x, y)) return { x, y };
        }
      }
    }
    return { x: 25, y: 25 };
  }

  function buildWorlds() {
    const worlds = [
      {
        name: "two-source (open)",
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
        name: "asymmetric (near+far)",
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
        name: "three-chamber (maze)",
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
        ]
      }
    ];

    // Real captured shard rooms across plain, swampy, and maze terrain.
    const realFixtures = [
      { file: "shard3-W12N42.json", label: "real W12N42 (plain)", spawn: { x: 26, y: 22 } },
      { file: "shard3-W13N8.json", label: "real W13N8 (swampy)", spawn: { x: 38, y: 18 } },
      { file: "shard3-W1N6.json", label: "real W1N6 (maze)", spawn: { x: 28, y: 30 } },
      { file: "shard3-W21N9.json", label: "real W21N9 (harsh maze)", spawn: { x: 19, y: 12 } }
    ];

    for (const rf of realFixtures) {
      const p = path.resolve(__dirname, "../test/fixtures/real-rooms", rf.file);
      if (!fs.existsSync(p)) continue;
      const fix = JSON.parse(fs.readFileSync(p, "utf8"));
      const ctrl = (fix.objects || []).find(o => o.type === "controller");
      const srcs = (fix.objects || []).filter(o => o.type === "source");
      if (!ctrl || srcs.length === 0) continue;
      const spawn = findSpawnSpot(fix.terrain, [ctrl, ...srcs], rf.spawn);
      worlds.push({
        name: rf.label,
        room: fix.room,
        terrain: fix.terrain,
        objects: [
          { type: "controller", x: ctrl.x, y: ctrl.y, owned: true, level: 1, progress: 0 },
          ...srcs.map(s => ({ type: "source", x: s.x, y: s.y })),
          { type: "spawn", name: "Spawn1", x: spawn.x, y: spawn.y, energy: 300 }
        ]
      });
    }

    return worlds;
  }

  const worlds = buildWorlds();
  const tasks = [];
  for (const w of worlds) {
    tasks.push({ botFile: CHAMPION, world: w, ticks: TICKS });
    tasks.push({ botFile: CHALLENGER, world: w, ticks: TICKS });
  }

  runParallel(tasks, __filename, {
    jobs,
    runSerial: t => runOne(t.botFile, t.world, t.ticks)
  }).then(
    results => {
      console.log(
        `\n=== FastSim A/B Race (${TICKS} ticks, ${worlds.length} worlds) ===\n` +
          `  Champion:   ${path.basename(CHAMPION)}\n` +
          `  Challenger: ${path.basename(CHALLENGER)}\n`
      );

      let champTotalCp = 0;
      let challTotalCp = 0;
      let champTotalCpu = 0;
      let challTotalCpu = 0;

      for (let i = 0; i < worlds.length; i++) {
        const w = worlds[i];
        const a = results[i * 2];
        const b = results[i * 2 + 1];
        champTotalCp += a.sum.totalCp;
        challTotalCp += b.sum.totalCp;
        champTotalCpu += a.perf.avgIntentCpu * TICKS;
        challTotalCpu += b.perf.avgIntentCpu * TICKS;

        const deltaPct = a.sum.totalCp > 0 ? ((b.sum.totalCp - a.sum.totalCp) / a.sum.totalCp) * 100 : 0;
        const sign = deltaPct >= 0 ? "+" : "";
        console.log(`WORLD: ${w.name}`);
        console.log(
          `  Champion:   CP=${String(a.sum.totalCp).padStart(6)}  RCL=${a.sum.rcl}  str=${String(a.sum.structures).padStart(2)}  creeps=${String(a.sum.creeps).padStart(2)}  ` +
            `iCPU=${a.perf.avgIntentCpu.toFixed(2)}  CP/iCPU=${a.cpPerIntent.toFixed(2)}  errs=${a.sum.errors}`
        );
        console.log(
          `  Challenger: CP=${String(b.sum.totalCp).padStart(6)}  RCL=${b.sum.rcl}  str=${String(b.sum.structures).padStart(2)}  creeps=${String(b.sum.creeps).padStart(2)}  ` +
            `iCPU=${b.perf.avgIntentCpu.toFixed(2)}  CP/iCPU=${b.cpPerIntent.toFixed(2)}  errs=${b.sum.errors}  (${sign}${deltaPct.toFixed(1)}%)`
        );
        const lastRecon = [...b.consoleTail].reverse().find(l => l.startsWith("[RECON]"));
        if (lastRecon) console.log(`  ${lastRecon}`);
        const lastPlan = [...b.consoleTail].reverse().find(l => l.startsWith("[ops]"));
        if (lastPlan) console.log(`  ${lastPlan}`);
        if (b.errors.length > 0) console.log(`  CHALLENGER ERR: ${b.errors[0]}`);
        console.log();
      }

      const totalDelta = champTotalCp > 0 ? ((challTotalCp - champTotalCp) / champTotalCp) * 100 : 0;
      const champEff = champTotalCpu > 0 ? champTotalCp / champTotalCpu : 0;
      const challEff = challTotalCpu > 0 ? challTotalCp / challTotalCpu : 0;
      console.log(
        `TOTAL CP:      Champion=${champTotalCp} vs Challenger=${challTotalCp} (${totalDelta >= 0 ? "+" : ""}${totalDelta.toFixed(1)}%)`
      );
      console.log(
        `TOTAL CP/iCPU: Champion=${champEff.toFixed(2)} vs Challenger=${challEff.toFixed(2)} ` +
          `(${champEff > 0 ? `${challEff >= champEff ? "+" : ""}${(((challEff - champEff) / champEff) * 100).toFixed(1)}%` : "n/a"})`
      );
    },
    err => {
      console.error(err);
      process.exit(1);
    }
  );
}
