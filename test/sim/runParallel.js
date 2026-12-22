/**
 * test/sim/runParallel.js — minimal worker_threads pool for FastSim suites.
 *
 * Preserves input task ordering in the returned array. Falls back to running
 * synchronously in-process when `jobs <= 1` or `tasks.length <= 1` (or when
 * `runSerial` is supplied).
 */
"use strict";

const os = require("os");
const { Worker } = require("worker_threads");

function defaultJobs(taskCount) {
  const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(cpus || 1, taskCount));
}

/**
 * Run `tasks` in parallel using `workerFile`, returning results in task order.
 * Each worker receives `{ task, index }` via `workerData` and posts its result
 * back with `parentPort.postMessage(result)`.
 */
function runParallel(tasks, workerFile, opts = {}) {
  const jobs = Math.max(1, Math.min(opts.jobs || defaultJobs(tasks.length), tasks.length || 1));
  if (tasks.length === 0) return Promise.resolve([]);
  if (jobs <= 1 && typeof opts.runSerial === "function") {
    return Promise.resolve(tasks.map((task, index) => opts.runSerial(task, index)));
  }

  return new Promise((resolve, reject) => {
    const results = new Array(tasks.length);
    let nextIdx = 0;
    let finished = 0;
    let failed = false;

    function spawnNext() {
      if (failed || nextIdx >= tasks.length) return;
      const index = nextIdx++;
      const worker = new Worker(workerFile, {
        workerData: { task: tasks[index], index }
      });
      worker.once("message", res => {
        results[index] = res;
        finished++;
        if (finished === tasks.length) resolve(results);
        else spawnNext();
      });
      worker.once("error", err => {
        if (failed) return;
        failed = true;
        reject(err);
      });
      worker.once("exit", code => {
        if (failed) return;
        if (code !== 0 && results[index] === undefined) {
          failed = true;
          reject(new Error(`FastSim worker ${index} exited with code ${code}`));
        }
      });
    }

    for (let i = 0; i < jobs; i++) spawnNext();
  });
}

module.exports = { runParallel, defaultJobs };
