#!/usr/bin/env node
/**
 * scripts/investigate.js — Run targeted scenario investigations in parallel.
 *
 * Purpose: Quick iteration on planner decisions across a grid of conditions.
 * - Each investigation creates a 1×N world with N isolated rooms (testMode optimized)
 * - Results saved to test/scenarios/{topic}/*.yaml for regression suite
 * - Run in parallel across 6 cores for 5-second full investigations
 *
 * Usage:
 *   npm run investigate link-send -- --distance 5-50 --rcl 1-8
 *   npm run investigate hauling -- --distance 5,20 --reps 100 --save
 *   npm run investigate spawn-priority -- --grid 1x20 --worlds 50
 *
 * Examples:
 *   # Quick check: 10 scenarios, 1 second
 *   npm run investigate link-send -- --grid 1x10
 *
 *   # 5-second full investigation: 470 scenarios
 *   npm run investigate link-send -- --grid 1x10 --worlds 47
 *
 *   # Parametric sweep
 *   npm run investigate link-send -- --distance 5,10,20,50 --rcl 1-8
 *
 * Output:
 *   test/scenarios/{topic}/{params}.yaml  (if --save)
 *
 * Room shapes and the traffic memory-setup fix-up live in scripts/scenario-kit/ —
 * this script owns the CLI, the grid-generation/world-packing, and the
 * YAML-writing, not the room building.
 */
"use strict";

const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runParallel, defaultJobs, topicConfig } = require("./scenario-kit");
const path = require("path");
const fs = require("fs");

/** Run one world with 1×N rooms (testMode optimized). */
function runInvestigationWorld(opts) {
  const { roomCount, scenarios, botFile, ticks = 10, topic } = opts;
  const config = topicConfig(topic);

  // testMode can be disabled per-scenario if cross-room mechanics are needed
  const needsCrossRoom = scenarios.some((s) => s.crossRoom);
  const disableTestMode = needsCrossRoom || config.testMode === false;
  const sim = new FastSim({ botFile, logConsole: false, testMode: !disableTestMode });

  // Add N rooms to this world (each room = one scenario)
  for (let i = 0; i < roomCount; i++) {
    if (i >= scenarios.length) break;
    const scenario = scenarios[i];
    const roomName = "W0N" + i;
    const room = config.buildRoom(scenario);
    sim.addRoom(roomName, room.terrain, room.objects);
    if (config.setupMemory) config.setupMemory(sim, scenario, roomName);
  }

  // Run for N ticks
  for (let t = 0; t < ticks; t++) {
    sim.tick();
  }

  return {
    scenarios: scenarios.slice(0, roomCount),
    ticks,
    errors: sim.errors.length,
  };
}

if (!isMainThread) {
  // Worker: run one batch of worlds
  const { batch, botFile, topic } = workerData.task;
  const results = [];
  for (const world of batch) {
    const result = runInvestigationWorld({ ...world, botFile, topic });
    results.push(result);
  }
  parentPort.postMessage(results);
  return;
}

// ============================================================================
// MAIN THREAD
// ============================================================================

const args = process.argv.slice(2);
let topic = "generic";
let distanceValues = [10, 20, 50];
let rclValues = [1, 3, 5, 7];
let energyValues = [0];
let workerCounts = [2];
let corridorWidths = [1];
let corridorYs = [25];
let haulerXs = [1];
let ticks = 10;
let gridSpec = "1x10"; // e.g. "1x10", "1x20", "5x5"
let worldCount = 1;
let jobs = undefined;
let save = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--topic" && args[i + 1]) topic = args[++i];
  else if (args[i] === "--distance" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      distanceValues = Array.from({ length: (max - min) / 5 + 1 }, (_, i) => min + i * 5);
    } else {
      distanceValues = range.split(",").map(Number);
    }
  } else if (args[i] === "--rcl" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      rclValues = Array.from({ length: max - min + 1 }, (_, i) => min + i);
    } else {
      rclValues = range.split(",").map(Number);
    }
  } else if (args[i] === "--workers" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      workerCounts = Array.from({ length: max - min + 1 }, (_, i) => min + i);
    } else {
      workerCounts = range.split(",").map(Number);
    }
  } else if (args[i] === "--corridor-width" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      corridorWidths = Array.from({ length: max - min + 1 }, (_, i) => min + i);
    } else {
      corridorWidths = range.split(",").map(Number);
    }
  } else if (args[i] === "--corridor-y" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      corridorYs = Array.from({ length: (max - min) / 5 + 1 }, (_, i) => min + i * 5);
    } else {
      corridorYs = range.split(",").map(Number);
    }
  } else if (args[i] === "--hauler-x" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      haulerXs = Array.from({ length: max - min + 1 }, (_, i) => min + i);
    } else {
      haulerXs = range.split(",").map(Number);
    }
  } else if (args[i] === "--grid" && args[i + 1]) gridSpec = args[++i];
  else if (args[i] === "--worlds" && args[i + 1]) worldCount = Number(args[++i]);
  else if (args[i] === "--ticks" && args[i + 1]) ticks = Number(args[++i]);
  else if (args[i] === "--jobs" && args[i + 1]) jobs = Number(args[++i]);
  else if (args[i] === "--save") save = true;
}

// Fail fast (before building/running anything) if the topic isn't registered.
topicConfig(topic);

// Parse grid spec: "1x10" → [1, 10], "5x5" → [5, 5]
const [gridX, gridY] = gridSpec.split("x").map(Number);
const roomsPerWorld = gridX * gridY;

// Generate scenario matrix
const scenarios = [];
if (topic === "traffic") {
  // Traffic-specific: systematic sweep of parameters
  for (const workers of workerCounts) {
    for (const corridorWidth of corridorWidths) {
      for (const corridorY of corridorYs) {
        for (const haulerX of haulerXs) {
          scenarios.push({
            topic,
            workers,
            corridorWidth,
            corridorY,
            haulerX,
            ticks,
            index: scenarios.length,
          });
        }
      }
    }
  }
} else {
  // Economic scenarios: distance/rcl/energy based
  for (const distance of distanceValues) {
    for (const rcl of rclValues) {
      for (const energy of energyValues) {
        scenarios.push({
          topic,
          distance,
          rcl,
          energy,
          ticks,
          index: scenarios.length,
        });
      }
    }
  }
}

const totalScenarios = scenarios.length;
const botFile = path.resolve(__dirname, "../dist/ops-main.js");

console.log(`[investigate] ${topic}: ${totalScenarios} scenarios in ${worldCount} worlds`);
console.log(`  grid: ${gridSpec} (${roomsPerWorld} rooms/world)`);
if (topic === "traffic") {
  console.log(`  workers: ${workerCounts.join(",")}`);
  console.log(`  corridor-width: ${corridorWidths.join(",")}`);
  console.log(`  corridor-y: ${corridorYs.join(",")}`);
  console.log(`  hauler-x: ${haulerXs.join(",")}`);
} else {
  console.log(`  distances: ${distanceValues.join(",")}`);
  console.log(`  rcl: ${rclValues.join(",")}`);
}
console.log(`  ticks: ${ticks}`);
console.log(`  save: ${save ? "yes → test/scenarios/" + topic : "no"}`);
console.log("");

// Distribute scenarios across worlds
const worlds = [];
for (let w = 0; w < worldCount; w++) {
  const start = (w * roomsPerWorld) % totalScenarios;
  const roomScenarios = [];
  for (let i = 0; i < roomsPerWorld && roomScenarios.length < totalScenarios; i++) {
    const idx = (start + i) % totalScenarios;
    roomScenarios.push(scenarios[idx]);
  }
  worlds.push({ roomCount: Math.min(roomsPerWorld, roomScenarios.length), scenarios: roomScenarios, ticks, topic });
}

// Batch worlds for parallel execution
const jobCount = jobs || defaultJobs(worlds.length);
const batchSize = Math.max(1, Math.ceil(worlds.length / jobCount));
const batches = [];
for (let i = 0; i < worlds.length; i += batchSize) {
  batches.push(worlds.slice(i, i + batchSize));
}

console.log(`  batches: ${batches.length} (${batchSize} worlds each)\n`);

const start = Date.now();

runParallel(
  batches.map((batch) => ({ batch, botFile, topic })),
  __filename,
  { jobs: jobCount }
)
  .then((batchResults) => {
    const ms = Date.now() - start;
    const allResults = batchResults.flat();
    const totalTicks = totalScenarios * ticks;
    const throughput = (totalTicks / (ms / 1000)).toFixed(0);

    console.log(`[results] ${ms}ms (${throughput} ticks/s)\n`);

    // Collect all scenarios
    const allScenarios = [];
    for (const worldResult of allResults) {
      allScenarios.push(...worldResult.scenarios);
    }

    // Group by params (for YAML file naming)
    const byParams = {};
    for (const s of allScenarios) {
      let key;
      if (topic === "traffic") {
        key = `w${s.workers}_cw${s.corridorWidth}_cy${s.corridorY}_hx${s.haulerX}`;
      } else {
        key = `d${s.distance}-rcl${s.rcl}`;
      }
      if (!byParams[key]) byParams[key] = [];
      byParams[key].push(s);
    }

    console.log(`Scenarios: ${allScenarios.length}`);
    for (const [key, group] of Object.entries(byParams)) {
      console.log(`  ${key}: ${group.length} scenarios`);
    }

    if (save) {
      const dir = path.resolve(__dirname, `../test/scenarios/${topic}`);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

      for (const [key, group] of Object.entries(byParams)) {
        const yamlPath = path.join(dir, `${key}.yaml`);
        let yaml;
        if (topic === "traffic") {
          yaml = `# Investigation: ${topic}
# Generated: ${new Date().toISOString()}

scenarios:
${group
  .map(
    (s) =>
      `  - workers: ${s.workers}
    corridorWidth: ${s.corridorWidth}
    corridorY: ${s.corridorY}
    haulerX: ${s.haulerX}
    ticks: ${ticks}`
  )
  .join("\n")}
`;
        } else {
          yaml = `# Investigation: ${topic}
# Generated: ${new Date().toISOString()}

scenarios:
${group
  .map(
    (s) =>
      `  - distance: ${s.distance}
    rcl: ${s.rcl}
    energy: ${s.energy}
    ticks: ${ticks}`
  )
  .join("\n")}
`;
        }
        fs.writeFileSync(yamlPath, yaml);
      }

      console.log(`\n✓ Saved to test/scenarios/${topic}/*.yaml`);
    }

    console.log(`\nTotal: ${allScenarios.length} scenarios in ${(ms / 1000).toFixed(1)}s`);
  })
  .catch((err) => {
    console.error("[error]", err);
    process.exit(1);
  });
