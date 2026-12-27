/**
 * The invader gym: one handcrafted raid on one standing colony, measured against the same colony left alone.
 *
 * A colony is grown, frozen, and then run on from that same tick with and without the raid. Two such
 * runs also drift apart by chance, so a third run, every creep held up for a moment, shows by how much.
 *
 * The result is `worth`: control and construction points made, plus what the colony gained in stored
 * energy and in the unused life of its creeps. Points alone jump with whether the next creep is bought
 * just before or just after the last tick.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { extensions } = require("./gymStrip");
const { INVADER, raidClock, sendRaid } = require("./raids");

const HOME = "W1N1";
const REMOTE = "W2N1";
const FAR = "W3N1";
const SPAWN = { x: 25, y: 25 };
/** Where raiders come in: the middle of the west side. */
const GATE = { x: 0, y: 25 };

/** The ages of a colony at which it is raided. */
const STARTS = [1200, 1350, 1500];
/** A raider's whole life, so that one nobody fights is gone by the end. */
const RAID_TICKS = 1600;

/**
 * The colonies a raid can meet. `towers` are given and loaded, but only the bot can fire them, and it may build its
 * own. `remote` adds a room with two sources next door; `far` one with a single source, and two more in the room behind.
 */
const COLONIES = {
  rcl2: { rcl: 2, exts: 5 },
  rcl3: { rcl: 3, exts: 10 },
  rcl4: { rcl: 4, exts: 20, towers: 1 },
  rcl7: { rcl: 7, exts: 50, towers: 3 },
  rcl8: { rcl: 8, exts: 60, towers: 6 },
  remote: { rcl: 4, exts: 20, towers: 1, remote: true },
  far: { rcl: 4, exts: 20, towers: 1, far: true }
};

const plain = (...kinds) => kinds.map(kind => ({ kind, boosted: false }));
const boosted = (...kinds) => kinds.map(kind => ({ kind, boosted: true }));

/** What comes: a `party` of raiders to `room` (home if not given), or a lesser `core` planted there. */
const CASES = [
  { name: "home RCL2: melee", colony: "rcl2", party: plain("smallMelee") },
  { name: "home RCL3: melee", colony: "rcl3", party: plain("smallMelee") },
  { name: "home RCL3: boosted melee", colony: "rcl3", party: boosted("smallMelee") },
  { name: "home RCL4: big melee", colony: "rcl4", party: plain("bigMelee") },
  { name: "home RCL4: boosted big melee", colony: "rcl4", party: boosted("bigMelee") },
  { name: "home RCL4: big melee, healer", colony: "rcl4", party: plain("bigMelee", "bigHealer") },
  { name: "home RCL7: boosted melee, 2 healers", colony: "rcl7", party: boosted("bigMelee", "bigHealer", "bigHealer") },
  {
    name: "home RCL8: boosted party of five",
    colony: "rcl8",
    party: boosted("bigMelee", "bigRanged", "bigHealer", "bigHealer", "bigHealer")
  },
  { name: "remote: melee", colony: "remote", room: REMOTE, party: plain("smallMelee") },
  { name: "remote: boosted melee", colony: "remote", room: REMOTE, party: boosted("smallMelee") },
  { name: "remote: melee, healer", colony: "remote", room: REMOTE, party: plain("smallMelee", "smallHealer") },
  {
    name: "remote: party of five",
    colony: "remote",
    room: REMOTE,
    party: plain("smallMelee", "smallRanged", "smallRanged", "smallHealer", "smallHealer")
  },
  { name: "remote: lesser core", colony: "remote", room: REMOTE, core: true },
  { name: "far remote: melee", colony: "far", room: FAR, party: plain("smallMelee") },
  { name: "far remote: melee in the room on the way", colony: "far", room: REMOTE, party: plain("smallMelee") }
];

/** Raids as the colony's own mining brings them on, drawn by `seed`, but `RATE` times as often as on the server. */
const RATE = 4;
const SEASONS = [1, 2, 3].map(seed => ({ name: `season ${seed}`, colony: "remote", seed }));
const SEASON_TICKS = 6000;

/** Walled, with a gap in the middle of the west side and, for a remote, of the east side. */
const terrain = gaps =>
  Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => {
      const gap = y >= 20 && y < 30 && gaps.includes(x);
      return !gap && (x % 49 === 0 || y % 49 === 0) ? "#" : ".";
    }).join("")
  );

function found({ rcl, exts, towers = 0, remote, far }, botFile) {
  const sim = new FastSim({ botFile, audit: true, fog: true });
  sim.memoryData.claimRooms = false;
  sim.addRoom(HOME, terrain([0]), [
    { type: "controller", x: 25, y: 10, owned: true, level: rcl, progress: 0 },
    { type: "source", _id: "a", x: 15, y: 25 },
    { type: "source", _id: "b", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...(rcl >= 4 ? [{ type: "storage", x: 25, y: 23, energy: 20000 }] : []),
    ...Array.from({ length: towers }, (_, i) => ({ type: "tower", x: 29, y: 21 - 2 * i, energy: C.TOWER_CAPACITY })),
    ...extensions(exts, rcl)
  ]);
  const single = [{ type: "source", x: 38, y: 32 }];
  const pair = [{ type: "source", x: 38, y: 18 }, ...single];
  const next = remote ? [[REMOTE, pair]] : far ? [[REMOTE, single], [FAR, pair]] : [];
  next.forEach(([room, sources], i) => {
    sim.addRoom(room, terrain([0, 49]), [{ type: "controller", x: 25, y: 10 }, ...sources]);
    // Fogged, the bot would need a scout to know of the room at all; this creep is the look.
    sim.addRoomObjects(room, [{ type: "creep", name: `${EYE}${i}`, body: ["move"], x: 45, y: 45 }]);
  });
  return sim;
}

const EYE = "eye";
const all = (sim, type) => Object.values(sim.roomObjects).filter(o => o && o.type === type);
const raiders = sim => all(sim, "creep").filter(c => c.user === INVADER);
const crew = sim => all(sim, "creep").filter(c => c.user !== INVADER);
const cost = c => c.body.reduce((sum, p) => sum + C.BODYPART_COST[p.type], 0);
const structures = sim =>
  Object.values(sim.roomObjects).filter(o => o && o.hitsMax && !["creep", "road", "container", "invaderCore"].includes(o.type));

/** What the colony holds: energy anywhere but in sources, and the unused part of what its creeps cost. */
const wealth = sim =>
  Object.values(sim.roomObjects).reduce((sum, o) => {
    if (!o || o.user === INVADER || o.type === "source") return sum;
    const life = o.type === "creep" ? (o.spawning ? 1 : Math.max(0, o.ageTime - sim.gameTime) / C.CREEP_LIFE_TIME) : 0;
    const stored = o.type === "energy" ? o.energy : (o.store && o.store.energy) || 0;
    return sum + stored + (life && cost(o) * life);
  }, 0);

/** The colony as it stands at each age in `starts`, as files to run on from. */
function grow(name, botFile, dir, starts = STARTS.slice(0, 1)) {
  const sim = found(COLONIES[name], botFile);
  return starts.map(age => {
    sim.run(age - sim.ticksRun);
    for (const o of all(sim, "creep")) if (o.name.startsWith(EYE)) delete sim.roomObjects[o._id];
    return sim.saveSnapshot(path.join(dir, `${name}-${age}.json`));
  });
}

/** Runs the grown colony on, raided if `c` says so, and counts what it made and lost. */
function play(snapshot, botFile, ticks, c) {
  const sim = FastSim.loadSnapshot(snapshot, { botFile, audit: true, fog: true });
  const room = (c && c.room) || HOME;
  if (c && c.jolt) for (const o of all(sim, "creep")) o.fatigue += 2;
  if (c && c.party) sendRaid(sim, room, c.party, { at: GATE });
  const clock = c && c.seed ? raidClock({ seed: c.seed, rate: RATE }) : null;
  if (c && c.core) sim.addRoomObjects(room, [{ type: "invaderCore", x: 27, y: 12 }]);

  // Counted from the creeps: at RCL8 the controller itself stops counting.
  sim.onCreepAction = (_, action, delta) => {
    if (action === "upgradeController" || action === "build") out.made -= delta;
  };
  const start = sim.gameTime;
  const wealthBefore = wealth(sim);
  const threats = () => [...raiders(sim), ...all(sim, "invaderCore")];
  const out = { made: 0, killed: 0, killedEnergy: 0, guards: 0, razed: 0, stopped: 0, goneAt: null, end: "stays" };
  let before = new Map(crew(sim).map(o => [o._id, { ...o }]));
  let standing = new Set(structures(sim).map(o => o._id));
  // A healer without a party left to heal gives up by itself; that raid was still beaten.
  let wounded = false;
  let foes = threats().map(o => ({ ...o }));
  for (let t = 1; t <= ticks; t++) {
    const lines = sim.consoleLines.length;
    sim.tick();
    if (clock) clock.step(sim);
    if (sim.consoleLines.slice(lines).some(l => l.includes("LOOP ERROR"))) out.stopped++;

    const now = new Map(crew(sim).map(o => [o._id, { ...o }]));
    for (const [id, o] of before) {
      const left = o.ageTime - sim.gameTime;
      if (now.has(id) || o.spawning || left <= 1 || !foes.some(f => f.room === o.room)) continue;
      out.killed++;
      out.killedEnergy += (cost(o) * left) / C.CREEP_LIFE_TIME;
    }
    for (const [id, o] of now) {
      if (!before.has(id) && o.body.some(p => p.type === "attack" || p.type === "ranged_attack")) out.guards += cost(o);
    }
    const still = new Set(structures(sim).map(o => o._id));
    for (const id of standing) if (!still.has(id)) out.razed++;
    const left = threats().map(o => ({ ...o }));
    const here = new Set(left.map(o => o._id));
    if (foes.some(f => !here.has(f._id) && f.hits < f.hitsMax && !(f.ageTime - sim.gameTime <= 1))) wounded = true;
    if (foes.length > 0 && left.length === 0) {
      out.goneAt = sim.gameTime - start;
      const last = foes[0];
      out.end = last.ageTime - sim.gameTime <= 1 ? "old age" : wounded ? "killed" : "leaves";
    }
    before = now;
    standing = still;
    foes = left;
  }
  out.mined = Object.keys(sim.rooms).reduce((sum, r) => sum + sim.getEnergyAudit(r).harvested, 0);
  out.raids = clock ? clock.raids : [];
  out.worth = Math.round(out.made + wealth(sim) - wealthBefore);
  out.errors = sim.errors.length;
  return out;
}

/** Every case of one colony, sharing its growth and its undisturbed run. One row per case and start. */
function runColony(name, cases, botFile, ticks = RAID_TICKS, starts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raid-gym-"));
  try {
    return [].concat(
      ...grow(name, botFile, dir, starts).map(snapshot => {
        const calm = play(snapshot, botFile, ticks);
        const drift = Math.abs(calm.worth - play(snapshot, botFile, ticks, { jolt: true }).worth);
        return cases
          .filter(c => c.colony === name)
          .map(c => {
            const raid = play(snapshot, botFile, ticks, c);
            return { ...c, ...raid, calm, drift, lostMined: calm.mined - raid.mined, lost: calm.worth - raid.worth };
          });
      })
    );
  } finally {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
}

module.exports = { HOME, REMOTE, FAR, GATE, COLONIES, CASES, SEASONS, RAID_TICKS, SEASON_TICKS, STARTS, found, grow, play, runColony, terrain };
