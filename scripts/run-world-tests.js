#!/usr/bin/env node
/**
 * scripts/run-world-tests.js — Tiered LPT parallel runner for test/world/*.test.ts.
 *
 * Usage:
 *   node scripts/run-world-tests.js [--tier fast|heavy|all] [--workers N] [--dry-run]
 */
"use strict";

const { fork } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const esbuild = require("esbuild");

const HEAVY_FILES = new Set([
  "ops-chain.test.ts",
  "ops-dig.test.ts",
  "ops-react.test.ts",
  "ops-react-10.test.ts",
  "ops-sell.test.ts",
  "ops-spawn-headroom.test.ts",
  "ops-spawn-headroom-rcl6.test.ts",
  "ops-spawn-throughput.test.ts",
  "ops-multi-spawn.test.ts",
  "ops-stock.test.ts",
  "ops-filler-throughput.test.ts",
  "ops-labs.test.ts",
  "ops-rcl78-routing.test.ts",
  "ops-job-lock.test.ts",
  "ops-3x3-breakdowns.test.ts",
  "ops-lab-site.test.ts",
  "ops-hunt.test.ts",
  "ops-keeper-mining-w6s25.test.ts",
  "ops-keeper-mining-w6s26.test.ts",
  "ops-keeper-worth-w6s25.test.ts",
  "ops-keeper-worth-w6s26.test.ts",
  "ops-centre-mining.test.ts",
  "ops-centre-worth.test.ts",
  "ops-invaders.test.ts",
  "ops-situations.test.ts",
]);

const WEIGHTS = {
  "ops-react-10": 434, // measured 434s single-worker (11/11 passing, RCL8 10-lab world)
  "ops-chain": 300,
  "ops-react": 120,
  "ops-dig": 160,
  "ops-hunt": 60,
  "ops-keeper-mining-w6s25": 186,
  "ops-keeper-mining-w6s26": 124,
  "ops-keeper-worth-w6s25": 540,
  "ops-keeper-worth-w6s26": 370,
  "ops-centre-mining": 200,
  "ops-centre-worth": 542,
  "ops-invaders": 82,
  "ops-sell": 40,
  "ops-spawn-throughput": 132,
  "ops-spawn-headroom-rcl6": 123,
  "ops-multi-spawn": 102,
  "ops-labs": 83,
  "ops-stock": 81,
  "ops-rcl78-routing": 75,
  "ops-spawn-headroom": 66,
  "ops-situations": 46,
  "ops-lab-site": 38,
  "ops-filler": 30,
  "ops-job-lock": 29,
  "ops-3x3-breakdowns": 28,
  "ops-upgrade": 27,
  "ops-two-rooms": 24,
  "ops-hybrid-link": 23,
  "ops-relay-link": 23,
  "ops-opening-promise": 23,
  "ops-bank": 23,
  "ops-core-link": 21,
  "ops-filler-throughput": 21,
  "ops-opening-spots": 20,
  "ops-opening-jam": 19,
  "ops-plan-balance": 19,
  "ops-build-spawn-share": 17,
  "ops-relay-drain": 17,
  "ops-contract-room": 13,
  "ops-sink-burn": 12,
};

const DEFAULT_WEIGHT = 10;

function parseArgs(argv) {
  let tier = "all";
  let workers = Math.max(1, os.cpus().length);
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--tier") {
      if (i + 1 >= argv.length) throw new Error("--tier requires a value: fast, heavy, or all");
      tier = argv[++i];
    } else if (arg === "--workers") {
      if (i + 1 >= argv.length) throw new Error("--workers requires a positive integer");
      workers = Number(argv[++i]);
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (tier !== "fast" && tier !== "heavy" && tier !== "all") {
    throw new Error(`Invalid --tier "${tier}" (expected fast, heavy, or all)`);
  }
  if (!Number.isInteger(workers) || workers < 1) {
    throw new Error(`Invalid --workers "${workers}" (expected positive integer)`);
  }

  return { tier, workers, dryRun };
}

function weightOf(fileName) {
  const stem = fileName.replace(/\.test\.ts$/, "");
  return Object.prototype.hasOwnProperty.call(WEIGHTS, stem) ? WEIGHTS[stem] : DEFAULT_WEIGHT;
}

function discoverFiles(tier) {
  const worldDir = path.resolve(process.cwd(), "test/world");
  const all = fs
    .readdirSync(worldDir)
    .filter((f) => f.endsWith(".test.ts"))
    .filter((f) => {
      const isHeavy = HEAVY_FILES.has(f);
      if (tier === "heavy") return isHeavy;
      if (tier === "fast") return !isHeavy;
      return true;
    })
    .map((name) => ({
      name,
      relPath: path.posix.join("test/world", name),
      weight: weightOf(name),
    }));

  all.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  return all;
}

function formatSec(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function printDryRun(files, tier, workers) {
  const totalWeight = files.reduce((sum, f) => sum + f.weight, 0);
  const effectiveWorkers = Math.min(workers, Math.max(1, files.length));
  const bins = Array.from({ length: effectiveWorkers }, (_, i) => ({ worker: i + 1, load: 0, files: [] }));

  for (const f of files) {
    let best = bins[0];
    for (let i = 1; i < bins.length; i++) {
      if (bins[i].load < best.load) best = bins[i];
    }
    best.load += f.weight;
    best.files.push(f);
  }

  const predictedWall = bins.reduce((max, b) => Math.max(max, b.load), 0);
  console.log(
    `[run-world-tests] DRY RUN tier=${tier} files=${files.length} workers=${effectiveWorkers} totalWeight=${totalWeight}s predictedWall=${predictedWall}s`
  );
  console.log("LPT schedule:");
  for (const f of files) {
    console.log(`  w=${String(f.weight).padStart(3)}  ${f.relPath}`);
  }
  console.log("Predicted worker bins:");
  for (const b of bins) {
    console.log(`  worker ${b.worker}: ${b.files.length} files, load=${b.load}s`);
  }
}

let activeTempDir = null;
const activeChildren = new Set();
let shuttingDown = false;
let cleanupDone = false;
let signalCleanupInFlight = false;

function removeTempDir() {
  if (!activeTempDir) return;
  const dir = activeTempDir;
  activeTempDir = null;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

function signalActiveChildren(signal) {
  for (const child of Array.from(activeChildren)) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill(signal);
      } catch {
        // child may have already exited
      }
    }
  }
}

function waitForChildrenExit(timeoutMs) {
  const living = Array.from(activeChildren).filter((c) => c.exitCode === null && c.signalCode === null);
  if (living.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let remaining = living.length;
    let settled = false;
    let killTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve();
    };
    const timer = setTimeout(() => {
      signalActiveChildren("SIGKILL");
      const stillAlive = living.filter((c) => c.exitCode === null && c.signalCode === null);
      if (stillAlive.length === 0) {
        finish();
        return;
      }
      killTimer = setTimeout(finish, 100);
      killTimer.unref();
    }, timeoutMs);
    timer.unref();
    for (const child of living) {
      child.once("exit", () => {
        remaining--;
        if (remaining <= 0) finish();
      });
    }
  });
}

function cleanupSync(signal = "SIGTERM") {
  if (cleanupDone) return;
  cleanupDone = true;
  shuttingDown = true;
  signalActiveChildren(signal);
  removeTempDir();
}

function registerCleanupHandlers() {
  process.once("exit", () => {
    cleanupSync("SIGTERM");
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    const onSignal = () => {
      if (signalCleanupInFlight) {
        cleanupSync("SIGKILL");
        process.removeListener(sig, onSignal);
        process.kill(process.pid, sig);
        return;
      }
      signalCleanupInFlight = true;
      shuttingDown = true;
      signalActiveChildren(sig);
      waitForChildrenExit(1500).then(() => {
        cleanupSync(sig);
        process.removeListener(sig, onSignal);
        process.kill(process.pid, sig);
      });
    };
    process.on(sig, onSignal);
  }
}

function prebuildOpsBot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "world-ops-bot-"));
  activeTempDir = dir;
  const out = path.join(dir, "ops-main.js");
  try {
    esbuild.buildSync({
      entryPoints: [path.resolve(process.cwd(), "src/ops/main.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: out,
    });
  } catch (err) {
    removeTempDir();
    throw err;
  }
  return { dir, file: out };
}

function runWorkerPool(files, effectiveWorkers, prebuiltBot) {
  const workerScript = path.join(__dirname, "world-test-worker.js");
  const queue = files.slice();
  const results = [];
  let nextJobId = 1;

  function runSingleWorker() {
    return new Promise((resolve) => {
      if (queue.length === 0 || shuttingDown) return resolve();

      let child = null;
      let currentJob = null;
      let stderrBuf = "";

      const spawnWorker = () => {
        if (shuttingDown) return;
        stderrBuf = "";
        child = fork(workerScript, [], {
          cwd: process.cwd(),
          env: { ...process.env, OPS_PREBUILT_BOT: prebuiltBot },
          stdio: ["ignore", "ignore", "pipe", "ipc"],
        });
        activeChildren.add(child);
        const spawned = child;

        spawned.stderr.on("data", (chunk) => {
          stderrBuf += chunk;
        });

        spawned.on("message", (msg) => {
          if (shuttingDown) return;
          if (!msg || msg.type !== "done" || !currentJob || msg.id !== currentJob.id) return;
          const file = currentJob.file;
          currentJob = null;
          const res = {
            file,
            passed: msg.passed,
            exitCode: msg.exitCode,
            signal: null,
            elapsedMs: msg.elapsedMs,
            stdout: msg.stdout || "",
            stderr: msg.stderr || "",
          };
          results.push(res);
          const status = res.passed ? "PASS" : "FAIL";
          console.log(`${status} ${res.file.relPath} (${formatSec(res.elapsedMs)})`);
          dispatchNext();
        });

        spawned.on("exit", (code, signal) => {
          activeChildren.delete(spawned);
          if (shuttingDown) {
            currentJob = null;
            resolve();
            return;
          }
          if (currentJob) {
            const elapsedMs = Number(process.hrtime.bigint() - currentJob.start) / 1e6;
            const res = {
              file: currentJob.file,
              passed: false,
              exitCode: code,
              signal,
              elapsedMs,
              stdout: "",
              stderr: stderrBuf || `Worker exited unexpectedly (code=${code}, signal=${signal})\n`,
            };
            results.push(res);
            console.log(`FAIL ${res.file.relPath} (${formatSec(res.elapsedMs)})`);
            currentJob = null;
            if (queue.length > 0 && !shuttingDown) {
              spawnWorker();
              dispatchNext();
              return;
            }
          }
          resolve();
        });
      };

      const dispatchNext = () => {
        if (shuttingDown || !child) return;
        if (queue.length === 0) {
          if (child.connected) {
            try {
              child.send({ type: "shutdown" });
            } catch {
              child.kill();
            }
          }
          return;
        }
        const file = queue.shift();
        const id = nextJobId++;
        currentJob = { id, file, start: process.hrtime.bigint() };
        try {
          child.send({ type: "run", id, relPath: file.relPath });
        } catch {
          if (!shuttingDown) child.kill();
        }
      };

      spawnWorker();
      dispatchNext();
    });
  }

  return Promise.all(Array.from({ length: effectiveWorkers }, () => runSingleWorker())).then(() => results);
}

async function main() {
  const { tier, workers, dryRun } = parseArgs(process.argv.slice(2));
  const files = discoverFiles(tier);

  if (dryRun) {
    printDryRun(files, tier, workers);
    return;
  }

  if (files.length === 0) {
    console.log(`[run-world-tests] No files matched tier=${tier}`);
    return;
  }

  registerCleanupHandlers();

  const effectiveWorkers = Math.min(workers, files.length);
  console.log(
    `[run-world-tests] Running ${files.length} files (tier=${tier}, workers=${effectiveWorkers}, persistent pool + LPT queue)`
  );

  const wallStart = process.hrtime.bigint();
  const prebuilt = prebuildOpsBot();
  if (shuttingDown) {
    removeTempDir();
    return;
  }
  let results;
  try {
    results = await runWorkerPool(files, effectiveWorkers, prebuilt.file);
  } finally {
    removeTempDir();
  }

  if (shuttingDown) return;

  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
  const sumMs = results.reduce((sum, r) => sum + r.elapsedMs, 0);
  const failed = results.filter((r) => !r.passed);
  const passed = results.length - failed.length;

  console.log("");
  console.log(
    `Summary: ${passed}/${results.length} passed, ${failed.length} failed | wall=${formatSec(wallMs)} | sum=${formatSec(sumMs)}`
  );

  const slowest = results.slice().sort((a, b) => b.elapsedMs - a.elapsedMs).slice(0, 10);
  console.log("Top 10 slowest files:");
  for (const r of slowest) {
    console.log(`  ${formatSec(r.elapsedMs).padStart(7)}  ${r.file.relPath}`);
  }

  if (failed.length > 0) {
    console.log("");
    console.log("Failed file output:");
    for (const r of failed) {
      console.log(`\n===== FAIL: ${r.file.relPath} (code=${r.exitCode}, signal=${r.signal}) =====`);
      if (r.stdout) process.stdout.write(r.stdout.endsWith("\n") ? r.stdout : r.stdout + "\n");
      if (r.stderr) process.stderr.write(r.stderr.endsWith("\n") ? r.stderr : r.stderr + "\n");
    }
    process.exitCode = 1;
  }
}

module.exports = {
  HEAVY_FILES,
  WEIGHTS,
  DEFAULT_WEIGHT,
  parseArgs,
  weightOf,
  discoverFiles,
};

if (require.main === module) {
  main().catch((err) => {
    cleanupSync("SIGTERM");
    console.error("[run-world-tests]", err.message || err);
    process.exit(1);
  });
}
