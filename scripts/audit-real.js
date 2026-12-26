/**
 * The champion audit on captured real rooms: RCL1 cold start, 300e spawn, score = CP + built + bank credit.
 *
 *   node scripts/audit-real.js <bot.js> <home> [ticks] [spot] [all|nokeepers|home]
 *
 * One run, one JSON line. spot is best|mid|src (scripts/spawn-spots.js); nokeepers leaves the source-keeper rooms out;
 * home is the home room alone, all a bot without scouts sees on a live shard (FastSim shows every loaded room).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { bankEnergyOf, profitScore } = require("../test/sim/profit");
const { rank, ROOMS } = require("./spawn-spots");

const BLOCKS = {
  shard0: ["W7S25", "W7S26", "W8S25", "W8S26", "W6S25", "W6S26"],
  shard1: ["W42N22", "W42N23", "W42N24", "W43N22", "W43N23", "W43N24", "W44N22", "W44N23", "W44N24"],
  shard3: ["W1N4", "W1N5", "W1N6", "W2N4", "W2N5", "W2N6", "W3N4", "W3N5", "W3N6"]
};
const KEEPER_ROOMS = ["W6S25", "W6S26", "W44N24"];
const KEPT = ["source", "controller", "keeperLair"];

function addReal(sim, home, spot, world) {
  const [shard, block] = Object.entries(BLOCKS).find(([, names]) => names.includes(home));
  const rooms = block.filter(r => world === "all" || r === home || (world === "nokeepers" && !KEEPER_ROOMS.includes(r)));
  for (const room of rooms) {
    const { terrain, objects } = JSON.parse(fs.readFileSync(path.join(ROOMS, `${shard}-${room}.json`), "utf8"));
    const owned = room === home;
    const points = objects
      .filter(o => KEPT.includes(o.type))
      .map(o => (o.type === "controller" ? { ...o, owned, level: owned ? 1 : 0, progress: 0 } : { ...o }));
    if (owned) {
      const at = rank(terrain, points.filter(p => p.type !== "keeperLair"))[spot];
      if (!at) throw new Error(`${home} has no '${spot}' spawn spot`);
      points.push({ type: "spawn", name: "Spawn1", x: at.x, y: at.y, energy: 300 });
    }
    sim.addRoom(room, terrain, points);
  }
  return rooms;
}

const [bot, home, ticks = "20000", spot = "best", world = "all"] = process.argv.slice(2);
const sim = new FastSim({ botFile: path.resolve(bot), logConsole: false, audit: true });
const rooms = addReal(sim, home, spot, world);
const bankStart = bankEnergyOf(sim.roomObjects, home);
const started = Date.now();
const marks = {};
const sum = key => rooms.reduce((n, room) => n + (sim.getEnergyAudit(room)[key] || 0), 0);
const score = () => {
  const { totalCp, rcl } = sim.roomSummary(home);
  return Math.round(profitScore({ cp: totalCp, built: sum("built"), bankStart, bankEnd: bankEnergyOf(sim.roomObjects, home), rcl }));
};
sim.resetAudit();
for (let i = 1; i <= +ticks; i++) {
  sim.tick();
  if (i % 5000 === 0) marks[i] = score();
}
const rate = key => +(sum(key) / ticks).toFixed(2);
const { rcl, totalCp } = sim.roomSummary(home);
console.log(
  JSON.stringify({
    bot: path.basename(bot, ".js"), home, spot, world, ticks: +ticks, profit: score(), cp: totalCp, rcl,
    mined: rate("harvested"), bodies: rate("spawnedTotal"), rot: rate("pileDecay"), built: rate("built"),
    errors: sim.errors.length, firstError: (sim.errors[0] || "").slice(0, 200), marks, secs: Math.round((Date.now() - started) / 1000)
  })
);
