/**
 * Decay anatomy: attribute every unit of pile decay to where the pile sat and how it began.
 *
 *   node scripts/decay.js [bot.js] <world> <ticks>     world = rcl<2-5>-<mid|far> | grid-<a|b|c>, then ~1 or ~2 for a jittered draw
 *
 * Prints one JSON line. A pile keeps the label of how it began, so later drops onto the
 * same tile count under the first label: read "tombstone @ home:ctrl" as the controller pile.
 */
const path = require("path");
const { FastSim } = require(path.resolve(__dirname, "../test/sim/fastSim"));
const { bankEnergyOf, bankCredit, profitScore } = require(path.resolve(__dirname, "../test/sim/profit"));
const args = process.argv.slice(2);
const [bot, world, ticksArg] = args.length === 3 ? args : [path.resolve(__dirname, "../dist/ops-main.js"), ...args];
require("./stale-bundle")(path.resolve(bot));
const TICKS = +ticksArg;
const [layoutName, draw = "0"] = world.split("~");
const jitter = ([x, y], i) => [x + ((+draw * (i + 1)) % 3) - (+draw ? 1 : 0), y + ((+draw + i) % 3) - (+draw ? 1 : 0)];
const sim = new FastSim({ botFile: path.resolve(bot), logConsole: false, audit: true });
let rooms, home;
if (layoutName.startsWith("rcl")) {
  const [, lvl, layout] = layoutName.match(/rcl(\d)-(\w+)/);
  const T = Array.from({ length: 50 }, (_, y) => Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join(""));
  const SRC = (layout === "far" ? [[44, 10], [8, 40]] : [[40, 25], [10, 25]]).map(jitter).map(([x, y]) => ({ x, y }));
  const nExt = { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30 }[lvl];
  const exts = Array.from({ length: nExt }, (_, i) => ({ type: "extension", x: 14 + (i % 10) * 2, y: 33 + Math.floor(i / 10) * 2, level: +lvl }));
  sim.addRoom("W0N0", T, [{ type: "controller", x: 25, y: 10, owned: true, level: +lvl, progress: 0 }, ...SRC.map(s => ({ type: "source", ...s })), { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }, ...exts]);
  rooms = ["W0N0"]; home = "W0N0";
} else {
  const terrain = Array.from({ length: 50 }, (_, y) => Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join(""));
  const LAYOUTS = { a: [[10, 10], [40, 10], [10, 40], [40, 40]], b: [[15, 20], [35, 15], [12, 35], [38, 38]], c: [[6, 25], [44, 25], [25, 44], [30, 6]] };
  rooms = []; for (let rx = 0; rx < 3; rx++) for (let ry = 0; ry < 3; ry++) rooms.push(`W${rx}N${ry}`);
  home = "W1N1";
  for (const name of rooms) {
    const h = name === home;
    const objects = [{ type: "controller", x: 25, y: 10, owned: h, level: h ? 1 : 0, progress: 0 }, ...LAYOUTS[layoutName.split("-")[1]].map(jitter).map(([x, y]) => ({ type: "source", x, y }))];
    if (h) objects.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
    sim.addRoom(name, terrain, objects);
  }
}

const near = (a, b, r) => a.room === b.room && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= r;
const kindOf = name => (name || "?").split("_")[0].split(":")[0];
const add = (m, k, v) => { m[k] = (m[k] || 0) + v; };

const origin = {};          // pile id -> origin label
const decayBy = {};         // origin|place -> energy lost
const decayPileSize = [];   // [size, loss]
const tombBorn = {};        // creep kind -> energy carried into tombstones
const tombAge = { old: 0, young: 0 };
const ctrFull = {};         // source id -> ticks its container sat full
let prevTombs = {};
const seenTomb = new Set();

function landmarks(objs) {
  const L = { source: [], controller: [], spawn: [], container: [] };
  for (const o of objs) if (L[o.type]) L[o.type].push(o);
  return L;
}
function place(o, L) {
  const where = o.room === home ? "home" : "remote";
  if (L.source.some(s => near(o, s, 2))) return `${where}:source`;
  if (L.controller.some(c => near(o, c, 3))) return `${where}:ctrl`;
  if (L.spawn.some(s => near(o, s, 3))) return `${where}:spawn`;
  return `${where}:road`;
}

const t0 = Date.now();
const bankStart = bankEnergyOf(sim.roomObjects, home);
let L = landmarks(Object.values(sim.roomObjects));
sim.onPileDecay = (o, before, loss) => {
  const lbl = origin[o._id] || "unknown";
  add(decayBy, `${lbl} @ ${place(o, L)}`, loss);
  decayPileSize.push([before, loss]);
};
const checkpoints = [];
for (let t = 1; t <= TICKS; t++) {
  const objs = Object.values(sim.roomObjects);
  L = landmarks(objs);
  const creeps = objs.filter(o => o.type === "creep");
  const tombs = {};
  for (const o of objs) {
    if (o.type === "tombstone") {
      tombs[`${o.room}:${o.x}:${o.y}`] = o;
      if (!seenTomb.has(o._id)) {
        seenTomb.add(o._id);
        const e = o.store?.energy || 0;
        const k = kindOf(o.creepName || o.creep?.name || o.name);
        add(tombBorn, k, e);
        if (e) add(tombAge, (o.creepTicksToLive ?? 0) <= 1 ? "old" : "young", e);
      }
    }
    if (o.type === "energy" && !origin[o._id]) {
      const key = `${o.room}:${o.x}:${o.y}`;
      if (prevTombs[key] && !tombs[key]) { origin[o._id] = "tombstone"; continue; }
      const src = L.source.find(s => near(o, s, 1));
      if (src) {
        const ctr = L.container.find(c => near(c, src, 1));
        origin[o._id] = !ctr ? "mine:no-container" : ctr.x === o.x && ctr.y === o.y ? "mine:on-container" : "mine:beside-container";
        continue;
      }
      const by = creeps.filter(c => near(c, o, 1)).map(c => kindOf(c.name));
      origin[o._id] = (by[0] ? `drop:${by[0]}` : "drop:?");
    }
  }
  for (const c of L.container) {
    const src = L.source.find(s => near(c, s, 1));
    if (src && (c.store?.energy || 0) >= (c.storeCapacity || 2000) - 50) add(ctrFull, src._id, 1);
  }
  prevTombs = tombs;
  sim.tick();
  if (t % (TICKS / 4) === 0) {
    const s = k => rooms.reduce((a, r) => a + ((sim.audit[r] || {})[k] || 0), 0);
    checkpoints.push({ t, productive: s("upgraded") + s("built"), harvested: s("harvested"), pile: s("pileDecay"), tomb: s("tombstoneDecay"), link: s("linkTax") });
  }
}
const sum = k => rooms.reduce((a, r) => a + ((sim.audit[r] || {})[k] || 0), 0);
const bankEnd = bankEnergyOf(sim.roomObjects, home);
const rcl = sim.roomSummary(home).rcl;
const bCred = Math.round(bankCredit(bankStart, bankEnd, rcl));
const profit = Math.round(profitScore({ cp: sum("upgraded"), built: sum("built"), bankStart, bankEnd, rcl }));
const bucket = [0, 0, 0, 0];
for (const [b, l] of decayPileSize) bucket[b < 100 ? 0 : b < 500 ? 1 : b < 2000 ? 2 : 3] += l;
console.log(JSON.stringify({
  world, ticks: TICKS, secs: Math.round((Date.now() - t0) / 1000),
  harvested: sum("harvested"), productive: sum("upgraded") + sum("built"), profit,
  bankStart, bankEnd, bankCredit: bCred, upgraded: sum("upgraded"), built: sum("built"),
  pileDecay: sum("pileDecay"), tombstoneDecay: sum("tombstoneDecay"), tombstoneToPile: sum("tombstoneToPile"), linkTax: sum("linkTax"),
  spawned: sum("spawnedTotal"), unminedRegen: sum("unminedRegen"),
  decayBy: Object.fromEntries(Object.entries(decayBy).sort((a, b) => b[1] - a[1])),
  decayByPileSize: { "<100": bucket[0], "100-500": bucket[1], "500-2000": bucket[2], ">2000": bucket[3] },
  tombBorn, tombAge, ctrFullTicks: ctrFull, spawnedByOp: Object.assign({}, ...rooms.map(r => (sim.audit[r] || {}).spawnedByOp || {})),
  checkpoints, errors: sim.errors.length
}));
