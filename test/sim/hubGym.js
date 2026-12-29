/**
 * Rooms where a spawn waits for energy, each run alone under the real bot.
 *
 *   dry      the bank gets more than the bodies cost, but haulers to the controller empty it: a reserve cures this
 *   starved  the control for `dry`: most haulers pass the bank by, so there is no surplus and a reserve cures little
 *   walk     the bank is full and the extensions stand in rows away from the filler's lanes: only the walk is left
 *   lanes    the control for `walk`: the same room with its extensions on the lanes, which should not wait
 *   real     the busy single room of `board:v2`, from its saved world
 *
 * A small room starts with a loaded spawn, one filler and a miner and hauler per source; the bot hires the rest. Its
 * creeps live `life` ticks instead of 1500, so it replaces as many bodies as a big room does. The planner does not know
 * that, so points a tick there say little by themselves: compare two bots, or a run with and without a float.
 */
"use strict";

const path = require("path");
const { FastSim } = require("./fastSim");
const { BORDERED_TERRAIN, roomName, body, extensions, towers, runGymStrip } = require("./gymStrip");
const { sacLayout } = require("./fillerStrip");
const { lendFloat, whyWaiting } = require("./hubFloat");

const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const CTRL = { x: 25, y: 9 };
const SOURCES = [
  { x: 8, y: 44 },
  { x: 42, y: 44 },
  { x: 44, y: 30 },
  { x: 5, y: 30 },
  { x: 44, y: 12 }
];
const EXTENSIONS = { 4: 20, 5: 30, 6: 40 };
const WARMUP = 500;
const TICKS = 900;

/** `sources` feed the bank, which starts with `stock`. `world` is a saved world, measured in `room`. */
const CASES = [
  { id: "D1", cause: "dry", name: "5 sources", rcl: 5, sources: 5, stock: 0, life: 1000 },
  { id: "D2", cause: "dry", name: "4 sources", rcl: 5, sources: 4, stock: 0, life: 800 },
  { id: "D3", cause: "dry", name: "5 sources", rcl: 6, sources: 5, stock: 0, life: 800 },
  { id: "N1", cause: "starved", name: "3 sources", rcl: 5, sources: 3, stock: 0, life: 900 },
  { id: "W1", cause: "walk", name: "rows, life 500", rcl: 4, sources: 4, stock: 60000, life: 500, rows: true },
  { id: "W2", cause: "walk", name: "rows, life 900", rcl: 4, sources: 4, stock: 60000, life: 900, rows: true },
  { id: "L1", cause: "lanes", name: "lanes, life 500", rcl: 4, sources: 4, stock: 60000, life: 500 },
  { id: "L2", cause: "lanes", name: "lanes, life 900", rcl: 4, sources: 4, stock: 60000, life: 900 },
  { id: "R5", cause: "real", name: "busy room", rcl: 5, world: "3x3v2-rcl5-ss.json", room: "W1N1" },
  { id: "R6", cause: "real", name: "busy room", rcl: 6, world: "3x3v2-rcl6-ss.json", room: "W1N1" }
];
const REAL_TICKS = 2000;

const besideBank = s => ({ x: s.x + Math.sign(BANK.x - s.x), y: s.y + Math.sign(BANK.y - s.y) });
const sourcesOf = c => SOURCES.slice(0, c.sources);
/** Lives left at the start, spread over one life. */
const ttlOf = (c, k, n) => WARMUP + Math.round(((k + 1) * Math.max(200, c.life - WARMUP)) / (n + 1)) + 37 * (c.draw || 0);

function buildRoom(c, i, room) {
  const exts = c.rows
    ? extensions(EXTENSIONS[c.rcl], c.rcl)
    : sacLayout(room, CTRL, sourcesOf(c), BANK)
        .extensions.slice(0, EXTENSIONS[c.rcl])
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: c.rcl, energy: 50 }));
  const crew = 2 * c.sources + 1;
  return [
    { _id: `c${i}`, type: "controller", ...CTRL, owned: true, level: c.rcl, progress: 0 },
    { type: "spawn", name: `Spawn${i}`, ...SPAWN, energy: 300 - 15 * (c.draw || 0) },
    { type: "storage", ...BANK, energy: c.stock },
    { type: "container", x: CTRL.x, y: CTRL.y + 2, energy: 500, freezeDecay: true },
    ...exts,
    ...towers(c.rcl),
    { type: "creep", name: `f${i}`, body: body(0, 6, 6), x: BANK.x - 1, y: BANK.y, ttl: ttlOf(c, 0, crew) },
    ...sourcesOf(c).flatMap((s, k) => [
      { _id: `s${i}_${k}`, type: "source", ...s },
      { type: "container", ...besideBank(s), energy: 500, freezeDecay: true },
      { type: "creep", name: `m${i}_${k}`, body: body(5, 1, 3), ...besideBank(s), ttl: ttlOf(c, 2 * k + 1, crew) },
      { type: "creep", name: `h${i}_${k}`, body: body(0, 12, 12), x: 21 + k, y: 27, ttl: ttlOf(c, 2 * k + 2, crew) }
    ])
  ];
}

function crewJobs(c, i, room) {
  const creeps = { [`f${i}`]: { job: `fill:spawn:${room}`, arrived: true } };
  sourcesOf(c).forEach((_, k) => {
    creeps[`m${i}_${k}`] = { job: `mine:src:s${i}_${k}`, arrived: true };
    creeps[`h${i}_${k}`] = { job: `haul:src:s${i}_${k}->spawn:${room}` };
  });
  return { creeps };
}

/** Counts why the spawn of `room` waits, tick by tick, and lends its bank `float`. */
function watcher(room, float) {
  const loan = { debt: 0 };
  const seen = { empty: 0, carrying: 0, saving: 0, idle: 0, ticks: 0 };
  return {
    seen,
    lend: sim => lendFloat(sim, room, float, loan),
    look: sim => {
      const why = whyWaiting(sim, room);
      if (why) seen[why]++;
      if (Object.values(sim.roomObjects).some(o => o && o.room === room && o.type === "spawn" && !o.off && !o.spawning)) seen.idle++;
      seen.ticks++;
    }
  };
}

function runSmall(botFile, c, float) {
  const watch = watcher(roomName(0), float);
  const born = new Set();
  const { rooms, errors } = runGymStrip({
    botFile,
    cases: [c],
    ticks: WARMUP + TICKS,
    terrain: BORDERED_TERRAIN,
    buildRoom,
    initMemory: crewJobs,
    keepSites: new Set(),
    onTick: (sim, t) => {
      for (const o of Object.values(sim.roomObjects)) {
        if (!o || o.type !== "creep" || o.spawning || born.has(o.name)) continue;
        born.add(o.name);
        o.ageTime = Math.min(o.ageTime, sim.gameTime + c.life);
      }
      if (t > WARMUP) watch.look(sim);
      watch.lend(sim);
    }
  });
  return { seen: watch.seen, cpEt: rooms[0].cpEt, errors: errors.length };
}

function runReal(botFile, c, float) {
  const file = path.resolve(__dirname, "../fixtures", c.world);
  const sim = FastSim.loadSnapshot(file, { botFile, logConsole: false, audit: true });
  const watch = watcher(c.room, float);
  let points = 0;
  sim.onCreepAction = (creep, action, delta) => {
    if (action === "upgradeController") points -= delta;
  };
  const warmup = 100 + 150 * (c.draw || 0);
  for (let t = 1; t <= warmup + REAL_TICKS; t++) {
    watch.lend(sim);
    sim.tick();
    if (t === warmup) points = 0;
    if (t > warmup) watch.look(sim);
  }
  return { seen: watch.seen, cpEt: points / REAL_TICKS, errors: sim.errors.length };
}

/** One room. `float` lends its bank that much: the most a reserve of that size could do. `draw` shifts the start. */
function runHubRoom(botFile, given, { float = 0, draw = 0 } = {}) {
  const c = { ...given, draw };
  const { seen, cpEt, errors } = (c.world ? runReal : runSmall)(botFile, c, float);
  const share = k => seen[k] / seen.ticks;
  return {
    id: c.id,
    cause: c.cause,
    label: `RCL${c.rcl} ${c.name}`,
    draw,
    float,
    empty: share("empty"),
    carrying: share("carrying"),
    saving: share("saving"),
    idle: share("idle"),
    cpEt,
    errors
  };
}

module.exports = { CASES, runHubRoom };
