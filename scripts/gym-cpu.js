/**
 * Large-world CPU scaling & profiling gym (5x5 world, 13 owned colonies, 12 remotes).
 *
 * Generate a representative stored snapshot (simmed ahead once):
 *   npm run gym:cpu:snap
 *   node scripts/gym-cpu.js --save [path] [--grow 1500] [--level 5] [--owned <n|csv>]
 *
 * Profile 50-250 ticks from the saved snapshot using scripts/bench-cpu.js:
 *   npm run gym:cpu
 *   node scripts/gym-cpu.js [--snap test/fixtures/5x5-cpu.json] [--ticks 100] [--warmup 20] [--profile 20] [--json]
 *
 * Extra flags when profiling are passed straight through to bench-cpu.js.
 */
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { add5x5cpu, HUB_ROOMS, REMOTE_ROOMS } = require("../test/sim/world5x5cpu");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_SNAP = path.resolve(ROOT, "test/fixtures/5x5-cpu.json");
const DEFAULT_BOT = path.resolve(ROOT, "dist/ops-main.js");
const BENCH_CPU = path.resolve(__dirname, "bench-cpu.js");

function resolveOwned(spec) {
  if (!spec) return HUB_ROOMS;
  if (spec === "all") return [...HUB_ROOMS, ...REMOTE_ROOMS];
  if (/^\d+$/.test(spec)) {
    const n = Number(spec);
    if (n <= HUB_ROOMS.length) return HUB_ROOMS.slice(0, n);
    return [...HUB_ROOMS, ...REMOTE_ROOMS].slice(0, n);
  }
  return spec.split(",").map(s => s.trim()).filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    mode: "profile",
    snap: DEFAULT_SNAP,
    botFile: DEFAULT_BOT,
    grow: 1500,
    level: 5,
    hold: true,
    owned: null,
    ticks: 100,
    warmup: 20,
    logEvery: 250,
    benchArgs: []
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--save") {
      opts.mode = "save";
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        opts.snap = path.resolve(next);
        i++;
      }
    } else if (a === "--snap") {
      opts.snap = path.resolve(argv[++i]);
    } else if (a === "--bot") {
      opts.botFile = path.resolve(argv[++i]);
    } else if (a === "--grow") {
      opts.grow = Number(argv[++i]);
    } else if (a === "--level") {
      opts.level = Number(argv[++i]);
    } else if (a === "--no-hold") {
      opts.hold = false;
    } else if (a === "--owned") {
      opts.owned = argv[++i];
    } else if (a === "--ticks") {
      opts.ticks = Number(argv[++i]);
    } else if (a === "--warmup") {
      opts.warmup = Number(argv[++i]);
    } else if (a === "--log-every") {
      opts.logEvery = Number(argv[++i]);
    } else if (a === "--json" || a === "--no-fog" || a === "--budget") {
      opts.benchArgs.push(a);
    } else if (a === "--profile" || a === "--cpu-limit" || a === "--bucket") {
      opts.benchArgs.push(a, argv[++i]);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

function summarizeWorld(sim) {
  const objects = Object.values(sim.roomObjects).filter(Boolean);
  let creeps = 0;
  let extensions = 0;
  let storages = 0;
  let spawns = 0;
  let links = 0;
  let sites = 0;
  let ownedRooms = 0;
  for (const o of objects) {
    if (o.type === "creep" && o.user === "bot") creeps++;
    else if (o.type === "extension") extensions++;
    else if (o.type === "storage") storages++;
    else if (o.type === "spawn") spawns++;
    else if (o.type === "link") links++;
    else if (o.type === "constructionSite") sites++;
    else if (o.type === "controller" && o.user === "bot") ownedRooms++;
  }
  return { ownedRooms, creeps, spawns, extensions, storages, links, sites };
}

function saveSnapshot(opts) {
  const owned = resolveOwned(opts.owned);
  const sim = new FastSim({
    botFile: opts.botFile,
    gclLevel: owned.length,
    logConsole: false
  });
  add5x5cpu(sim, { level: opts.level, owned });
  sim.memoryData.claimRooms = false;

  const heldIds = opts.hold
    ? Object.values(sim.roomObjects)
        .filter(o => o && o.type === "controller" && o.user === "bot")
        .map(o => o._id)
    : [];

  const t0 = Date.now();
  let windowStart = t0;
  for (let t = 1; t <= opts.grow; t++) {
    sim.tick();
    for (const id of heldIds) sim.roomObjects[id].progress = 0;
    if (t % opts.logEvery === 0 || t === opts.grow) {
      const now = Date.now();
      const msPerTick = (now - windowStart) / (t % opts.logEvery === 0 ? opts.logEvery : t % opts.logEvery);
      windowStart = now;
      const s = summarizeWorld(sim);
      console.log(
        `t=${t}/${opts.grow}  ${msPerTick.toFixed(1)} ms/t  owned=${s.ownedRooms} creeps=${s.creeps} ` +
          `ext=${s.extensions} sto=${s.storages} links=${s.links} sites=${s.sites} err=${sim.errors.length}`
      );
    }
  }

  fs.mkdirSync(path.dirname(opts.snap), { recursive: true });
  const outFile = sim.saveSnapshot(opts.snap);
  const bytes = fs.statSync(outFile).size;
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `saved ${path.relative(ROOT, outFile)} (${(bytes / 1024).toFixed(1)} KB) after ${opts.grow} ticks in ${elapsed}s, errors=${sim.errors.length}`
  );
  if (sim.errors.length > 0) console.error("First error:", sim.errors[0]);
  return { outFile, bytes, stats: summarizeWorld(sim), errors: sim.errors.length };
}

function runProfile(opts) {
  if (!fs.existsSync(opts.snap)) {
    throw new Error(`Snapshot not found: ${opts.snap}\nGenerate one first with: npm run gym:cpu:snap`);
  }
  const sim = FastSim.loadSnapshot(opts.snap, { botFile: opts.botFile, logConsole: false });
  const s = summarizeWorld(sim);
  if (!opts.benchArgs.includes("--json")) {
    console.log(
      `5x5-cpu snapshot: ${path.relative(ROOT, opts.snap)} (tick=${sim.gameTime}, owned=${s.ownedRooms}, ` +
        `creeps=${s.creeps}, spawns=${s.spawns}, ext=${s.extensions}, sto=${s.storages}, links=${s.links})`
    );
  }
  const args = [
    BENCH_CPU,
    "--fixture", opts.snap,
    "--ticks", String(opts.ticks),
    "--warmup", String(opts.warmup),
    ...opts.benchArgs
  ];
  const res = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status || 1);
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === "save") saveSnapshot(opts);
  else runProfile(opts);
}

module.exports = { parseArgs, resolveOwned, summarizeWorld, saveSnapshot, DEFAULT_SNAP };
