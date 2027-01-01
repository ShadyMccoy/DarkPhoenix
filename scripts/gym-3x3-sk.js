/**
 * 3x3 SK gym: 6 RCL 5 owned rooms on the left/middle columns and 3 Source Keeper
 * rooms on the right column, with real-style minerals in every room, fast-forward
 * skips (test/sim/fastForward.js), and a synthetic market (test/sim/market.js).
 *
 *   npm run gym:3x3-sk
 *   node scripts/gym-3x3-sk.js [bot.js] [options]
 *
 *   --level <n>        Starting RCL for the 6 owned rooms (default 5)
 *   --until <n>        Stop at this game-time clock (simulated + skipped ticks)
 *   --max-sim <n>      Give up after this many simulated ticks (default 200000)
 *   --settle <n>       Ticks to run after a level-up/spawn event before measuring (default 2000)
 *   --measure <n>      Ticks per measurement window before skipping (default 3000)
 *   --no-skip          Simulate every tick without fast-forwarding
 *   --market <mode>    Synthetic market mode: scale > 0, "sell", "cheap", or "none" (default "1")
 *   --credits <n>      Starting credits when market is enabled
 *   --range <rooms>    Distance to the synthetic energy buyer (default 34)
 *   --depth <share>    Mineral market depth multiplier (default 1)
 *   --seeded           Pre-seed owned rooms with storage, terminal, full ext, labs, and 2nd spawn at RCL7+
 *   --quiet            Suppress progress lines
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3sk, OWNED_ROOMS, SK_ROOMS, ROOM_SPECS } = require("../test/sim/world3x3sk");
const { TOP, ROOM_CP, totalCp, readRooms, lastingRates, planSkip, applySkip } = require("../test/sim/fastForward");
const { syntheticMarket, resolveMarket, purseRate } = require("../test/sim/market");

const SAMPLE_EVERY = 10;
const SHORTEST_SKIP = 500;
const SKIP_PER_MEASURED = 50;
const LONGEST_SKIP = 150000;
const MARGIN_CP = 100;
const BUILDING_SHARE = 0.1;
const POINTS_PER_ENERGY = 1.5;
const RAW_MINERALS = new Set(["H", "O", "U", "L", "K", "Z", "X"]);

const DEFAULTS = {
  level: 5,
  until: Infinity,
  maxSimTicks: 200000,
  settle: 2000,
  longestSettle: 10000,
  settleTrade: 5000,
  measure: 3000,
  skip: true,
  market: "1",
  seeded: false,
  quiet: false
};

const ownedOf = sim => readRooms(sim).filter(r => OWNED_ROOMS.includes(r.room));
const pointsOf = rooms => rooms.reduce((n, r) => n + totalCp(r.level, r.progress), 0);

function readCredits(sim) {
  return sim.credits || 0;
}

function reading(sim, rooms, market) {
  let built = 0;
  const byRoom = {};
  for (const r of rooms) {
    const rb = sim.getEnergyAudit(r.room).built || 0;
    built += rb;
    byRoom[r.room] = { cp: totalCp(r.level, r.progress), bank: r.bank, built: rb };
  }
  return {
    tick: sim.gameTime,
    gcl: sim.user.gcl || 0,
    built,
    intentCpu: sim.intentCpuTotal || 0,
    byRoom,
    purse: market ? market.purse(sim) : null
  };
}

function ratesBetween(a, b) {
  const ticks = Math.max(1, b.tick - a.tick);
  const rooms = {};
  for (const [room, end] of Object.entries(b.byRoom)) {
    const start = a.byRoom[room] || { cp: 0, bank: 0, built: 0 };
    rooms[room] = {
      cp: (end.cp - start.cp) / ticks,
      bank: (end.bank - start.bank) / ticks,
      build: ((end.built || 0) - (start.built || 0)) / ticks
    };
  }
  return {
    ticks,
    gcl: (b.gcl - a.gcl) / ticks,
    built: (b.built - a.built) / ticks,
    intentCpu: (b.intentCpu - a.intentCpu) / ticks,
    rooms
  };
}

function averageRates(windows) {
  const totalTicks = windows.reduce((n, w) => n + w.ticks, 0);
  const rooms = {};
  for (const w of windows) {
    for (const [room, r] of Object.entries(w.rooms)) {
      const acc = (rooms[room] = rooms[room] || { cp: 0, bank: 0, build: 0 });
      acc.cp += r.cp * w.ticks;
      acc.bank += r.bank * w.ticks;
      acc.build += (r.build || 0) * w.ticks;
    }
  }
  for (const r of Object.values(rooms)) {
    r.cp /= totalTicks;
    r.bank /= totalTicks;
    r.build /= totalTicks;
  }
  const avg = key => windows.reduce((n, w) => n + w[key] * w.ticks, 0) / totalTicks;
  return { ticks: totalTicks, gcl: avg("gcl"), built: avg("built"), intentCpu: avg("intentCpu"), rooms };
}

function mineralGroundOf(sim) {
  const out = {};
  for (const o of Object.values(sim.roomObjects)) {
    if (o && o.type === "mineral") out[o.room] = { type: o.mineralType, amount: o.mineralAmount || 0, density: o.density };
  }
  return out;
}

function runGym(opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const botFile = path.resolve(cfg.botFile || path.resolve(__dirname, "../dist/ops-main.js"));
  const trade = cfg.market && cfg.market !== "none"
    ? resolveMarket(cfg.market, { depth: cfg.depth, range: cfg.range, credits: cfg.credits })
    : null;
  const market = trade ? syntheticMarket(trade) : null;

  const sim = new FastSim({ botFile, gclLevel: OWNED_ROOMS.length, logConsole: false, audit: true });
  add3x3sk(sim, { level: cfg.level, seeded: cfg.seeded });
  sim.memoryData.claimRooms = false;
  if (market) market.open(sim);

  const groundStart = mineralGroundOf(sim);
  const say = cfg.quiet ? () => {} : msg => console.log(msg);
  const wallStart = Date.now();
  const synthPeak = {};
  const seenBoosts = new Set();
  const boostsApplied = {};
  let minCredits = market ? readCredits(sim) : 0;

  let simTicks = 0;
  let skipped = 0;
  let skippedCpu = 0;
  const skips = [];
  let rooms = ownedOf(sim);
  let lastEvent = 0;
  let deskEvent = -Infinity;
  let from = null;
  let purseAt = null;
  let windows = [];
  const clock = () => simTicks + skipped;
  const stateKey = list => list.map(r => `${r.level}/${r.spawns}`).join();
  const deskKey = () =>
    market ? Object.values(sim.roomObjects).filter(o => o && (o.type === "lab" || o.type === "terminal")).length : 0;

  let key = stateKey(rooms);
  let desks = deskKey();
  const done = () => cfg.level < TOP && rooms.length > 0 && rooms.every(r => r.level >= TOP);

  while (!done() && simTicks < cfg.maxSimTicks && clock() < cfg.until) {
    sim.tick();
    if (market) {
      market.step(sim);
      const curCredits = readCredits(sim);
      if (curCredits < minCredits) minCredits = curCredits;
    }
    simTicks += 1;
    if (simTicks % SAMPLE_EVERY !== 0) continue;
    const heldCompounds = {};
    for (const o of Object.values(sim.roomObjects)) {
      if (!o || !OWNED_ROOMS.includes(o.room)) continue;
      if (o.type === "creep" && o.user === "bot" && Array.isArray(o.body)) {
        for (const p of o.body) {
          if (!p.boost) continue;
          const bKey = `${o._id}:${p.boost}`;
          if (!seenBoosts.has(bKey)) {
            seenBoosts.add(bKey);
            boostsApplied[p.boost] = (boostsApplied[p.boost] || 0) + 1;
          }
        }
      } else if ((o.type === "storage" || o.type === "terminal" || o.type === "lab") && o.store) {
        for (const [res, amt] of Object.entries(o.store)) {
          if (res !== "energy" && !RAW_MINERALS.has(res) && amt > 0) {
            heldCompounds[res] = (heldCompounds[res] || 0) + amt;
          }
        }
      }
    }
    for (const [res, amt] of Object.entries(heldCompounds)) {
      if (amt > (synthPeak[res] || 0)) synthPeak[res] = amt;
    }
    rooms = ownedOf(sim);

    const now = stateKey(rooms);
    if (now !== key) {
      key = now;
      lastEvent = simTicks;
      from = null;
      windows = [];
      say(`t=${clock()} (sim ${simTicks}) levels ${rooms.map(r => r.level).join("")} spawns ${rooms.map(r => r.spawns).join("")}`);
      continue;
    }
    const nowDesks = deskKey();
    const totalBuildRem = rooms.reduce((n, r) => n + (r.buildRem || 0), 0);
    if (nowDesks !== desks && totalBuildRem === 0) {
      desks = nowDesks;
      deskEvent = lastEvent = simTicks;
      from = null;
      windows = [];
      say(`t=${clock()} (sim ${simTicks}) ${desks} terminals and labs (batch settled)`);
      continue;
    }
    if (!cfg.skip || simTicks - deskEvent < cfg.settleTrade) continue;

    const quiet = simTicks - lastEvent;
    if (quiet < cfg.settle) continue;
    if (!from) {
      from = reading(sim, rooms, market);
      purseAt = from;
      continue;
    }
    if (sim.gameTime - from.tick < cfg.measure) continue;

    const end = reading(sim, rooms, market);
    const sample = ratesBetween(from, end);
    if (sample.built > BUILDING_SHARE * (sample.gcl + sample.built) && quiet < cfg.longestSettle) {
      from = null;
      windows = [];
      continue;
    }
    windows.push(sample);
    const rates = averageRates(windows);
    from = end;
    const lasting = lastingRates(rooms, rates.rooms, SHORTEST_SKIP);
    const credits = market ? purseRate(purseAt.purse, end.purse, end.tick - purseAt.tick) : 0;
    const broke = credits < 0 && readCredits(sim) < -credits * SHORTEST_SKIP;
    if (broke) {
      const all = Object.values(lasting).reduce((n, r) => n + r.cp, 0);
      const left = Math.max(0, 1 + (credits * market.energyPerCredit * POINTS_PER_ENERGY) / Math.max(1e-6, all));
      for (const r of Object.values(lasting)) r.cp *= left;
    }
    const lost = rooms.reduce((n, r) => n + rates.rooms[r.room].cp - lasting[r.room].cp, 0);
    const gclRate = Math.max(0, rates.gcl - lost);
    const skip = planSkip(rooms, lasting, MARGIN_CP);
    if (!skip || skip.ticks < SHORTEST_SKIP) {
      from = null;
      windows = [];
      continue;
    }
    const longest = Math.min(LONGEST_SKIP, SKIP_PER_MEASURED * rates.ticks);
    if (credits < 0 && !broke && readCredits(sim) / -credits < skip.ticks) {
      Object.assign(skip, { ticks: Math.floor(readCredits(sim) / -credits), why: "credits spent" });
    }
    if (skip.ticks > longest) Object.assign(skip, { ticks: longest, why: "measure again" });
    skip.ticks = Math.min(skip.ticks, cfg.until - clock());
    if (skip.ticks <= 0) break;

    from = null;
    windows = [];
    applySkip(sim, lasting, gclRate, skip.ticks);
    if (market && !broke) sim.user.money = Math.max(0, Math.round(sim.user.money + credits * skip.ticks * 1000));
    const builtRate = rooms.reduce((n, r) => n + (lasting[r.room].build || 0), 0);
    skips.push({ at: clock(), ...skip, gclRate: Number(gclRate.toFixed(2)), ...(builtRate > 0 ? { buildRate: Number(builtRate.toFixed(2)) } : {}), ...(market ? { credits: Math.round(credits) } : {}) });
    skipped += skip.ticks;
    skippedCpu += rates.intentCpu * skip.ticks;
    say(`  skipped ${skip.ticks} to ${skip.room} (${skip.why}) at ${gclRate.toFixed(1)} cp/t${builtRate > 0 ? `, ${builtRate.toFixed(1)} build/t` : ""}${market ? `, ${credits.toFixed(0)} cr/t` : ""}`);
  }

  rooms = ownedOf(sim);
  const groundEnd = mineralGroundOf(sim);
  const minerals = {};
  for (const name of [...OWNED_ROOMS, ...SK_ROOMS]) {
    const start = groundStart[name];
    const end = groundEnd[name];
    minerals[name] = {
      type: start.type,
      density: start.density,
      start: start.amount,
      end: end.amount,
      dug: start.amount - end.amount,
      sk: Boolean(ROOM_SPECS[name].sk)
    };
  }

  const skStats = {};
  for (const name of SK_ROOMS) {
    const audit = sim.getEnergyAudit(name);
    const objects = Object.values(sim.roomObjects).filter(o => o && o.room === name);
    skStats[name] = {
      mined: audit.harvested || 0,
      lairs: objects.filter(o => o.type === "keeperLair").length,
      keepersOut: objects.filter(o => o.type === "creep" && o.user === "3").length,
      mineralDug: minerals[name].dug,
      mineral: minerals[name].type
    };
  }

  const landedMinerals = {};
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || !OWNED_ROOMS.includes(o.room)) continue;
    if ((o.type !== "storage" && o.type !== "terminal" && o.type !== "lab") || !o.store) continue;
    for (const [res, amt] of Object.entries(o.store)) {
      if (res !== "energy" && amt > 0) landedMinerals[res] = (landedMinerals[res] || 0) + amt;
    }
  }
  const myOrders = Object.values(sim.marketOrders || {}).filter(o => o && o.user);
  const orders = {
    live: myOrders.filter(o => (o.remainingAmount || 0) > 0).length,
    dead: myOrders.filter(o => (o.remainingAmount || 0) <= 0).length
  };
  const endCredits = market ? Math.round(readCredits(sim)) : 0;

  return {
    finished: done(),
    clock: clock(),
    simTicks,
    skipped,
    skipCount: skips.length,
    skips,
    seconds: Number(((Date.now() - wallStart) / 1000).toFixed(2)),
    cp: pointsOf(rooms),
    needCp: rooms.length * ROOM_CP,
    intentCpu: Number(((sim.intentCpuTotal || 0) + skippedCpu).toFixed(1)),
    rooms,
    minerals,
    landedMinerals,
    synthPeak,
    boostsApplied,
    orders,
    skStats,
    market: market
      ? {
          mode: cfg.market,
          credits: endCredits,
          minCredits: Math.round(minCredits),
          endCredits,
          purse: market.purse(sim)
        }
      : null,
    errors: sim.errors.length,
    firstError: sim.errors[0] || null
  };
}

function parse(argv) {
  const out = { ...DEFAULTS };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--level") out.level = Number(argv[++i]);
    else if (a === "--until") out.until = Number(argv[++i]);
    else if (a === "--max-sim") out.maxSimTicks = Number(argv[++i]);
    else if (a === "--settle") out.settle = Number(argv[++i]);
    else if (a === "--measure") out.measure = Number(argv[++i]);
    else if (a === "--no-skip") out.skip = false;
    else if (a === "--market") out.market = argv[++i];
    else if (a === "--credits") out.credits = Number(argv[++i]);
    else if (a === "--range") out.range = Number(argv[++i]);
    else if (a === "--depth") out.depth = Number(argv[++i]);
    else if (a === "--seeded") out.seeded = true;
    else if (a === "--quiet") out.quiet = true;
    else positional.push(a);
  }
  if (positional[0]) out.botFile = positional[0];
  return out;
}

if (require.main === module) {
  const cfg = parse(process.argv.slice(2));
  const res = runGym(cfg);
  console.log(
    `\n3x3-sk gym: clock=${res.clock} (sim ${res.simTicks}, skipped ${res.skipped} in ${res.skipCount} jumps) ` +
    `${res.finished ? "FINISHED" : "STOPPED"} in ${res.seconds}s, errors=${res.errors}`
  );
  console.log("Owned rooms (left & middle columns):");
  for (const r of res.rooms) {
    const m = res.minerals[r.room];
    console.log(`  ${r.room}: RCL${r.level} progress=${r.progress} spawns=${r.spawns} bank=${r.bank} mineral=${m.type}(d${m.density}) dug=${m.dug}`);
  }
  console.log("SK rooms (right column):");
  for (const [name, s] of Object.entries(res.skStats)) {
    console.log(`  ${name}: mined=${s.mined} lairs=${s.lairs} keepers=${s.keepersOut} mineral=${s.mineral} dug=${s.mineralDug}`);
  }
  console.log(`Landed minerals: ${JSON.stringify(res.landedMinerals)}`);
  console.log(`Synth peak: ${JSON.stringify(res.synthPeak)} | Boosts applied: ${JSON.stringify(res.boostsApplied)}`);
  console.log(`Orders: live=${res.orders.live} dead=${res.orders.dead}`);
  if (res.market) {
    console.log(
      `Market (${res.market.mode}): credits=${res.market.endCredits} (min=${res.market.minCredits}), stock=${Math.round(res.market.purse.stock)}`
    );
  }
  if (res.firstError) console.error("First error:", res.firstError);
}

module.exports = { parse, runGym, DEFAULTS };
