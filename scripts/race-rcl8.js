/**
 * The empire score: how many ticks until every room of the world is level 8.
 *
 *   npm run race:rcl8                              full race in the 2x2 (long: run it in the background)
 *   node scripts/race-rcl8.js [bot.js] [options]
 *
 *   --world 2x2|3x3|grid   Four rooms and 7 sources, or nine and 14; both start in a corner (default 2x2).
 *                          grid: the nine rooms, of which only every other one is ours; the other five can only be mined.
 *                          Starts at level 5, built and staffed (scripts/grow-grid-start.js)
 *   --draw <n>             Start with slightly less spawn energy, for a second opinion (default 0)
 *   --settle <n>           Ticks to run after a level-up or new spawn before measuring (default 2000)
 *   --measure <n>          Ticks the rates are measured over (default 3000)
 *   --max-sim <n>          Give up after this many simulated ticks (default 400000)
 *   --no-skip              Simulate every tick, to check the skips against
 *   --until <n>            Stop at this tick of game time
 *   --resume               Go on from the last saved state of this version
 *   --version <tag>        Name of the run (default: git short hash)
 *   --market <mode>        Other players trade (test/sim/market.js); minerals cost this many times the saved books.
 *                          We start without credits, so minerals are paid with our own energy and ore.
 *                          "sell": they buy, but sell no minerals, which leaves trading without boosts.
 *                          "cheap": low-price abundant market (scale 0.01, depth 10, 1M starting credits) for boost hill-climbing
 *   --credits <n>          Override starting credits when --market is enabled
 *   --range <rooms>        How far the energy buyer is, whose shipping we pay (default 34)
 *   --depth <share>        How much of the minerals trades against the saved books (default 1)
 *
 *   npm run race:sprint                            the short version, for every change
 *   node scripts/race-rcl8.js [bot.js] --sprint [--draws 3] [--compare records/sprint-2x2-<version>.json]
 *   node scripts/race-rcl8.js --save-stages        full race that also rewrites the sprint's starting worlds
 *
 * After each level-up the world runs until it has settled, the rate of every room is measured, and
 * the wait for the next event is skipped by arithmetic (test/sim/fastForward.js).
 *
 * The sprint starts from worlds saved along a full race (test/fixtures/race), measures how fast the
 * bot makes points in each, and adds up points in the leg / rate. It assumes the bot arrives at each
 * stage with the same world, so it ranks changes; only the full race is a score.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync, execFile } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3v2, HOME, CORNER, QUAD, GRID } = require("../test/sim/world3x3v2");
const { TOP, ROOM_CP, totalCp, readRooms, lastingRates, planSkip, applySkip } = require("../test/sim/fastForward");
const { syntheticMarket, resolveMarket, purseRate } = require("../test/sim/market");
const { applyColonyJitter } = require("./audit-gcl");

const RECORDS_DIR = path.resolve(__dirname, "../records");
const STAGES_DIR = path.resolve(__dirname, "../test/fixtures/race");
const WORLDS = {
  "2x2": { home: HOME, rooms: QUAD },
  "3x3": { home: CORNER },
  grid: { home: "W1N2", claimed: GRID, gclLevel: GRID.length, goal: GRID, start: "grid/start.json" }
};
const SOURCE_ET = 10;
/**
 * Percent of the points of a full race from which the next settled world is saved as a stage. Settled
 * is the point: right after a level-up a bot spends its bank, and that burst is not the leg's rate.
 */
const STAGE_PCTS = [0.5, 2, 6, 15, 35, 50, 75, 85];
const SPRINT_WARMUP = 2000;
const SPRINT_TICKS = 3000;
const SPRINT_LONGEST = 20000;
/** One tick of measuring speaks for this many ticks: of a leg in the sprint, of a skip in the race. */
const LEG_PER_MEASURED = 100;
const SKIP_PER_MEASURED = 50;
const LONGEST_SKIP = 150000;
const LONG_SKIP = 30000;
const CONFIRM_SPREAD = 0.04;
const MARGIN_CP = 100;
/** The most points an energy makes, so a purse that shrinks is charged in full. */
const POINTS_PER_ENERGY = 1.5;
const SHORTEST_SKIP = 500;
/** Building still takes over this share of the energy spent: not settled yet. */
const BUILDING_SHARE = 0.1;
const SAMPLE_EVERY = 10;

const DEFAULTS = {
  settle: 2000,
  measure: 3000,
  longestSettle: 10000,
  settleTrade: 15000,
  waitForSpawns: 15000,
  maxSimTicks: 400000,
  until: Infinity,
  skip: true,
  confirmLong: true
};

const gclOf = sim => sim.user.gcl || 0;
const goalRooms = (sim, goal) => readRooms(sim).filter(r => !goal || goal.includes(r.room));
const pointsOf = rooms => rooms.reduce((n, r) => n + totalCp(r.level, r.progress), 0);

function reading(sim, rooms) {
  let built = 0;
  for (const r of rooms) built += sim.getEnergyAudit(r.room).built || 0;
  return {
    tick: sim.gameTime,
    gcl: gclOf(sim),
    built,
    intentCpu: sim.intentCpuTotal || 0,
    byRoom: Object.fromEntries(rooms.map(r => [r.room, { cp: totalCp(r.level, r.progress), bank: r.bank }]))
  };
}

function sortCounts(map) {
  const out = {};
  for (const key of Object.keys(map).sort()) {
    if (map[key] > 0) out[key] = map[key];
  }
  return out;
}

function emptyBoostBucket() {
  return { terminals: 0, labs: 0, boostedCreeps: 0, boostedParts: 0, byCompound: {}, minerals: {} };
}

/**
 * Pure read-only boost/lab/terminal/mineral telemetry for the given goal rooms.
 * Zero entries are omitted from `byCompound` and `minerals` to keep JSON compact.
 */
function readBoostTelemetry(sim, roomNames) {
  const goalSet = roomNames ? new Set(roomNames) : null;
  const ownerId = sim && sim.user && sim.user._id ? sim.user._id : null;
  const total = emptyBoostBucket();
  const byRoom = {};
  if (goalSet) {
    for (const room of goalSet) byRoom[room] = emptyBoostBucket();
  }

  const objects = sim && sim.roomObjects ? Object.values(sim.roomObjects) : [];
  for (const o of objects) {
    if (!o || !o.room) continue;
    if (goalSet && !goalSet.has(o.room)) continue;
    if (ownerId && o.user && o.user !== ownerId) continue;
    let bucket = byRoom[o.room];
    if (!bucket) bucket = byRoom[o.room] = emptyBoostBucket();

    if (o.type === "terminal" || o.type === "lab") {
      if (o.type === "terminal") {
        bucket.terminals += 1;
        total.terminals += 1;
      } else {
        bucket.labs += 1;
        total.labs += 1;
      }
      if (o.store) {
        for (const [res, amount] of Object.entries(o.store)) {
          if (res === "energy" || !(amount > 0) || !Number.isFinite(amount)) continue;
          bucket.minerals[res] = (bucket.minerals[res] || 0) + amount;
          total.minerals[res] = (total.minerals[res] || 0) + amount;
        }
      }
    } else if (o.type === "creep" && Array.isArray(o.body)) {
      if (o.hits !== undefined && o.hits <= 0) continue;
      let hasBoost = false;
      for (const part of o.body) {
        if (!part || !part.boost || part.hits <= 0) continue;
        hasBoost = true;
        bucket.boostedParts += 1;
        total.boostedParts += 1;
        bucket.byCompound[part.boost] = (bucket.byCompound[part.boost] || 0) + 1;
        total.byCompound[part.boost] = (total.byCompound[part.boost] || 0) + 1;
      }
      if (hasBoost) {
        bucket.boostedCreeps += 1;
        total.boostedCreeps += 1;
      }
    }
  }

  const sortedRooms = {};
  for (const room of Object.keys(byRoom).sort()) {
    const b = byRoom[room];
    sortedRooms[room] = {
      terminals: b.terminals,
      labs: b.labs,
      boostedCreeps: b.boostedCreeps,
      boostedParts: b.boostedParts,
      byCompound: sortCounts(b.byCompound),
      minerals: sortCounts(b.minerals)
    };
  }
  return {
    terminals: total.terminals,
    labs: total.labs,
    boostedCreeps: total.boostedCreeps,
    boostedParts: total.boostedParts,
    byCompound: sortCounts(total.byCompound),
    minerals: sortCounts(total.minerals),
    byRoom: sortedRooms
  };
}

function readCredits(sim) {
  if (sim && Number.isFinite(sim.credits)) return Number(sim.credits.toFixed(2));
  if (sim && sim.user && Number.isFinite(sim.user.money)) return Number((sim.user.money / 1000).toFixed(2));
  return null;
}

function formatBoostSummary(boosts, credits) {
  const parts = [`labs=${boosts.labs}`, `term=${boosts.terminals}`, `creeps=${boosts.boostedCreeps}`];
  const compounds = Object.entries(boosts.byCompound || {}).filter(([, n]) => n > 0);
  if (compounds.length) parts.push(`(${compounds.map(([k, n]) => `${k}:${n}`).join(",")})`);
  const mins = Object.entries(boosts.minerals || {}).filter(([, n]) => n > 0);
  if (mins.length) parts.push(`min=[${mins.map(([k, n]) => `${k}:${n}`).join(",")}]`);
  if (credits !== undefined && credits !== null) parts.push(`credits=${credits.toLocaleString()}`);
  return `boosts: ${parts.join(" ")}`;
}

function ratesBetween(a, b) {
  const ticks = Math.max(1, b.tick - a.tick);
  const rooms = {};
  for (const [room, now] of Object.entries(b.byRoom)) {
    const was = a.byRoom[room];
    rooms[room] = { cp: (now.cp - was.cp) / ticks, bank: (now.bank - was.bank) / ticks };
  }
  return {
    ticks,
    rooms,
    gcl: (b.gcl - a.gcl) / ticks,
    built: (b.built - a.built) / ticks,
    intentCpu: (b.intentCpu - a.intentCpu) / ticks
  };
}

function averageRates(list) {
  const totalTicks = list.reduce((n, r) => n + r.ticks, 0);
  const rooms = {};
  for (const room of Object.keys(list[0].rooms)) {
    rooms[room] = {
      cp: list.reduce((n, r) => n + r.rooms[room].cp * r.ticks, 0) / totalTicks,
      bank: list.reduce((n, r) => n + r.rooms[room].bank * r.ticks, 0) / totalTicks
    };
  }
  return {
    ticks: totalTicks,
    rooms,
    gcl: list.reduce((n, r) => n + r.gcl * r.ticks, 0) / totalTicks,
    built: list.reduce((n, r) => n + r.built * r.ticks, 0) / totalTicks,
    intentCpu: list.reduce((n, r) => n + r.intentCpu * r.ticks, 0) / totalTicks
  };
}

/** A race world at its first tick, and the rooms that must reach level 8 (all of them when undefined). */
function buildWorld(world, simOptions) {
  const { gclLevel = 30, goal, start, ...layout } = WORLDS[world];
  if (start) return { sim: FastSim.loadSnapshot(path.join(STAGES_DIR, start), simOptions), goal };
  const sim = new FastSim({ ...simOptions, gclLevel });
  add3x3v2(sim, layout);
  if (goal) sim.memoryData.claimRooms = false;
  return { sim, goal };
}

/** Run `sim` until every room is level 8. `state` carries a race over a restart. */
function race(sim, options = {}) {
  const opt = { ...DEFAULTS, ...options };
  const state = opt.state || { simTicks: 0, skipped: 0, skippedCpu: 0, levels: {}, spawns: {}, skips: [] };
  const say = opt.say || (() => undefined);
  const intentBefore = state.intentCpu || 0;
  const wallStart = Date.now();
  let rooms = goalRooms(sim, opt.goal);
  let lastEvent = state.simTicks;
  let from = null;
  let windows = [];
  const { market } = opt;
  const read = () => ({ ...reading(sim, rooms), purse: market ? market.purse(sim) : null });
  let purseAt = null;
  const clock = () => state.simTicks + state.skipped;
  const stateKey = list => list.map(r => `${r.level}/${r.spawns}`).join();
  /** A skip builds nothing and fills no stock, so with a market it waits until new labs have had time to work. */
  const deskKey = () => (market ? Object.values(sim.roomObjects).filter(o => o && (o.type === "lab" || o.type === "terminal")).length : 0);
  let key = stateKey(rooms);
  let desks = deskKey();
  let deskEvent = state.deskEvent === undefined ? -Infinity : state.deskEvent;
  const done = () => rooms.length > 0 && rooms.every(r => r.level >= TOP);

  while (!done() && state.simTicks < opt.maxSimTicks && clock() < opt.until) {
    sim.tick();
    if (market) market.step(sim);
    state.simTicks += 1;
    if (state.simTicks % SAMPLE_EVERY !== 0) continue;
    rooms = goalRooms(sim, opt.goal);

    const now = stateKey(rooms);
    if (now !== key) {
      key = now;
      lastEvent = state.simTicks;
      from = null;
      windows = [];
      for (const r of rooms) {
        if (r.spawns > 0 && state.spawns[r.room] === undefined) state.spawns[r.room] = clock();
        const seen = (state.levels[r.room] = state.levels[r.room] || {});
        for (let l = 1; l <= r.level; l++) if (seen[l] === undefined) seen[l] = clock();
      }
      say(`t=${clock()} (simulated ${state.simTicks}) levels ${rooms.map(r => r.level).join("")} spawns ${rooms.map(r => r.spawns).join("")}`);
      state.intentCpu = intentBefore + (sim.intentCpuTotal || 0);
      if (opt.save) opt.save(sim, state);
      continue;
    }
    if (deskKey() !== desks) {
      desks = deskKey();
      deskEvent = lastEvent = state.deskEvent = state.simTicks;
      from = null;
      windows = [];
      say(`t=${clock()} (simulated ${state.simTicks}) ${desks} terminals and labs`);
      continue;
    }
    if (!opt.skip || state.simTicks - deskEvent < opt.settleTrade) continue;

    const quiet = state.simTicks - lastEvent;
    if (quiet < opt.settle) continue;
    if (!from) {
      from = read();
      purseAt = from;
      continue;
    }
    if (sim.gameTime - from.tick < opt.measure) continue;

    const end = read();
    const sample = ratesBetween(from, end);
    if (sample.built > BUILDING_SHARE * (sample.gcl + sample.built) && quiet < opt.longestSettle) {
      from = null;
      windows = [];
      continue;
    }
    if (rooms.some(r => r.spawns === 0) && quiet < opt.waitForSpawns) {
      from = null;
      windows = [];
      continue;
    }
    windows.push(sample);
    const rates = averageRates(windows);
    from = end;
    const lasting = lastingRates(rooms, rates.rooms, SHORTEST_SKIP);
    const credits = market ? purseRate(purseAt.purse, end.purse, end.tick - purseAt.tick) : 0;
    const broke = credits < 0 && sim.credits < -credits * SHORTEST_SKIP;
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
    if (credits < 0 && !broke && sim.credits / -credits < skip.ticks) {
      Object.assign(skip, { ticks: Math.floor(sim.credits / -credits), why: "credits spent" });
    }
    if (skip.ticks > longest) Object.assign(skip, { ticks: longest, why: "measure again" });
    if (opt.confirmLong && skip.ticks >= LONG_SKIP && windows.length < 3) {
      if (windows.length === 1) continue;
      const g0 = windows[0].gcl;
      const g1 = windows[1].gcl;
      const mean = (g0 + g1) / 2;
      if (mean > 0 && Math.abs(g0 - g1) / mean > CONFIRM_SPREAD) continue;
    }
    from = null;
    windows = [];
    skip.ticks = Math.min(skip.ticks, opt.until - clock());
    const pct = (100 * pointsOf(rooms)) / (rooms.length * ROOM_CP);
    const next = STAGE_PCTS[state.stages || 0];
    if (opt.saveStage && next !== undefined && pct >= next) {
      state.stages = STAGE_PCTS.filter(p => p <= pct).length;
      opt.saveStage(sim, Number(pct.toFixed(2)));
    }
    applySkip(sim, lasting, gclRate, skip.ticks);
    if (market && !broke) sim.user.money = Math.max(0, Math.round(sim.user.money + credits * skip.ticks * 1000));
    state.skips.push({ at: clock(), ...skip, gclRate: Number(gclRate.toFixed(2)), ...(market ? { credits: Math.round(credits) } : {}) });
    state.skipped += skip.ticks;
    state.skippedCpu += rates.intentCpu * skip.ticks;
    say(`  skipped ${skip.ticks} to ${skip.room} (${skip.why}) at ${gclRate.toFixed(1)} points/t, ${rates.intentCpu.toFixed(1)} intent CPU/t${market ? `, ${credits.toFixed(0)} credits/t` : ""}`);
    state.intentCpu = intentBefore + (sim.intentCpuTotal || 0);
    if (opt.save) opt.save(sim, state);
  }

  rooms = goalRooms(sim, opt.goal);
  const cp = pointsOf(rooms);
  const need = rooms.length * ROOM_CP;
  const sources = Object.values(sim.roomObjects).filter(o => o && o.type === "source").length;
  const finished = done();
  const intentCpu = intentBefore + (sim.intentCpuTotal || 0) + state.skippedCpu;
  const topAt = rooms.map(r => (state.levels[r.room] || {})[TOP]).filter(t => t !== undefined);
  const boosts = readBoostTelemetry(sim, rooms.map(r => r.room));
  const credits = market ? readCredits(sim) : null;
  return {
    finished,
    score: finished ? clock() : null,
    ticks: clock(),
    simTicks: state.simTicks,
    skipped: state.skipped,
    donePct: Number(((100 * cp) / need).toFixed(1)),
    floor: Math.ceil(need / (sources * SOURCE_ET)),
    roomsAtTop: topAt.length,
    firstTop: topAt.length ? Math.min(...topAt) : null,
    intentCpuPerTick: Number((intentCpu / Math.max(1, clock())).toFixed(2)),
    levels: state.levels,
    spawns: state.spawns,
    skips: state.skips,
    rooms,
    boosts,
    ...(credits !== null ? { credits } : {}),
    errors: sim.errors.length,
    wallSec: Math.round((Date.now() - wallStart) / 1000)
  };
}

const stageFiles = world =>
  fs.existsSync(path.join(STAGES_DIR, world))
    ? fs.readdirSync(path.join(STAGES_DIR, world)).filter(f => /^stage-[\d.]+\.json$/.test(f)).sort((a, b) => stagePct(a) - stagePct(b))
    : [];
const stagePct = file => Number(/stage-([\d.]+)\.json$/.exec(file)[1]);

/** Points towards level 8 a tick that last: less what rooms, finished ones included, take out of banks. */
function sprintRate(rooms, rates) {
  const own = Object.values(lastingRates(rooms, rates, Infinity)).reduce((n, r) => n + r.cp, 0);
  const finished = rooms.filter(r => r.level >= TOP).reduce((n, r) => n + rates[r.room].bank, 0);
  return Math.max(0, own + Math.min(0, finished));
}

const sprintWindow = (points, rate) =>
  Math.min(SPRINT_LONGEST, Math.max(SPRINT_TICKS, Math.ceil(points / Math.max(1e-6, rate) / LEG_PER_MEASURED)));

/** Measures one saved world, for longer the longer the leg it speaks for would last. */
function sprintOne(bot, world, stage, draw) {
  const sim = FastSim.loadSnapshot(path.join(STAGES_DIR, world, stage), { botFile: bot, logConsole: false, audit: true });
  applyColonyJitter(sim, draw);
  for (let i = 0; i < SPRINT_WARMUP; i++) sim.tick();
  const { goal } = WORLDS[world];
  const from = reading(sim, goalRooms(sim, goal));
  const need = goalRooms(sim, goal).length * ROOM_CP;
  const leg = legShare(stageFiles(world), stage) * need;
  let rooms, rates;
  do {
    for (let i = 0; i < 1000; i++) sim.tick();
    rooms = goalRooms(sim, goal);
    rates = ratesBetween(from, reading(sim, rooms));
  } while (rates.ticks < sprintWindow(leg, sprintRate(rooms, rates.rooms)));
  const points = sprintRate(rooms, rates.rooms);
  const bank = Object.values(rates.rooms).reduce((n, r) => n + r.bank, 0);
  return { stage, draw, need, ticks: rates.ticks, points, built: rates.built, bank, intentCpu: rates.intentCpu, errors: sim.errors.length };
}

/** The part of a race a stage speaks for: from its own share of the points up to the next stage's. */
function legShare(stages, stage) {
  const i = stages.indexOf(stage);
  const from = i === 0 ? 0 : stagePct(stage);
  const to = i + 1 < stages.length ? stagePct(stages[i + 1]) : 100;
  return (to - from) / 100;
}

/** Ticks a whole race would take at the measured rates; each stage speaks for the leg up to the next one. */
function sprintTicks(stages, rateOf, all) {
  return stages.reduce((sum, stage) => sum + (legShare(stages, stage) * all) / Math.max(1e-6, rateOf(stage)), 0);
}

/** Faster only if every draw is faster and the gain is larger than the spread between draws. */
function judge(base, cand) {
  const gains = cand.map((t, i) => (base[i] - t) / base[i]);
  const mean = gains.reduce((a, b) => a + b, 0) / gains.length;
  const spread = Math.max(...gains) - Math.min(...gains);
  const clear = gains.length > 1 && Math.abs(mean) > spread / 2;
  const verdict = clear && gains.every(g => g > 0) ? "faster" : clear && gains.every(g => g < 0) ? "slower" : "tie";
  return { verdict, mean, spread };
}

async function sprint(bot, version, world, draws, compare) {
  const stages = stageFiles(world);
  if (!stages.length) throw new Error(`no stage worlds in test/fixtures/race/${world}; make them with --save-stages`);
  const queue = [];
  for (const stage of [...stages].reverse()) for (let draw = 0; draw < draws; draw++) queue.push([stage, draw]);
  const rows = [];
  const started = Date.now();
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [stage, draw] = job;
      rows.push(
        await new Promise((resolve, reject) =>
          execFile("node", [__filename, bot, "--sprint-one", world, stage, String(draw)], { maxBuffer: 1 << 24 }, (err, out, errOut) =>
            err ? reject(new Error(errOut || err.message)) : resolve(JSON.parse(out.trim().split("\n").pop()))
          )
        )
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, require("os").cpus().length) }, worker));

  const mean = (list, of) => list.reduce((n, x) => n + of(x), 0) / list.length;
  console.log(`sprint ${world} ${version}, ${draws} draws, ${Math.round((Date.now() - started) / 1000)}s`);
  console.log("from % | points/t by draw         | measured | built/t | bank/t | intent CPU/t | errors");
  for (const stage of stages) {
    const mine = rows.filter(x => x.stage === stage).sort((a, b) => a.draw - b.draw);
    console.log(
      `${String(stagePct(stage)).padStart(6)} | ${mine.map(x => x.points.toFixed(1).padStart(6)).join("  ").padEnd(24)} | ${String(Math.round(mean(mine, x => x.ticks))).padStart(8)} | ` +
        `${mean(mine, x => x.built).toFixed(1).padStart(7)} | ${mean(mine, x => x.bank).toFixed(1).padStart(6)} | ` +
        `${mean(mine, x => x.intentCpu).toFixed(1).padStart(12)} | ${mine.reduce((n, x) => n + x.errors, 0)}`
    );
  }
  const ticks = Array.from({ length: draws }, (_, draw) =>
    Math.round(sprintTicks(stages, stage => rows.find(x => x.stage === stage && x.draw === draw).points, rows[0].need))
  );
  console.log(`estimated race: ${ticks.map(t => `${Math.round(t / 1000)}k`).join(", ")} ticks (ranks changes; the full race is the score)`);
  if (compare) {
    const base = JSON.parse(fs.readFileSync(path.resolve(compare), "utf8"));
    if (base.world !== world || base.stages.join() !== stages.join()) throw new Error("the base was measured from other stage worlds; run it again");
    const n = Math.min(base.ticks.length, ticks.length);
    const { verdict, mean: gain, spread } = judge(base.ticks.slice(0, n), ticks.slice(0, n));
    console.log(`against ${base.version}: ${verdict} (${(100 * gain).toFixed(1)}% fewer ticks, spread ${(100 * spread).toFixed(1)}%)`);
  }
  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const out = path.join(RECORDS_DIR, `sprint-${world}-${version}.json`);
  fs.writeFileSync(out, JSON.stringify({ version, world, stages, ticks, rows }, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), out)}`);
}

function parse(argv) {
  const out = { world: "2x2", draw: 0, draws: 3, race: {} };
  const numbers = { "--settle": "settle", "--measure": "measure", "--max-sim": "maxSimTicks", "--until": "until" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (numbers[a]) out.race[numbers[a]] = Number(argv[++i]);
    else if (a === "--world") out.world = argv[++i];
    else if (a === "--market") out.market = argv[++i];
    else if (a === "--credits") out.credits = Number(argv[++i]);
    else if (a === "--depth") out.depth = Number(argv[++i]);
    else if (a === "--range") out.range = Number(argv[++i]);
    else if (a === "--draw") out.draw = Number(argv[++i]);
    else if (a === "--version") out.version = argv[++i];
    else if (a === "--no-skip") out.race.skip = false;
    else if (a === "--no-confirm") out.race.confirmLong = false;
    else if (a === "--resume") out.resume = true;
    else if (a === "--save-stages") out.saveStages = true;
    else if (a === "--sprint") out.sprint = true;
    else if (a === "--sprint-one") out.sprintOne = [argv[++i], argv[++i], Number(argv[++i])];
    else if (a === "--draws") out.draws = Number(argv[++i]);
    else if (a === "--compare") out.compare = argv[++i];
    else if (!a.startsWith("--") && !out.bot) out.bot = a;
    else throw new Error(`unknown option ${a}; the header of scripts/race-rcl8.js lists them`);
  }
  if (!WORLDS[out.world]) throw new Error("--world is 2x2, 3x3 or grid");
  if (out.credits !== undefined && (!(out.credits >= 0) || !Number.isFinite(out.credits))) {
    throw new Error("--credits must be a non-negative finite number");
  }
  if (out.market !== undefined) {
    if (out.sprint) throw new Error("the sprint's stage worlds were grown without a market; race instead");
    out.trade = resolveMarket(out.market, { depth: out.depth, range: out.range, credits: out.credits });
  }
  return out;
}

function gitVersion() {
  const git = cmd => execSync(`git ${cmd}`).toString().trim();
  return git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
}

function main() {
  const args = parse(process.argv.slice(2));
  const bot = path.resolve(args.bot || path.resolve(__dirname, "../dist/ops-main.js"));
  if (args.sprintOne) return void console.log(JSON.stringify(sprintOne(bot, ...args.sprintOne)));
  require("./stale-bundle")(bot);
  const version = args.version || gitVersion();
  if (args.sprint) {
    sprint(bot, version, args.world, args.draws, args.compare).catch(err => {
      console.error(err.message);
      process.exit(1);
    });
    return;
  }
  const trade = args.trade
    ? `-m${args.market}${args.depth ? `x${args.depth}` : ""}${args.range ? `r${args.range}` : ""}${
        args.credits !== undefined ? `c${args.credits}` : ""
      }`
    : "";
  const name = `race-rcl8-${args.world}${trade}-${version}${args.draw ? `-d${args.draw}` : ""}`;
  fs.mkdirSync(RECORDS_DIR, { recursive: true });
  const file = ext => path.join(RECORDS_DIR, `${name}${ext}`);
  const { goal } = WORLDS[args.world];
  const simOptions = { botFile: bot, logConsole: false, audit: true };

  const market = args.trade && syntheticMarket(args.trade);
  let sim;
  let state;
  if (args.resume) {
    state = JSON.parse(fs.readFileSync(file("-state.json"), "utf8"));
    sim = FastSim.loadSnapshot(file("-world.json"), simOptions);
  } else {
    sim = buildWorld(args.world, simOptions).sim;
    applyColonyJitter(sim, args.draw);
  }
  if (market) market.open(sim, { setCredits: !args.resume });
  if (args.saveStages) {
    fs.mkdirSync(path.join(STAGES_DIR, args.world), { recursive: true });
    if (!args.resume) for (const f of stageFiles(args.world)) fs.unlinkSync(path.join(STAGES_DIR, args.world, f));
  }
  const result = race(sim, {
    ...args.race,
    goal,
    state,
    market,
    saveStage: args.saveStages && ((world, pct) => world.saveSnapshot(path.join(STAGES_DIR, args.world, `stage-${pct}.json`))),
    say: line => console.log(line),
    save: (world, at) => {
      world.saveSnapshot(file("-world.json"));
      fs.writeFileSync(file("-state.json"), JSON.stringify(at));
    }
  });
  const record = { bench: `rcl8-${args.world}${trade}`, version, date: new Date().toISOString().slice(0, 10), draw: args.draw, ...result };
  fs.writeFileSync(file(".json"), JSON.stringify(record, null, 2) + "\n");
  console.log(
    result.finished
      ? `every room level 8 at tick ${result.score.toLocaleString()}`
      : `not finished: ${result.roomsAtTop} of ${result.rooms.length} rooms level 8, ${result.donePct}% of the points by tick ${result.ticks.toLocaleString()}`
  );
  console.log(
    `floor ${result.floor.toLocaleString()} | simulated ${result.simTicks.toLocaleString()} in ${result.wallSec}s | ` +
      `${result.skips.length} skips | intent CPU ${result.intentCpuPerTick}/t | errors ${result.errors}`
  );
  console.log(formatBoostSummary(result.boosts, result.credits));
  console.log(`wrote ${path.relative(process.cwd(), file(".json"))}`);
}

module.exports = {
  race,
  buildWorld,
  parse,
  ratesBetween,
  averageRates,
  readBoostTelemetry,
  readCredits,
  formatBoostSummary,
  LONGEST_SKIP,
  LONG_SKIP,
  CONFIRM_SPREAD,
  sprintTicks,
  sprintRate,
  sprintWindow,
  judge
};

if (require.main === module) main();
