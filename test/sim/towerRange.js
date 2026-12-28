/**
 * The tower range: towers and a raid, and nothing else, so that only the aim can make a difference.
 *
 * The bait is a creep that never dies. It draws the raiders in and shows how hard they hit. The towers are
 * filled every tick and what they fire is counted. How a colony fares in the same raids is raidGym's question.
 *
 * RUNGS go from a raider any aim beats to the worst party the server sends.
 */
"use strict";

const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { INVADER, sendRaid } = require("./raids");
const { GATE, terrain } = require("./raidGym");

const ROOM = "W1N1";
const RULES = ["live", "focus", "nearest", "probe", "foresee", "commit", "split", "toolbox"];
/** A raid not beaten by then is written down as lasting this long. */
const LIMIT = 400;

/** Where the raiders are drawn to. The aim that wins at one spot can lose at the next, so there are many. */
const grid = (xs, ys) => xs.flatMap(x => ys.map(y => ({ x, y })));
const BAITS = [...grid([18, 25, 33, 41], [16, 23, 30, 37]), ...grid([15, 21, 29, 37], [18, 26, 33, 40])];

/** So far out that all the towers together do less than one boosted healer undoes. */
const FAR_BAITS = grid([9, 10], [16, 19, 23, 27, 30, 34]);

const party = (boosted, ...kinds) => kinds.map(kind => ({ kind, boosted }));
const RUNGS = [
  { name: "1 small melee", rcl: 3, party: party(false, "smallMelee") },
  { name: "2 small ranged", rcl: 3, party: party(false, "smallRanged") },
  { name: "3 small melee, healer", rcl: 3, party: party(false, "smallMelee", "smallHealer") },
  { name: "4 big melee", rcl: 4, party: party(false, "bigMelee") },
  { name: "5 big melee, healer", rcl: 4, party: party(false, "bigMelee", "bigHealer") },
  { name: "6 big melee, 2 healers", rcl: 6, party: party(false, "bigMelee", "bigHealer", "bigHealer") },
  { name: "7 boosted melee, 2 healers", rcl: 7, party: party(true, "bigMelee", "bigHealer", "bigHealer") },
  { name: "8 boosted melee, ranged, healer", rcl: 7, party: party(true, "bigMelee", "bigRanged", "bigHealer") },
  {
    name: "9 boosted party of five",
    rcl: 8,
    party: party(true, "bigMelee", "bigRanged", "bigHealer", "bigHealer", "bigHealer")
  },
  { name: "10 boosted melee, healer, far out", rcl: 7, party: party(true, "bigMelee", "bigHealer"), baits: FAR_BAITS }
];

/** The same raid on a level 8 room that has built one, two, three or all six of its towers. */
const TOWER_STEPS = [
  { name: "big melee, 2 healers", party: party(false, "bigMelee", "bigHealer", "bigHealer") },
  { name: "one healer boosted, one not", party: [...party(true, "bigMelee", "bigHealer"), ...party(false, "bigHealer")] },
  { name: "boosted melee, healer", party: party(true, "bigMelee", "bigHealer") },
  { name: "party of five", party: party(true, "bigMelee", "bigRanged", "bigHealer", "bigHealer", "bigHealer") }
].flatMap(raid => [1, 2, 3, 6].map(towers => ({ ...raid, name: `${raid.name} x${towers}`, rcl: 8, towers })));

const towersOf = rung => rung.towers || C.CONTROLLER_STRUCTURES.tower[rung.rcl];

function range(rung, rule, bait, botFile) {
  const sim = new FastSim({ botFile });
  sim.memoryData.rule = rule;
  sim.addRoom(ROOM, terrain([0]), [
    { type: "controller", x: 25, y: 10, owned: true, level: rung.rcl, progress: 0 },
    { type: "spawn", name: "Spawn1", x: 40, y: 40, energy: 300 },
    ...Array.from({ length: towersOf(rung) }, (_, i) => ({
      type: "tower",
      x: 29,
      y: 21 - 2 * i,
      energy: C.TOWER_CAPACITY
    })),
    { type: "creep", name: "bait", ...bait, body: Array(50).fill("tough") }
  ]);
  return sim;
}

/** `ticks` until the last raider is dead, the energy `spent` on it, and the hits it `took` off the bait. */
function shoot(rung, rule, bait, botFile) {
  const sim = range(rung, rule, bait, botFile);
  sendRaid(sim, ROOM, rung.party, { at: GATE });
  const objects = () => Object.values(sim.roomObjects).filter(Boolean);
  const out = { ticks: LIMIT, spent: 0, took: 0, beaten: false };
  for (let t = 1; t <= LIMIT && !out.beaten; t++) {
    sim.tick();
    for (const o of objects()) {
      if (o.type === "tower") {
        out.spent += C.TOWER_CAPACITY - o.store.energy;
        o.store.energy = C.TOWER_CAPACITY;
      }
      if (o.name === "bait") {
        out.took += o.hitsMax - o.hits;
        o.hits = o.hitsMax;
        for (const part of o.body) part.hits = 100;
      }
    }
    if (!objects().some(o => o.type === "creep" && o.user === INVADER)) Object.assign(out, { ticks: t, beaten: true });
  }
  if (!objects().some(o => o.name === "bait")) throw new Error(`${rung.name}, ${rule}: the bait died`);
  if (sim.errors.length > 0) throw new Error(`${rung.name}, ${rule}: ${JSON.stringify(sim.errors[0])}`);
  return out;
}

const baitsOf = rung => rung.baits || BAITS;

/** The mean over every bait, and at how many of them the raid was `stuck`: neither side winning. */
function climb(rung, rule, botFile) {
  const runs = baitsOf(rung).map(bait => shoot(rung, rule, bait, botFile));
  const mean = key => runs.reduce((sum, r) => sum + r[key], 0) / runs.length;
  return { ticks: mean("ticks"), spent: mean("spent"), took: mean("took"), stuck: runs.filter(r => !r.beaten).length };
}

module.exports = { baitsOf, towersOf, LIMIT, RULES, RUNGS, TOWER_STEPS, climb, shoot };
