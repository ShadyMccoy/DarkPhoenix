/**
 * The invader gym: one handcrafted raid on one standing colony, measured against the same colony left alone.
 *
 * A colony is grown once, frozen, and then run on from that same tick with and without the raid.
 * The simulator is deterministic, so what differs between the two runs is what the raid did.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { extensions } = require("./gymStrip");
const { INVADER, sendRaid } = require("./raids");

const HOME = "W1N1";
const REMOTE = "W2N1";
const SPAWN = { x: 25, y: 25 };
/** Where raiders come in: the middle of the west side. */
const GATE = { x: 0, y: 25 };

const WARM_UP = 1200;
/** A raider's whole life, so that one nobody fights is gone by the end. */
const RAID_TICKS = 1600;

const one = (kind, boosted = false) => [{ kind, boosted }];
const melee = one("smallMelee");
const bigMelee = one("bigMelee");

/** The colonies a raid can meet. A given tower is loaded, but only the bot can fire it; it may also build its own. */
const COLONIES = {
  rcl2: { rcl: 2, exts: 5 },
  rcl3: { rcl: 3, exts: 10 },
  rcl3tower: { rcl: 3, exts: 10, towers: 1 },
  rcl4tower: { rcl: 4, exts: 20, towers: 1 },
  rcl7towers: { rcl: 7, exts: 50, towers: 3 },
  remote: { rcl: 4, exts: 20, towers: 1, remote: true }
};

/** What comes: a `party` of raiders to `room` (home if not given), or a lesser `core` planted there. */
const CASES = [
  { name: "home RCL2: one melee", colony: "rcl2", party: melee },
  { name: "home RCL3: one melee", colony: "rcl3", party: melee },
  { name: "home RCL3, tower given: one melee", colony: "rcl3tower", party: melee },
  { name: "home RCL3, tower given: boosted melee", colony: "rcl3tower", party: one("smallMelee", true) },
  { name: "home RCL4, tower given: big melee", colony: "rcl4tower", party: bigMelee },
  { name: "home RCL4, tower given: big melee + healer", colony: "rcl4tower", party: [...bigMelee, ...one("bigHealer")] },
  { name: "home RCL7, 3 towers given: big melee, ranged, healer", colony: "rcl7towers", party: [...bigMelee, ...one("bigRanged"), ...one("bigHealer")] },
  { name: "remote: one melee", colony: "remote", room: REMOTE, party: melee },
  { name: "remote: boosted melee", colony: "remote", room: REMOTE, party: one("smallMelee", true) },
  { name: "remote: melee + healer", colony: "remote", room: REMOTE, party: [...melee, ...one("smallHealer")] },
  {
    name: "remote: party of five",
    colony: "remote",
    room: REMOTE,
    party: [...melee, ...one("smallRanged"), ...one("smallRanged"), ...one("smallHealer"), ...one("smallHealer")]
  },
  { name: "remote: lesser core", colony: "remote", room: REMOTE, core: true }
];

/** Walled, with a gap in the middle of the west side and, for a remote, of the east side. */
const terrain = gaps =>
  Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => {
      const gap = y >= 20 && y < 30 && gaps.includes(x);
      return !gap && (x % 49 === 0 || y % 49 === 0) ? "#" : ".";
    }).join("")
  );

function found({ rcl, exts, towers = 0, remote }, botFile) {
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
  if (remote) {
    sim.addRoom(REMOTE, terrain([0, 49]), [
      { type: "controller", x: 25, y: 10 },
      { type: "source", _id: "far1", x: 38, y: 18 },
      { type: "source", _id: "far2", x: 38, y: 32 }
    ]);
    // Fogged, the bot would need a scout to know of the room at all; this creep is the look.
    sim.addRoomObjects(REMOTE, [{ type: "creep", name: "eye", body: ["move"], x: 45, y: 45 }]);
  }
  return sim;
}

const all = (sim, type) => Object.values(sim.roomObjects).filter(o => o && o.type === type);
const raiders = sim => all(sim, "creep").filter(c => c.user === INVADER);
const crew = sim => all(sim, "creep").filter(c => c.user !== INVADER);
const cost = c => c.body.reduce((sum, p) => sum + C.BODYPART_COST[p.type], 0);
const structures = sim =>
  Object.values(sim.roomObjects).filter(o => o && o.hitsMax && !["creep", "road", "container", "invaderCore"].includes(o.type));

/** The colony grown for `WARM_UP` ticks, as a file to run on from. */
function grow(name, botFile, dir) {
  const sim = found(COLONIES[name], botFile);
  sim.run(WARM_UP);
  for (const o of all(sim, "creep")) if (o.name === "eye") delete sim.roomObjects[o._id];
  sim.resetAudit();
  return sim.saveSnapshot(path.join(dir, `${name}.json`));
}

/** Runs the grown colony on, raided if `c` says so, and counts what it made and lost. */
function play(snapshot, botFile, ticks, c) {
  const sim = FastSim.loadSnapshot(snapshot, { botFile, audit: true, fog: true });
  const room = (c && c.room) || HOME;
  if (c && c.party) sendRaid(sim, room, c.party, { at: GATE });
  if (c && c.core) sim.addRoomObjects(room, [{ type: "invaderCore", x: 27, y: 12 }]);

  const start = sim.gameTime;
  const threats = () => [...raiders(sim), ...all(sim, "invaderCore")];
  const out = { killed: 0, killedEnergy: 0, guards: 0, razed: 0, stopped: 0, goneAt: null, end: "stays" };
  let before = new Map(crew(sim).map(o => [o._id, { ...o }]));
  let standing = new Set(structures(sim).map(o => o._id));
  // A healer without a party left to heal gives up by itself; that raid was still beaten.
  let wounded = false;
  let foes = threats().map(o => ({ ...o }));
  for (let t = 1; t <= ticks; t++) {
    const lines = sim.consoleLines.length;
    sim.tick();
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
  out.mined = 0;
  out.made = 0;
  for (const r of Object.keys(sim.rooms)) {
    const a = sim.getEnergyAudit(r);
    out.mined += a.harvested;
    out.made += a.upgraded + a.built;
  }
  out.errors = sim.errors.length;
  return out;
}

/** Every case of one colony, sharing its growth and its undisturbed run. */
function runColony(name, cases, botFile, ticks = RAID_TICKS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raid-gym-"));
  try {
    const snapshot = grow(name, botFile, dir);
    const calm = play(snapshot, botFile, ticks);
    return cases
      .filter(c => c.colony === name)
      .map(c => {
        const raid = play(snapshot, botFile, ticks, c);
        return { ...c, ...raid, calm, lostMined: calm.mined - raid.mined, lostMade: calm.made - raid.made };
      });
  } finally {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
}

module.exports = { HOME, REMOTE, GATE, COLONIES, CASES, RAID_TICKS, found, grow, play, runColony, terrain };
