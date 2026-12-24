/**
 * scripts/investigate-scenarios.js — Run targeted scenario grids in parallel.
 *
 * Usage:
 *   node scripts/investigate-scenarios.js --topic link-send --distance 5,10,20,50 --rcl 3-8
 *   node scripts/investigate-scenarios.js --topic hauling --distance 5,20 --reps 100
 *
 * Outputs a grid of scenarios, runs each in parallel across jobs, collects assertions.
 */
"use strict";

const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim, parseTerrain } = require("../test/sim/fastSim");
const { runParallel, defaultJobs } = require("../test/sim/runParallel");
const path = require("path");

/** Create a minimal single-room scenario at a specific decision point. */
function makeScenario({ topic, distance, rcl, energy, creeps = [] }) {
  const roomName = "W0N0";
  const terrain = Array(2500).fill(".");
  // Simple: 50x50 bordered room with open space
  for (let i = 0; i < 50; i++) {
    terrain[i] = terrain[i * 50] = terrain[i * 50 + 49] = terrain[2450 + i] = "#";
  }

  const objects = [
    { type: "controller", x: 25, y: 25, level: rcl, owned: true },
    { type: "source", x: 10, y: 10, energy: 3000 },
  ];

  // Add structures based on distance
  const storageX = Math.min(25 + distance, 48);
  if (rcl >= 4) {
    objects.push({ type: "storage", x: storageX, y: 25, energy });
  } else if (rcl >= 2) {
    objects.push({ type: "container", x: storageX, y: 25, energy });
  }

  if (rcl >= 5 && distance >= 10) {
    // Link to source
    objects.push({ type: "link", x: 10, y: 11 });
    // Link to storage
    objects.push({ type: "link", x: storageX, y: 24 });
  }

  if (rcl >= 3) {
    objects.push({ type: "spawn", x: 25, y: 24, energy: 300, name: "Spawn1" });
  }

  if (rcl >= 7) {
    objects.push({ type: "tower", x: 25, y: 26 });
  }

  return { roomName, terrain: terrain.join(""), objects };
}

/** Run one scenario and assert plan properties. */
function runScenarioInvestigation(opts) {
  const { topic, distance, rcl, energy, ticks = 15, botFile } = opts;

  const scenario = makeScenario({ topic, distance, rcl, energy });
  const sim = new FastSim({ botFile, logConsole: false, testMode: true });
  sim.addRoom(scenario.roomName, scenario.terrain, scenario.objects);

  for (let t = 0; t < ticks; t++) {
    sim.tick();
  }

  return {
    topic,
    distance,
    rcl,
    energy,
    ticks,
    errors: sim.errors.length,
  };
}

if (!isMainThread) {
  // Each worker batches multiple scenarios together to amortize FastSim creation
  const { batch, botFile } = workerData.task;
  const results = [];
  for (const params of batch) {
    const result = runScenarioInvestigation({ ...params, botFile });
    results.push(result);
  }
  parentPort.postMessage(results);
  return;
}

// Main thread: generate grid and run in parallel
const args = process.argv.slice(2);
let topic = "generic";
let distanceValues = [10, 20, 50];
let rclValues = [1, 3, 5, 7];
let energyValues = [0, 1000, 3000];
let ticks = 15;
let jobs = undefined;
let reps = 100;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--topic" && args[i + 1]) topic = args[++i];
  else if (args[i] === "--distance" && args[i + 1])
    distanceValues = args[++i].split(",").map(Number);
  else if (args[i] === "--rcl" && args[i + 1]) {
    const range = args[++i];
    if (range.includes("-")) {
      const [min, max] = range.split("-").map(Number);
      rclValues = Array.from({ length: max - min + 1 }, (_, i) => min + i);
    } else {
      rclValues = range.split(",").map(Number);
    }
  } else if (args[i] === "--energy" && args[i + 1])
    energyValues = args[++i].split(",").map(Number);
  else if (args[i] === "--ticks" && args[i + 1]) ticks = Number(args[++i]);
  else if (args[i] === "--jobs" && args[i + 1]) jobs = Number(args[++i]);
  else if (args[i] === "--reps" && args[i + 1]) reps = Number(args[++i]);
}

const botFile = path.resolve(__dirname, "../dist/ops-main.js");

const scenarios = [];

// Generate grid: each combination once
if (distanceValues.length > 0 && rclValues.length > 0) {
  for (const distance of distanceValues) {
    for (const rcl of rclValues) {
      for (const energy of energyValues.slice(0, 1)) {
        // Just first energy level to stay compact
        scenarios.push({ topic, distance, rcl, energy, ticks });
      }
    }
  }
}

// If --reps is set, replicate for throughput testing
let scenarioList = scenarios;
if (reps > 1) {
  scenarioList = Array.from({ length: reps }, (_, i) => ({
    ...scenarios[i % scenarios.length],
  }));
}

const totalTicks = scenarioList.length * ticks;
const estimatedSec = totalTicks / 900; // ~900 ticks/s on 6 cores

console.log(
  `[investigate] ${topic}: ${scenarioList.length} scenarios, ${totalTicks} ticks (~${estimatedSec.toFixed(1)}s)`
);
console.log(`  distances: ${distanceValues}`);
console.log(`  rcl: ${rclValues}`);
console.log(`  jobs: ${jobs || "auto"}`);
console.log("");

// Batch scenarios: each worker gets ~scenarioList.length / (jobs || 6) scenarios
const jobCount = jobs || defaultJobs(scenarioList.length);
const batchSize = Math.max(1, Math.ceil(scenarioList.length / jobCount));
const batches = [];
for (let i = 0; i < scenarioList.length; i += batchSize) {
  batches.push(scenarioList.slice(i, i + batchSize));
}

console.log(`  batches: ${batches.length} (${batchSize} scenarios each)\n`);

const start = Date.now();

runParallel(
  batches.map((batch) => ({ batch, botFile })),
  __filename,
  { jobs: jobCount }
)
  .then((batchResults) => {
    const ms = Date.now() - start;
    const results = batchResults.flat();
    const throughput = (totalTicks / (ms / 1000)).toFixed(0);

    console.log(`[results] ${ms}ms (${throughput} ticks/s)\n`);

    // Group by decision point
    const byTopic = {};
    for (const r of results) {
      const key = `${r.topic} d=${r.distance} rcl=${r.rcl}`;
      if (!byTopic[key]) byTopic[key] = [];
      byTopic[key].push(r);
    }

    // Show summary of first few
    let shown = 0;
    for (const [key, group] of Object.entries(byTopic)) {
      if (shown++ >= 10) {
        console.log(`  ... and ${Object.keys(byTopic).length - shown} more`);
        break;
      }
      const errors = group.filter((g) => g.errors > 0).length;
      const errorStr = errors > 0 ? ` (${errors} errors)` : "";
      console.log(`  ${key}${errorStr}`);
    }

    console.log("");
    console.log(`Total: ${scenarioList.length} scenarios in ${(ms / 1000).toFixed(1)}s`);
  })
  .catch((err) => {
    console.error("[error]", err);
    process.exit(1);
  });
