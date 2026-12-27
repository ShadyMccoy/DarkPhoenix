#!/usr/bin/env node
/**
 * scripts/run-world-tests.js — Tiered LPT parallel runner for test/world/*.test.ts.
 *
 * Usage:
 *   node scripts/run-world-tests.js [--tier fast|heavy|all] [--workers N] [--dry-run]
 */
"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const HEAVY_FILES = new Set([
  "ops-spawn-throughput.test.ts",
  "ops-multi-spawn.test.ts",
  "ops-stock.test.ts",
  "ops-filler-throughput.test.ts",
  "ops-labs.test.ts",
  "ops-rcl78-routing.test.ts",
  "ops-3x3-breakdowns.test.ts",
  "ops-lab-site.test.ts",
]);

const WEIGHTS = {
  "ops-spawn-throughput": 285,
  "ops-multi-spawn": 169,
  "ops-stock": 158,
  "ops-filler-throughput": 149,
  "ops-labs": 111,
  "ops-spawn-headroom": 130,
  "ops-rcl78-routing": 100,
  "ops-upgrade": 63,
  "ops-filler": 63,
  "ops-bank": 62,
  "ops-3x3-breakdowns": 61,
  "ops-dig": 60,
  "ops-sell": 45,
  "ops-react": 140,
  "ops-chain": 150,
  "ops-lab-site": 53,
};

const DEFAULT_WEIGHT = 10;

function parseArgs(argv) {
  let tier = "all";
  let workers = Math.min(3, Math.max(1, os.cpus().length - 1));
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

function runMochaFile(mochaBin, file) {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    let stdout = "";
    let stderr = "";

    const child = spawn(
      process.execPath,
      [mochaBin, "--opts", "test/mocha-central.opts", file.relPath],
      {
        cwd: process.cwd(),
        env: { ...process.env, TS_NODE_TRANSPILE_ONLY: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({
        file,
        passed: false,
        exitCode: -1,
        signal: null,
        elapsedMs,
        stdout,
        stderr: stderr + (err ? `\n${err.stack || err.message}\n` : ""),
      });
    });
    child.on("close", (code, signal) => {
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({
        file,
        passed: code === 0,
        exitCode: code,
        signal,
        elapsedMs,
        stdout,
        stderr,
      });
    });
  });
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

  const mochaBin = require.resolve("mocha/bin/mocha");
  const effectiveWorkers = Math.min(workers, files.length);
  console.log(
    `[run-world-tests] Running ${files.length} files (tier=${tier}, workers=${effectiveWorkers}, LPT dynamic queue)`
  );

  const wallStart = process.hrtime.bigint();
  const queue = files.slice();
  const results = [];

  async function workerLoop() {
    while (queue.length > 0) {
      const file = queue.shift();
      const res = await runMochaFile(mochaBin, file);
      results.push(res);
      const status = res.passed ? "PASS" : "FAIL";
      console.log(`${status} ${res.file.relPath} (${formatSec(res.elapsedMs)})`);
    }
  }

  await Promise.all(Array.from({ length: effectiveWorkers }, () => workerLoop()));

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

main().catch((err) => {
  console.error("[run-world-tests]", err.message || err);
  process.exit(1);
});
