#!/usr/bin/env node
/**
 * scripts/test-scenarios.js — Run accumulated scenario investigations as regression suite.
 *
 * Loads all YAML scenario files from test/scenarios/<topic>/, runs them through the
 * batch-of-10-per-world pattern (scripts/scenario-kit/batch-runner.js), parallelized
 * across CPU workers, and reports regressions (errors, below-threshold pass rate).
 *
 * Usage:
 *   npm run test:scenarios                    # all topics
 *   npm run test:scenarios -- --topic traffic # filter by topic
 *   npm run test:scenarios -- --jobs 8        # explicit parallelism
 *
 * Every topic directory under test/scenarios/ must be registered in
 * scripts/scenario-kit/topics.js (unknown topics fail loudly rather than
 * silently running the wrong room shape).
 */
"use strict";

const { isMainThread, parentPort, workerData } = require("worker_threads");
const { loadScenarioDir, runBatched, runParallel, defaultJobs, topicConfig } = require("./scenario-kit");
const path = require("path");
const fs = require("fs");

if (!isMainThread) {
  const { scenarios, botFile, topic } = workerData.task;
  const config = topicConfig(topic);
  const result = runBatched({
    scenarios,
    botFile,
    buildRoom: config.buildRoom,
    setupMemory: config.setupMemory,
    testMode: config.testMode,
  });
  parentPort.postMessage(result);
  return;
}

// ============================================================================
// MAIN THREAD
// ============================================================================

const args = process.argv.slice(2);
let topicFilter = null;
let jobs = undefined;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--topic" && args[i + 1]) topicFilter = args[++i];
  else if (args[i] === "--jobs" && args[i + 1]) jobs = Number(args[++i]);
}

const scenarioRoot = path.resolve(__dirname, "../test/scenarios");
if (!fs.existsSync(scenarioRoot)) {
  console.log("[test-scenarios] No scenarios found (run `npm run investigate -- --save` to create them)");
  process.exit(0);
}

const topics = fs
  .readdirSync(scenarioRoot)
  .filter((t) => fs.statSync(path.join(scenarioRoot, t)).isDirectory())
  .filter((t) => !topicFilter || t.includes(topicFilter));

if (topics.length === 0) {
  console.log("[test-scenarios] No scenario topics found");
  process.exit(0);
}

// Fail fast on the main thread, before spinning up any workers, if a
// scenario directory exists for a topic nobody registered.
topics.forEach(topicConfig);

const botFile = path.resolve(__dirname, "../dist/ops-main.js");
const jobCount = jobs || defaultJobs(topics.length);

// Chunk each topic's scenarios across jobCount workers (one task per topic
// would cap parallelism at the topic count, not the core count); each
// worker further batches its chunk 10-per-world inside runBatched.
const tasks = [];
const taskTopics = [];
const byTopic = {};
for (const topic of topics) {
  byTopic[topic] = { passed: 0, failed: 0, total: 0, errors: [] };
  const scenarios = loadScenarioDir(path.join(scenarioRoot, topic));
  const chunkSize = Math.max(1, Math.ceil(scenarios.length / jobCount));
  for (let i = 0; i < scenarios.length; i += chunkSize) {
    tasks.push({ topic, botFile, scenarios: scenarios.slice(i, i + chunkSize) });
    taskTopics.push(topic);
  }
}

const totalScenarios = tasks.reduce((n, t) => n + t.scenarios.length, 0);
console.log(`[test-scenarios] Running ${totalScenarios} scenarios across ${topics.length} topic(s): ${topics.join(", ")}`);
console.log("");

const start = Date.now();

runParallel(tasks, __filename, { jobs: jobCount })
  .then((results) => {
    const ms = Date.now() - start;

    for (let i = 0; i < tasks.length; i++) {
      const acc = byTopic[taskTopics[i]];
      const r = results[i];
      acc.passed += r.passed;
      acc.failed += r.failed;
      acc.total += r.total;
      if (r.errors[0]) acc.errors.push(r.errors[0]);
    }

    let totalPassed = 0;
    let totalFailed = 0;
    const belowThreshold = [];

    for (const topic of topics) {
      const { passed, failed, total, errors } = byTopic[topic];
      totalPassed += passed;
      totalFailed += failed;

      const minPassRate = topicConfig(topic).minPassRate ?? 1;
      if (total > 0 && passed < total * minPassRate) {
        belowThreshold.push({ topic, passed, total, error: errors[0] });
      }
    }

    console.log(`Results: ${totalPassed} passed, ${totalFailed} failed`);
    console.log(`Scenarios: ${totalScenarios} across ${topics.length} topics`);
    console.log(`Time: ${(ms / 1000).toFixed(1)}s\n`);

    if (belowThreshold.length > 0) {
      console.log("Below pass-rate threshold:");
      for (const t of belowThreshold) {
        console.log(`  ${t.topic}: ${t.passed}/${t.total}`);
        if (t.error) console.log(`    ${String(t.error).split("\n")[0]}`);
      }
    }

    process.exit(belowThreshold.length > 0 ? 1 : 0);
  })
  .catch((err) => {
    console.error("[error]", err);
    process.exit(1);
  });
