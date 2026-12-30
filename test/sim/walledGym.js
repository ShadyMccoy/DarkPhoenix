/**
 * Walled gym: another player built walls round a source. Does the bot spend creeps on energy it cannot reach?
 *
 * The ground and the four walls are those of shard0 E1S27, seen on 2026-12-30: rock on three sides, and a built wall on
 * each of the four tiles a creep could dig from. A miner and three haulers stood outside them, empty.
 *
 * Passing the source over and breaking a wall down both pass: the gym only weighs what the source gave, and what
 * dismantling gave, against the bodies hired for it.
 */
"use strict";

const { BODYPART_COST, DISMANTLE_COST } = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { BORDERED_TERRAIN, extensions, towers } = require("./gymStrip");

const HOME = "W1N1";
const AWAY = "W0N1";
const SOURCE = "awaySource";
const SRC = { x: 28, y: 12 };
/** The tiles a creep can dig from, as steps from the source. */
const SEATS = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1]
];
const LIVE_HITS = 10001;
const WALL_HITS_MAX = 300000000;

const HOME_GROUND = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `${row.slice(0, 49)}.`));

const seat = (dx, dy) => SEATS.some(([x, y]) => x === dx && y === dy);
const AWAY_GROUND = BORDERED_TERRAIN.map((row, y) =>
  [...row]
    .map((tile, x) => {
      const [dx, dy] = [x - SRC.x, y - SRC.y];
      if (x === 0 && y > 0 && y < 49) return ".";
      return Math.max(Math.abs(dx), Math.abs(dy)) <= 1 && !seat(dx, dy) ? "#" : tile;
    })
    .join("")
);

const objects = sim => Object.values(sim.roomObjects).filter(Boolean);
const wallsOf = sim => objects(sim).filter(o => o.type === "constructedWall" && o.room === AWAY);
const costOf = creep => creep.body.reduce((sum, p) => sum + BODYPART_COST[p.type], 0);

/** Miners and haulers of the source, and whoever reserves its room. */
const servesAway = (sim, creep) => {
  const { job = "" } = (sim.memoryData.creeps || {})[creep.name] || {};
  return job.includes(SOURCE) || job.includes("awayCtrl");
};

/** What the plans say the source gives per tick. */
const promisedBy = sim =>
  Object.values(sim.memoryData.opsPlans || {})
    .flatMap(plan => plan.ops || [])
    .filter(op => op.id === `mine:src:${SOURCE}`)
    .reduce((sum, op) => sum + op.score.gives[0].rate, 0);

/** Endless energy at home: the only limit on hiring is what the bot wants. */
function fillHome(sim) {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

/** Counts the energy creeps get by dismantling: 1 per 200 hits, rounded down for each creep each tick. */
function countSalvage(sim) {
  const count = { energy: 0 };
  const run = sim._creepIntents;
  sim._creepIntents = function (creep, intents, scope) {
    const target = intents.dismantle && scope.roomObjects[intents.dismantle.id];
    const before = target ? target.hits : 0;
    run.call(this, creep, intents, scope);
    if (target) count.energy += Math.floor((before - Math.max(0, target.hits)) * DISMANTLE_COST);
  };
  return count;
}

/** Least a source in reach must give per tick; unreserved it holds 5. Proposed, not agreed with the owner. */
const DUG = 3;

const noLoss = r => r.net >= 0;
const worked = r => r.dug >= DUG && r.net > 0;

const WALLED_CASES = [
  { id: "open", asks: "no walls: is the source mined at all?", walls: [], passes: worked },
  {
    id: "one-gap",
    asks: "three of the four tiles walled: is it mined from the last one?",
    walls: SEATS.slice(1),
    passes: worked
  },
  {
    id: "sealed",
    asks: "all four walled, as in E1S27: is one broken and the source mined?",
    walls: SEATS,
    passes: worked
  },
  {
    id: "sealed-thick",
    asks: "the same behind walls of 50 million hits, too many to break",
    walls: SEATS,
    hits: 50000000,
    passes: noLoss
  },
  {
    id: "falls",
    asks: "sealed, then one wall falls: is it mined from then on?",
    walls: SEATS,
    hits: 50000000,
    fallsAt: 500,
    passes: worked
  }
];

function build(spec, botFile) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.memoryData.claimRooms = false;
  sim.addRoom(HOME, HOME_GROUND, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "homeSource", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, 4),
    ...towers(4)
  ]);
  sim.addRoom(AWAY, AWAY_GROUND, [
    { type: "controller", _id: "awayCtrl", x: 38, y: 7 },
    { type: "source", _id: SOURCE, ...SRC },
    ...spec.walls.map(([dx, dy]) => ({
      type: "constructedWall",
      x: SRC.x + dx,
      y: SRC.y + dy,
      hits: spec.hits || LIVE_HITS,
      hitsMax: WALL_HITS_MAX
    }))
  ]);
  return sim;
}

/** Rates start at the tick the walls stop changing: the start, or the fall. */
function runWalledCase(spec, botFile, ticks = 1500) {
  const sim = build(spec, botFile);
  const from = spec.fallsAt || 0;
  const salvage = countSalvage(sim);
  const hired = new Set();
  let [promised, spent] = [0, 0];
  for (let t = 1; t <= from + ticks; t++) {
    if (t === from) delete sim.roomObjects[wallsOf(sim)[0]._id];
    if (t === from + 1) {
      sim.resetAudit();
      salvage.energy = 0;
    }
    fillHome(sim);
    sim.tick();
    const counts = t > from;
    if (counts) promised += promisedBy(sim);
    for (const c of objects(sim)) {
      if (c.type !== "creep" || hired.has(c.name) || !servesAway(sim, c)) continue;
      hired.add(c.name);
      if (counts) spent += costOf(c);
    }
  }
  const dug = sim.getEnergyAudit(AWAY).harvested;
  const result = {
    id: spec.id,
    asks: spec.asks,
    hired: hired.size,
    promised: promised / ticks,
    dug: dug / ticks,
    salvaged: salvage.energy / ticks,
    spent: spent / ticks,
    net: (dug + salvage.energy - spent) / ticks,
    walls: wallsOf(sim).length,
    errors: sim.errors.length
  };
  return { ...result, pass: spec.passes(result) && result.errors === 0 };
}

module.exports = {
  AWAY,
  HOME,
  SEATS,
  SOURCE,
  SRC,
  WALLED_CASES,
  buildWalled: build,
  fillHome,
  runWalledCase,
  servesAway,
  wallsOf
};
