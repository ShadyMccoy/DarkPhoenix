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
 *   npm run investigate -- --topic generic --distance 5-50 --rcl 1-8
 *   npm run investigate -- --topic traffic --workers 1-5 --reps 100 --save
 *   npm run investigate -- --topic generic --grid 1x20 --worlds 50
 *
 * CLI flags are generic: every param in a topic's scripts/scenario-kit/topics.js
 * entry (`params`) gets its own `--flag`, taking either "min-max" (stepped per
 * that param's `step`) or a comma list. This script owns the CLI, grid-packing,
 * and YAML-writing; the room shapes and per-topic parameter spec live in
 * scenario-kit, which is also what test-scenarios.js and the ops-scenarios unit
 * test read, so a topic's scenarios are always built the same way everywhere.
 *
 * Output:
 *   test/scenarios/{topic}/{params}.yaml  (if --save)
 */
"use strict";

const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runParallel, defaultJobs, topicConfig, parseRangeOrList } = require("./scenario-kit");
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

// --topic has to be known before the rest of parsing, since it selects which
// flags/params are even valid.
let topic = "generic";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--topic" && args[i + 1]) topic = args[++i];
}
const config = topicConfig(topic); // throws loudly if unregistered

let ticks = 10;
let gridSpec = "1x10"; // e.g. "1x10", "1x20", "5x5"
let worldCount = 1;
let jobs = undefined;
let save = false;
const paramValues = {};
for (const p of config.params) paramValues[p.name] = p.defaults.slice();

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const paramSpec = config.params.find((p) => p.flag === arg);
  if (paramSpec && args[i + 1]) {
    paramValues[paramSpec.name] = parseRangeOrList(args[++i], paramSpec.step || 1);
  } else if (arg === "--grid" && args[i + 1]) gridSpec = args[++i];
  else if (arg === "--worlds" && args[i + 1]) worldCount = Number(args[++i]);
  else if (arg === "--ticks" && args[i + 1]) ticks = Number(args[++i]);
  else if (arg === "--jobs" && args[i + 1]) jobs = Number(args[++i]);
  else if (arg === "--save") save = true;
  else if (arg === "--topic") i++; // already resolved above
}

// Parse grid spec: "1x10" → [1, 10], "5x5" → [5, 5]
const [gridX, gridY] = gridSpec.split("x").map(Number);
const roomsPerWorld = gridX * gridY;

// Generate scenario matrix: the cartesian product of every param's values.
const paramNames = config.params.map((p) => p.name);
const scenarios = [];
(function cartesian(idx, acc) {
  if (idx === paramNames.length) {
    scenarios.push({ topic, ...acc, ticks, index: scenarios.length });
    return;
  }
  const name = paramNames[idx];
  for (const v of paramValues[name]) cartesian(idx + 1, { ...acc, [name]: v });
})(0, {});

const totalScenarios = scenarios.length;
const botFile = path.resolve(__dirname, "../dist/ops-main.js");

console.log(`[investigate] ${topic}: ${totalScenarios} scenarios in ${worldCount} worlds`);
console.log(`  grid: ${gridSpec} (${roomsPerWorld} rooms/world)`);
for (const name of paramNames) console.log(`  ${name}: ${paramValues[name].join(",")}`);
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
      const key = config.key(s);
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
        const body = group
          .map((s) => {
            const fields = paramNames.map((name) => `${name}: ${s[name]}`);
            fields.push(`ticks: ${ticks}`);
            return `  - ${fields[0]}\n` + fields.slice(1).map((f) => `    ${f}`).join("\n");
          })
          .join("\n");
        const yaml = `# Investigation: ${topic}\n# Generated: ${new Date().toISOString()}\n\nscenarios:\n${body}\n`;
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
