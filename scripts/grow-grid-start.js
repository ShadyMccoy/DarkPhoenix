/**
 * Grow the world the `grid` race starts from: our four rooms at level 5 with their buildings up and their creeps at work.
 *
 *   node scripts/grow-grid-start.js [bot.js] [--out test/fixtures/race/grid/start.json]
 *
 * The rooms are held at the first point of level 5 while the bot builds, so all four start level.
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3v2, GRID } = require("../test/sim/world3x3v2");

const LEVEL = 5;
const MIN_TICKS = 6000;
const MAX_TICKS = 25000;
/** Everything has stood this long, so the crew is the one that runs the rooms and not the one that built them. */
const SETTLED_TICKS = 1500;
const WANT = { extension: 30, tower: 2, storage: 1, spawn: 1 };

const argv = process.argv.slice(2);
const at = argv.indexOf("--out");
const out = at >= 0 ? argv.splice(at, 2)[1] : path.resolve(__dirname, "../test/fixtures/race/grid/start.json");
const botFile = path.resolve(argv[0] || path.resolve(__dirname, "../dist/ops-main.js"));

const sim = new FastSim({ botFile, gclLevel: GRID.length, logConsole: false });
add3x3v2(sim, { home: "W1N2", claimed: GRID, settled: GRID, homeLevel: LEVEL });
sim.memoryData.claimRooms = false;

const objects = () => Object.values(sim.roomObjects).filter(Boolean);
const held = objects().filter(o => o.type === "controller" && GRID.includes(o.room)).map(o => o._id);
const count = (room, type) => objects().filter(o => o.room === room && o.type === type).length;
const standing = () => GRID.every(room => Object.entries(WANT).every(([type, n]) => count(room, type) >= n));

let ready = 0;
let t = 0;
for (; t < MAX_TICKS && (t < MIN_TICKS || ready < SETTLED_TICKS); t++) {
  sim.tick();
  for (const id of held) sim.roomObjects[id].progress = 0;
  if (t % 10 === 0) ready = standing() ? ready + 10 : 0;
  if (t % 1000 === 0) {
    console.log(t, GRID.map(r => `${r} ext ${count(r, "extension")} tow ${count(r, "tower")} sto ${count(r, "storage")} link ${count(r, "link")}`).join(" | "));
  }
}
for (const room of [...new Set(objects().map(o => o.room))].sort()) {
  const all = objects().filter(o => o.room === room);
  const tally = {};
  for (const o of all) tally[o.type] = (tally[o.type] || 0) + 1;
  const bank = all.find(o => o.type === "storage");
  const reserved = all.find(o => o.type === "controller" && o.reservation);
  console.log(room, bank ? `bank ${bank.store.energy}` : reserved ? "reserved" : "not reserved", JSON.stringify(tally));
}
if (ready < SETTLED_TICKS) {
  console.error(`the rooms are not built after ${t} ticks; nothing saved`);
  process.exit(1);
}
console.log(`saved after ${t} ticks, errors ${sim.errors.length}: ${sim.saveSnapshot(path.resolve(out))}`);
