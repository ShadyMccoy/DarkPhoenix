/**
 * scripts/scenario-kit/parallel.js — run N tasks across worker_threads.
 *
 * Each task becomes `workerData.task` in its own Worker running `workerFile`;
 * the worker's single `parentPort.postMessage(result)` becomes that task's
 * entry in the resolved array, in task order. At most `jobs` workers run at
 * once (default: one per CPU, capped at the task count).
 */
"use strict";

const { Worker } = require("worker_threads");
const os = require("os");

function defaultJobs(taskCount) {
  const cpus = os.cpus().length || 4;
  return Math.max(1, Math.min(cpus, taskCount));
}

function runParallel(tasks, workerFile, { jobs } = {}) {
  if (tasks.length === 0) return Promise.resolve([]);

  const concurrency = Math.max(1, Math.min(jobs || defaultJobs(tasks.length), tasks.length));
  const results = new Array(tasks.length);
  let next = 0;
  let done = 0;

  return new Promise((resolve, reject) => {
    const launch = () => {
      if (next >= tasks.length) return;
      const i = next++;
      const worker = new Worker(workerFile, { workerData: { task: tasks[i] } });
      worker.on("message", (msg) => {
        results[i] = msg;
      });
      worker.on("error", reject);
      worker.on("exit", (code) => {
        if (code !== 0) {
          reject(new Error(`scenario-kit worker exited with code ${code}`));
          return;
        }
        done++;
        if (done === tasks.length) resolve(results);
        else launch();
      });
    };

    for (let k = 0; k < concurrency; k++) launch();
  });
}

module.exports = { runParallel, defaultJobs };
