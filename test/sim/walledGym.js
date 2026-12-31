/**
 * Walled gym: another player built walls round a source. Does the bot spend creeps on energy it cannot reach?
 *
 * The ground and the four walls are those of shard0 E1S27, seen on 2026-12-30: rock on three sides, and a built wall on
 * each of the four tiles a creep could dig from. A miner and three haulers stood outside them, empty.
 *
 * Passing the source over and breaking a wall down both pass: the gym only weighs what the source gave, and what
 * dismantling gave, against the bodies hired for it.
 *
 * The controller of that room is shut in too: rock all round but for one tile, and a wall of 7,661 hits on that one. A
 * reserver stood outside it.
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
const LIVE_CTRL_HITS = 7661;
const WALL_HITS_MAX = 300000000;
const CTRL = { x: 38, y: 7 };
const CTRL_SEAT = { x: 37, y: 6 };

const HOME_GROUND = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `${row.slice(0, 49)}.`));

const seat = (dx, dy) => SEATS.some(([x, y]) => x === dx && y === dy);
const byCtrl = (x, y) => Math.max(Math.abs(x - CTRL.x), Math.abs(y - CTRL.y)) <= 1;
const isCtrlSeat = o => o.x === CTRL_SEAT.x && o.y === CTRL_SEAT.y;
const AWAY_GROUND = BORDERED_TERRAIN.map((row, y) =>
  [...row]
    .map((tile, x) => {
      const [dx, dy] = [x - SRC.x, y - SRC.y];
      if (x === 0 && y > 0 && y < 49) return ".";
      if (byCtrl(x, y) && !isCtrlSeat({ x, y })) return "#";
      return Math.max(Math.abs(dx), Math.abs(dy)) <= 1 && !seat(dx, dy) ? "#" : tile;
    })
    .join("")
);

const objects = sim => Object.values(sim.roomObjects).filter(Boolean);
const wallsIn = sim => objects(sim).filter(o => o.type === "constructedWall" && o.room === AWAY);
/** The walls round the source. */
const wallsOf = sim => wallsIn(sim).filter(o => !isCtrlSeat(o));
const ctrlWallOf = sim => wallsIn(sim).find(isCtrlSeat);
const isReserver = creep => creep.body.some(p => p.type === "claim");
const reservedFor = sim => {
  const { reservation } = sim.roomObjects.awayCtrl;
  return reservation ? Math.max(0, reservation.endTime - sim.gameTime) : 0;
};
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
/** Bodies with CLAIM last 600 ticks, so one hired in vain is replaced soon. */
const reserved = r => worked(r) && r.reservedFor > 0;
const leftFree = r => worked(r) && r.reservers === 0;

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
  },
  {
    id: "ctrl-sealed",
    asks: "the controller walled, as in E1S27: is the wall broken and the room reserved?",
    walls: [],
    ctrlHits: LIVE_CTRL_HITS,
    passes: reserved
  },
  {
    id: "ctrl-thick",
    asks: "the same behind 50 million hits: is the source mined and no reserver hired?",
    walls: [],
    ctrlHits: 50000000,
    passes: leftFree
  },
  {
    id: "both-sealed",
    asks: "source and controller walled, all as in E1S27: are both opened?",
    walls: SEATS,
    ctrlHits: LIVE_CTRL_HITS,
    passes: reserved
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
    { type: "controller", _id: "awayCtrl", ...CTRL },
    { type: "source", _id: SOURCE, ...SRC },
    ...spec.walls.map(([dx, dy]) => ({
      type: "constructedWall",
      x: SRC.x + dx,
      y: SRC.y + dy,
      hits: spec.hits || LIVE_HITS,
      hitsMax: WALL_HITS_MAX
    })),
    ...(spec.ctrlHits
      ? [{ type: "constructedWall", ...CTRL_SEAT, hits: spec.ctrlHits, hitsMax: WALL_HITS_MAX }]
      : [])
  ]);
  return sim;
}

/** Rates cover `ticks` ticks starting when the source is first harvested after the walls stop changing. */
function runWalledCase(spec, botFile, ticks = 1500) {
  const sim = build(spec, botFile);
  const from = spec.fallsAt || 0;
  const salvage = countSalvage(sim);
  const hired = new Set();
  let [started, end, counted, promised, spent, reservers, lastDug] = [0, from + ticks, 0, 0, 0, 0, 0];
  for (let t = 1; t <= end; t++) {
    if (t === from) delete sim.roomObjects[wallsOf(sim)[0]._id];
    if (t === from + 1) {
      sim.resetAudit();
      salvage.energy = 0;
      lastDug = 0;
    }
    fillHome(sim);
    sim.tick();
    const curDug = sim.getEnergyAudit(AWAY).harvested;
    if (!started && t > from && curDug > lastDug) {
      started = t;
      end = started + ticks;
      sim.resetAudit();
      salvage.energy = 0;
      promised = 0;
      spent = 0;
      counted = 0;
      lastDug = 0;
    }
    const counts = started > 0 && t > started;
    if (counts) {
      promised += promisedBy(sim);
      counted++;
    }
    for (const c of objects(sim)) {
      if (c.type !== "creep" || hired.has(c.name) || !servesAway(sim, c)) continue;
      hired.add(c.name);
      if (isReserver(c)) reservers++;
      if (counts) spent += costOf(c);
    }
    lastDug = sim.getEnergyAudit(AWAY).harvested;
  }
  const denom = counted || ticks;
  const dug = sim.getEnergyAudit(AWAY).harvested;
  const result = {
    id: spec.id,
    asks: spec.asks,
    start: started,
    hired: hired.size,
    promised: promised / denom,
    dug: dug / denom,
    salvaged: salvage.energy / denom,
    spent: spent / denom,
    net: (dug + salvage.energy - spent) / denom,
    walls: wallsIn(sim).length,
    reservers,
    reservedFor: reservedFor(sim),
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
  ctrlWallOf,
  fillHome,
  isReserver,
  reservedFor,
  runWalledCase,
  servesAway,
  wallsOf
};
