/**
 * Fast parallel atomic expansion gym runner (Claim -> Spawn1 -> Handover).
 *
 *   npm run gym:expand
 *   node scripts/gym-expand.js [bot] [--case <id>] [--ticks <n>] [--cpu-price <n>] [--json]
 */
"use strict";

const path = require("path");
const { execFile } = require("child_process");
const { EXPAND_CASES, ALL_CASES, findCase, runClusterCase } = require("../test/sim/expandGyms");
const { DEFAULT_CPU_PRICE, DEFAULT_RCL8_CP_WEIGHT } = require("../test/sim/profit");
const { printTable } = require("../test/sim/gymStrip");

function runParallel(cases, { botPath, ticks, cpuPrice, rcl8CpWeight }) {
  const queue = [...cases];
  const results = new Map();
  const concurrency = Math.min(4, cases.length || 1);

  const worker = () => {
    const c = queue.shift();
    if (!c) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const args = [__filename, botPath, "--one", c.id, String(cpuPrice), String(rcl8CpWeight)];
      if (ticks !== undefined) args.push(String(ticks));
      execFile("node", args, { maxBuffer: 1 << 24 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        const parsed = JSON.parse(stdout.trim().split("\n").pop());
        results.set(c.id, parsed);
        resolve(worker());
      });
    });
  };
  return Promise.all(Array.from({ length: concurrency }, worker)).then(() => cases.map(c => results.get(c.id)));
}

function fmtTick(t) {
  return t === null || t === undefined ? "—" : `${t}t`;
}

function fmtEnergy(n) {
  const v = n || 0;
  return v >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v));
}

function fmtAvgEnergy(n) {
  const v = n || 0;
  return v >= 100000 ? `${Math.round(v / 1000)}k` : String(Math.round(v));
}

function main() {
  const args = process.argv.slice(2);
  let botArg = null;
  let oneArgs = null;
  let caseFilter = null;
  let ticks;
  let cpuPrice = DEFAULT_CPU_PRICE;
  let rcl8CpWeight = DEFAULT_RCL8_CP_WEIGHT;
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node scripts/gym-expand.js [bot] [--case <id>] [--ticks <n>] [--cpu-price <n>] [--rcl8-weight <w>] [--json]"
      );
      return;
    } else if (a === "--one") {
      oneArgs = {
        id: args[++i],
        cpuPrice: Number(args[++i]),
        rcl8CpWeight: Number(args[++i]),
        ticks: args[i + 1] ? Number(args[++i]) : undefined
      };
    } else if (a === "--case") caseFilter = args[++i];
    else if (a === "--ticks") ticks = Number(args[++i]);
    else if (a === "--cpu-price") cpuPrice = Number(args[++i]);
    else if (a === "--rcl8-weight") rcl8CpWeight = Number(args[++i]);
    else if (a === "--json") asJson = true;
    else if (!a.startsWith("--") && !botArg) botArg = a;
  }

  const botPath = path.resolve(botArg || path.resolve(__dirname, "../dist/ops-main.js"));
  if (oneArgs) {
    const spec = findCase(oneArgs.id);
    if (!spec) throw new Error(`Unknown gym case: ${oneArgs.id}`);
    console.log(
      JSON.stringify(
        runClusterCase(spec, {
          botFile: botPath,
          ticks: oneArgs.ticks,
          cpuPrice: oneArgs.cpuPrice,
          rcl8CpWeight: oneArgs.rcl8CpWeight
        })
      )
    );
    return;
  }

  require("./stale-bundle")(botPath);
  const expandMatches = caseFilter
    ? EXPAND_CASES.filter(c => c.id === caseFilter || c.id.includes(caseFilter))
    : EXPAND_CASES;
  const selected =
    caseFilter && !expandMatches.length
      ? ALL_CASES.filter(c => c.id === caseFilter || c.id.includes(caseFilter))
      : expandMatches;
  if (!selected.length) {
    console.error(`No expand gym cases matched "${caseFilter}". Available: ${EXPAND_CASES.map(c => c.id).join(", ")}`);
    process.exit(1);
  }

  const t0 = Date.now();
  runParallel(selected, { botPath, ticks, cpuPrice, rcl8CpWeight })
    .then(rows => {
      const wallSec = ((Date.now() - t0) / 1000).toFixed(1);
      if (asJson) {
        console.log(JSON.stringify({ suite: "expand", wallSec: Number(wallSec), cpuPrice, rcl8CpWeight, rows }, null, 2));
        return;
      }
      printTable(
        `gym:expand (${rows.length} cases, ${wallSec}s wall, P_cpu=${cpuPrice}, w_RCL8=${rcl8CpWeight})`,
        [
          { header: "case", width: 18, value: r => r.id },
          { header: "ticks", width: 5, value: r => r.ticks },
          { header: "shed", width: 6, value: r => fmtTick(r.tUnclaimed) },
          { header: "claim", width: 6, value: r => fmtTick(r.tClaimed) },
          { header: "sp1", width: 6, value: r => fmtTick(r.tSpawnBuilt) },
          { header: "R<8/t", width: 5, value: r => r.rclCpPerTick.toFixed(1) },
          { header: "GCL/t", width: 5, value: r => r.gclPerTick.toFixed(1) },
          { header: "Wtd/t", width: 5, value: r => r.weightedGclPerTick.toFixed(1) },
          { header: "WNet/t", width: 6, value: r => r.netWeightedGclPerTick.toFixed(1) },
          { header: "iCPU", width: 5, value: r => r.intentCpuPerTick.toFixed(2) },
          { header: "clm#", width: 4, value: r => r.claimerSpawns },
          { header: "res#", width: 4, value: r => r.reserverSpawns },
          { header: "lend", width: 4, value: r => r.lentCreeps || 0 },
          { header: "tSent", width: 6, value: r => fmtEnergy(r.terminalSentEnergy) },
          { header: "tSends", width: 6, value: r => r.terminalSends || 0 },
          { header: "tAvg", width: 5, value: r => fmtAvgEnergy(r.terminalAvgEnergySend) },
          { header: "hSent", width: 6, value: r => fmtEnergy(r.haulSentEnergy) },
          { header: "wall", width: 5, value: r => r.wallMsPerTick.toFixed(1) },
          { header: "err", width: 3, value: r => r.errors }
        ],
        rows
      );
    })
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}

if (require.main === module) main();
