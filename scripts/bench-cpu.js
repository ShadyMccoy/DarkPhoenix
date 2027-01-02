#!/usr/bin/env node
/**
 * Measure per-tick bot CPU breakdown on saved FastSim snapshots.
 *
 *   node scripts/bench-cpu.js [--fixture <path>] [--ticks 100] [--warmup 20] [--json]
 *   node scripts/bench-cpu.js [dist/ops-main.js] [--snap <path>] [--ticks 100] [--shut ...] [--profile 50]
 *
 * When no prebuilt JS bundle is passed, src/ops/main.ts is bundled in memory via esbuild
 * with non-invasive phase timing wrappers around buildNodeGraph, planRoom, pickSpawn,
 * runOp, and resolveTraffic. No files in src/ are modified.
 *
 * Intents are reported separately from script ms (the server charges 0.2 CPU per intent).
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const inspector = require("inspector");
const path = require("path");
const esbuild = require("esbuild");
const { FastSim } = require("../test/sim/fastSim");

const ROOT = path.resolve(__dirname, "..");
const MAIN_PATH = path.resolve(ROOT, "src/ops/main.ts");
const DEFAULT_FIXTURES = [
  "test/fixtures/3x3v2-rcl7-ss.json",
  "test/fixtures/race/2x2/stage-44.97.json",
  "test/fixtures/race/grid/start.json"
];
const PHASES = ["buildNodeGraph", "planRoom", "pickSpawn", "runOp", "resolveTraffic"];
const PHASE_IMPORTS = [
  { from: "./nodes", name: "buildNodeGraph", alias: "__benchBuildNodeGraph", phase: "buildNodeGraph" },
  { from: "./kinds", name: "runOp", alias: "__benchRunOp", phase: "runOp" },
  { from: "./planner", name: "planRoom", alias: "__benchPlanRoom", phase: "planRoom" },
  { from: "./planner", name: "pickSpawn", alias: "__benchPickSpawn", phase: "pickSpawn" },
  { from: "./traffic", name: "resolveTraffic", alias: "__benchResolveTraffic", phase: "resolveTraffic" }
];
const SHOWN = 40;

function parseArgs(argv) {
  const opts = {
    bundle: null,
    fixtures: [],
    ticks: 100,
    warmup: 20,
    json: false,
    fog: true,
    cpuLimit: 272,
    bucket: 0,
    profileFrom: Infinity,
    shuts: []
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (i === 0 && arg && !arg.startsWith("--")) {
      opts.bundle = path.resolve(arg);
    } else if (arg === "--fixture" || arg === "--snap") {
      const value = argv[++i];
      if (!value) throw new Error(`Missing path for ${arg}`);
      for (const part of value.split(",").filter(Boolean)) opts.fixtures.push(part);
    } else if (arg === "--ticks") {
      opts.ticks = Number(argv[++i]);
    } else if (arg === "--warmup") {
      opts.warmup = Number(argv[++i]);
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--no-fog") {
      opts.fog = false;
    } else if (arg === "--budget") {
      opts.budget = true;
    } else if (arg === "--cpu-limit") {
      opts.cpuLimit = Number(argv[++i]);
    } else if (arg === "--bucket") {
      opts.bucket = Number(argv[++i]);
    } else if (arg === "--profile") {
      opts.profileFrom = Number(argv[++i]);
    } else if (arg === "--shut") {
      const value = argv[++i] || "";
      opts.shuts = value
        .split(",")
        .filter(Boolean)
        .map(s => s.split(":"));
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!Number.isInteger(opts.ticks) || opts.ticks <= 0) {
    throw new Error(`--ticks must be a positive integer (got ${opts.ticks})`);
  }
  if (!Number.isInteger(opts.warmup) || opts.warmup < 0) {
    throw new Error(`--warmup must be a non-negative integer (got ${opts.warmup})`);
  }
  if (opts.fixtures.length === 0) opts.fixtures = DEFAULT_FIXTURES.slice();
  return opts;
}

function instrumentMain(source) {
  let out = source;
  const helpers = [
    'declare const __bench: { now(): number; begin(): void; add(phase: string, dt: number): void; end(total: number): void };'
  ];
  for (const { from, name, alias, phase } of PHASE_IMPORTS) {
    const escapedFrom = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const importRe = new RegExp(`(import\\s*\\{[^}]*?)\\b${name}\\b([^}]*\\}\\s*from\\s*["']${escapedFrom}["'];)`);
    if (!importRe.test(out)) {
      throw new Error(`bench-cpu: could not locate import '${name}' from '${from}' in src/ops/main.ts`);
    }
    out = out.replace(importRe, `$1${name} as ${alias}$2`);
    helpers.push(
      `const ${name} = ((...args: any[]) => { const t0 = __bench.now(); try { return (${alias} as any)(...args); } finally { __bench.add("${phase}", __bench.now() - t0); } }) as typeof ${alias};`
    );
  }
  const anchor = "export const loop = keepMemory(tick);";
  if (!out.includes(anchor)) {
    throw new Error("bench-cpu: could not locate loop export in src/ops/main.ts");
  }
  const wrapped = [
    ...helpers,
    "const __benchTick = keepMemory(tick);",
    "export const loop = (): void => {",
    "  __bench.begin();",
    "  const t0 = __bench.now();",
    "  try {",
    "    __benchTick();",
    "  } finally {",
    "    __bench.end(__bench.now() - t0);",
    "  }",
    "};"
  ].join("\n");
  return out.replace(anchor, wrapped);
}

async function buildInstrumentedBundle(minify) {
  const mainAbs = path.resolve(MAIN_PATH);
  const plugin = {
    name: "bench-cpu-instrument",
    setup(build) {
      build.onLoad({ filter: /[/\\]src[/\\]ops[/\\]main\.ts$/ }, args => {
        if (path.resolve(args.path) !== mainAbs) return null;
        const source = fs.readFileSync(args.path, "utf8");
        return {
          contents: instrumentMain(source),
          loader: "ts",
          resolveDir: path.dirname(args.path)
        };
      });
    }
  };
  const result = await esbuild.build({
    entryPoints: [mainAbs],
    bundle: true,
    platform: "node",
    format: "cjs",
    minify,
    write: false,
    plugins: [plugin]
  });
  return result.outputFiles[0].text;
}

function mean(values) {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function stat(values) {
  if (values.length === 0) return { mean: 0, p50: 0, p95: 0, min: 0, max: 0 };
  const sorted = values.slice().sort((a, b) => a - b);
  const pick = p => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  return {
    mean: mean(values),
    p50: pick(50),
    p95: pick(95),
    min: sorted[0],
    max: sorted[sorted.length - 1]
  };
}

function hash(what) {
  return crypto.createHash("sha1").update(JSON.stringify(what)).digest("hex").slice(0, 10);
}

function costs({ nodes, samples, timeDeltas }) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const parent = new Map();
  for (const n of nodes) for (const c of n.children || []) parent.set(c, n.id);
  const nameOf = id => {
    const { functionName, url, lineNumber } = byId.get(id).callFrame;
    return `${functionName || "-"} ${path.basename(url)}:${lineNumber + 1}`;
  };
  const sums = new Map();
  samples.forEach((id, i) => {
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) seen.add(nameOf(at));
    for (const name of seen) sums.set(name, (sums.get(name) || 0) + timeDeltas[i] / 1000);
  });
  return [...sums].sort((a, b) => b[1] - a[1]).slice(0, SHOWN);
}

function summarize(meta, samples) {
  const totalValues = samples.map(s => s.total);
  const totalStats = stat(totalValues);
  const totalMean = totalStats.mean;
  const phases = {};

  if (meta.instrumented) {
    for (const phase of PHASES) {
      const vals = samples.map(s => s[phase]);
      const calls = samples.map(s => (s.calls && s.calls[phase]) || 0);
      const st = stat(vals);
      phases[phase] = {
        mean: st.mean,
        p50: st.p50,
        p95: st.p95,
        sharePct: totalMean > 0 ? (st.mean / totalMean) * 100 : 0,
        callsPerTick: mean(calls)
      };
    }
    const otherVals = samples.map(s => s.other);
    const otherSt = stat(otherVals);
    phases.other = {
      mean: otherSt.mean,
      p50: otherSt.p50,
      p95: otherSt.p95,
      sharePct: totalMean > 0 ? (otherSt.mean / totalMean) * 100 : 0,
      callsPerTick: null
    };
  }
  phases.total = {
    mean: totalStats.mean,
    p50: totalStats.p50,
    p95: totalStats.p95,
    sharePct: 100,
    callsPerTick: null
  };

  const replanSamples = meta.instrumented ? samples.filter(s => ((s.calls && s.calls.planRoom) || 0) > 0) : [];
  const nonReplanSamples = meta.instrumented ? samples.filter(s => ((s.calls && s.calls.planRoom) || 0) === 0) : [];
  const planRoomCalls = replanSamples.reduce((n, s) => n + ((s.calls && s.calls.planRoom) || 0), 0);
  const replanTotalSt = stat(replanSamples.map(s => s.total));
  const replanPhaseSt = stat(replanSamples.map(s => s.planRoom));
  const nonReplanTotalSt = stat(nonReplanSamples.map(s => s.total));
  const intentSt = stat(samples.map(s => s.intentCpu));

  return {
    fixture: meta.fixture,
    bundle: meta.bundle,
    instrumented: meta.instrumented,
    ticks: samples.length,
    warmup: meta.warmup,
    fog: meta.fog,
    cpuLimit: meta.cpuLimit,
    bucket: meta.bucket,
    total: totalStats,
    phases,
    replans: meta.instrumented
      ? {
          ticks: replanSamples.length,
          calls: planRoomCalls,
          replanTick: {
            totalMean: replanTotalSt.mean,
            totalP50: replanTotalSt.p50,
            totalP95: replanTotalSt.p95,
            planRoomMean: replanPhaseSt.mean,
            planRoomP50: replanPhaseSt.p50,
            planRoomP95: replanPhaseSt.p95
          },
          nonReplanTick: {
            ticks: nonReplanSamples.length,
            totalMean: nonReplanTotalSt.mean,
            totalP50: nonReplanTotalSt.p50,
            totalP95: nonReplanTotalSt.p95
          }
        }
      : null,
    intentCpu: { mean: intentSt.mean, p50: intentSt.p50, p95: intentSt.p95 },
    plansHash: meta.plansHash,
    creepsHash: meta.creepsHash,
    errors: meta.errors,
    profile: meta.profile || null
  };
}

function formatSummary(report) {
  const fmt = n => n.toFixed(3).padStart(7);
  const fmtPct = n => `${n.toFixed(1)}%`.padStart(6);
  const lines = [
    `=== bench-cpu: ${report.fixture} (ticks=${report.ticks}, warmup=${report.warmup}, fog=${report.fog}, instrumented=${report.instrumented}) ===`,
    `${"Phase".padEnd(16)}  ${"mean ms".padStart(7)}  ${"p50 ms".padStart(7)}  ${"p95 ms".padStart(7)}  ${"share".padStart(6)}  ${"calls/t".padStart(8)}`,
    `${"-".repeat(16)}  ${"-".repeat(7)}  ${"-".repeat(7)}  ${"-".repeat(7)}  ${"-".repeat(6)}  ${"-".repeat(8)}`
  ];
  const order = report.instrumented ? [...PHASES, "other", "total"] : ["total"];
  for (const name of order) {
    const p = report.phases[name];
    const calls = p.callsPerTick === null ? "-".padStart(8) : p.callsPerTick.toFixed(2).padStart(8);
    lines.push(`${name.padEnd(16)}  ${fmt(p.mean)}  ${fmt(p.p50)}  ${fmt(p.p95)}  ${fmtPct(p.sharePct)}  ${calls}`);
  }
  if (report.replans) {
    const r = report.replans;
    lines.push("");
    lines.push(`Replan split: ${r.ticks}/${report.ticks} replan ticks (${r.calls} planRoom calls)`);
    if (r.ticks > 0) {
      lines.push(
        `  replan ticks:     total mean ${r.replanTick.totalMean.toFixed(3)}  p50 ${r.replanTick.totalP50.toFixed(3)}  p95 ${r.replanTick.totalP95.toFixed(3)}` +
          ` | planRoom mean ${r.replanTick.planRoomMean.toFixed(3)}  p50 ${r.replanTick.planRoomP50.toFixed(3)}  p95 ${r.replanTick.planRoomP95.toFixed(3)}`
      );
    }
    if (r.nonReplanTick.ticks > 0) {
      lines.push(
        `  non-replan ticks: total mean ${r.nonReplanTick.totalMean.toFixed(3)}  p50 ${r.nonReplanTick.totalP50.toFixed(3)}  p95 ${r.nonReplanTick.totalP95.toFixed(3)} (${r.nonReplanTick.ticks} ticks)`
      );
    }
  }
  lines.push(
    `Intent CPU/tick: mean ${report.intentCpu.mean.toFixed(2)}  p50 ${report.intentCpu.p50.toFixed(2)}  p95 ${report.intentCpu.p95.toFixed(2)}`
  );
  lines.push(
    `Check: plans ${report.plansHash}  creeps ${report.creepsHash}  errors ${report.errors}`
  );
  if (report.profile) {
    lines.push("");
    lines.push("Profile (ms/tick inclusive):");
    for (const [name, msPerTick] of report.profile) {
      lines.push(`${msPerTick.toFixed(2).padStart(8)}  ${name}`);
    }
  }
  if (report.opCpuBudgetText) {
    lines.push("");
    lines.push(report.opCpuBudgetText);
  }
  return lines.join("\n");
}

function makeBenchTracker() {
  const baseNs = process.hrtime.bigint();
  let cur = null;
  let calls = null;
  let last = null;
  return {
    now() {
      return Number(process.hrtime.bigint() - baseNs) / 1e6;
    },
    begin() {
      cur = { buildNodeGraph: 0, planRoom: 0, pickSpawn: 0, runOp: 0, resolveTraffic: 0 };
      calls = { buildNodeGraph: 0, planRoom: 0, pickSpawn: 0, runOp: 0, resolveTraffic: 0 };
    },
    add(phase, dt) {
      if (!cur) return;
      cur[phase] += dt;
      calls[phase] += 1;
    },
    end(total) {
      if (!cur) return;
      let sum = 0;
      for (let i = 0; i < PHASES.length; i++) sum += cur[PHASES[i]];
      last = {
        total,
        buildNodeGraph: cur.buildNodeGraph,
        planRoom: cur.planRoom,
        pickSpawn: cur.pickSpawn,
        runOp: cur.runOp,
        resolveTraffic: cur.resolveTraffic,
        other: Math.max(0, total - sum),
        calls
      };
      cur = null;
      calls = null;
    },
    take() {
      const out = last;
      last = null;
      return out;
    }
  };
}

async function runFixture(fixture, botCode, opts) {
  const fixturePath = path.resolve(fixture);
  const instrumented = !opts.bundle;
  const timedSuffix = instrumented
    ? ""
    : `\n;{const run=module.exports.loop;module.exports={loop:()=>{const from=__now();try{run();}finally{__spent.ms=__now()-from;}}};}`;

  const sim = FastSim.loadSnapshot(fixturePath, {
    botCode: botCode + timedSuffix,
    fog: opts.fog,
    cpuLimit: opts.cpuLimit,
    bucket: opts.bucket,
    deterministicCpu: !opts.budget
  });

  const baseNs = process.hrtime.bigint();
  const tracker = instrumented ? makeBenchTracker() : null;
  const spent = { ms: 0 };
  if (instrumented) {
    sim.globals.__bench = tracker;
  } else {
    sim.globals.__spent = spent;
    sim.globals.__now = () => Number(process.hrtime.bigint() - baseNs) / 1e6;
  }

  let session = null;
  let post = null;
  if (opts.profileFrom < opts.warmup + opts.ticks) {
    session = new inspector.Session();
    session.connect();
    post = (method, params) =>
      new Promise((done, failed) => session.post(method, params, (e, got) => (e ? failed(e) : done(got))));
  }

  const samples = [];
  const budgetSamples = [];
  const totalRun = opts.warmup + opts.ticks;
  for (let t = 0; t < totalRun; t++) {
    if (opts.budget && t === opts.warmup && sim.globals?.opsLedger) {
      for (const room of Object.keys(sim.globals.opsLedger)) delete sim.globals.opsLedger[room];
    }
    for (const [at, room, on] of opts.shuts) {
      if (Number(at) !== t) continue;
      const rooms = sim.memoryData.opsRooms;
      rooms[room] = { ...rooms[room], closedUntil: on === "0" ? 0 : 1e9 };
    }
    if (post && t === opts.profileFrom) {
      await post("Profiler.enable");
      await post("Profiler.start");
    }
    const { intentCpu } = sim.tick();
    if (t < opts.warmup) {
      if (tracker) tracker.take();
      continue;
    }
    if (opts.budget && sim.globals?.opsLastCpuSample) {
      const s = sim.globals.opsLastCpuSample();
      if (s) budgetSamples.push({ ...s });
    }
    if (tracker) {
      const sample = tracker.take();
      if (sample) samples.push({ ...sample, intentCpu });
      else samples.push({ total: 0, buildNodeGraph: 0, planRoom: 0, pickSpawn: 0, runOp: 0, resolveTraffic: 0, other: 0, calls: {}, intentCpu });
    } else {
      samples.push({ total: spent.ms, intentCpu });
    }
  }

  let profile = null;
  if (post) {
    const { profile: raw } = await post("Profiler.stop");
    const profiledTicks = Math.max(1, totalRun - opts.profileFrom);
    profile = costs(raw).map(([name, sum]) => [name, sum / profiledTicks]);
    session.disconnect();
  }

  let budgetReport = null;
  if (opts.budget) {
    require("../test/register-esbuild");
    const { formatOpCpuBudgetReport, summarizeOpCpuBudget, varianceSnapshot } = require("../src/ops/cpu");
    const snapVar = varianceSnapshot(sim.globals?.opsVariance, sim.globals?.opsLedger);
    const opsCpu = sim.memoryData?.opsCpu || {};
    const summary = summarizeOpCpuBudget(snapVar, budgetSamples, {
      limit: opts.cpuLimit,
      resets: opsCpu.resets || 0,
      skippedTicks: opsCpu.skippedTicks || 0,
      errors: (opsCpu.errors || []).length
    });
    budgetReport = { summary, text: formatOpCpuBudgetReport(summary) };
  }

  const creeps = Object.values(sim.roomObjects)
    .filter(o => o.type === "creep" && o.user === "bot")
    .map(o => [o.name, o.room, o.x, o.y, o.store.energy])
    .sort();

  const out = summarize(
    {
      fixture,
      bundle: opts.bundle ? path.relative(ROOT, opts.bundle) || opts.bundle : "src/ops/main.ts (esbuild instrumented)",
      instrumented,
      warmup: opts.warmup,
      fog: opts.fog,
      cpuLimit: opts.cpuLimit,
      bucket: opts.bucket,
      plansHash: hash(sim.globals?.opsPlans ?? sim.memoryData?.opsPlans),
      creepsHash: hash(creeps),
      errors: sim.errors.length,
      profile
    },
    samples
  );
  if (budgetReport) {
    out.opCpuBudget = budgetReport.summary;
    out.opCpuBudgetText = budgetReport.text;
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const botCode = opts.bundle
    ? fs.readFileSync(opts.bundle, "utf8")
    : await buildInstrumentedBundle(opts.profileFrom === Infinity);

  const reports = [];
  for (const fixture of opts.fixtures) {
    reports.push(await runFixture(fixture, botCode, opts));
  }

  if (opts.json) {
    const payload = reports.length === 1 ? reports[0] : { results: reports };
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(reports.map(formatSummary).join("\n\n"));
  }
}

module.exports = {
  PHASES,
  DEFAULT_FIXTURES,
  parseArgs,
  instrumentMain,
  mean,
  percentile,
  summarize,
  formatSummary
};

if (require.main === module) {
  main().then(() => process.exit(0)).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
