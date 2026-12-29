/**
 * Orphan gym: the plan changes while creeps are alive. Does every one of them still have work?
 *
 * Each case runs one world twice from the same tick: with the change, and without it (the twin).
 * A creep is abandoned on a tick when no op ran it and the bot gave it no order. Moving is no proof of work:
 * a creep left on a room exit is carried back and forth by the game. The bot stamps `memory.lp` on every creep
 * an op runs, so the gym erases the stamp and looks for a new one. That needs no copy of the bot's own rule for
 * which room a creep works for, so a fix may change that rule.
 */
"use strict";

const { FastSim } = require("./fastSim");
const { BORDERED_TERRAIN, extensions, towers } = require("./gymStrip");

const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const OLD = "W2N1";
const NEAR = "W1N1";
const COLONY = "W0N1";
const BUILDER = ["work", "work", "carry", "carry", "carry", "carry", "carry", "move", "move", "move", "move"];

const objects = sim => Object.values(sim.roomObjects).filter(Boolean);
const memoryOf = (sim, c) => (sim.memoryData.creeps || {})[c.name] || {};
const crewOf = (sim, job) => objects(sim).filter(o => o.type === "creep" && job.test(memoryOf(sim, o).job || ""));
const energyOf = c => (c.store && c.store.energy) || 0;

function addHome(sim, name, level, spawn, extra) {
  sim.addRoom(name, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", _id: `${name}a`, x: 15, y: 25 },
    { type: "source", _id: `${name}b`, x: 35, y: 25 },
    { type: "spawn", name: spawn, x: 25, y: 25, energy: 300 },
    ...extra
  ]);
}

/** Endless energy at home: the only limit on hiring is the headcount. */
function fillHomes(sim) {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

/** Share of the energy the twin's builders put in that a colony must still get after a handover. */
const HANDOVER_GAIN = 0.95;

/** Longest time a creep may go without work: two planning rounds. Proposed, not agreed with the owner. */
const PATIENCE = 50;

const CASES = [
  {
    id: "handover",
    asks: "a nearer room takes over a colony: do the old room's builders keep building it?",
    job: /^build:W0N1:/,
    site: COLONY,
    build(botFile) {
      const sim = new FastSim({ botFile, logConsole: false });
      addHome(sim, OLD, 4, "Old", [...extensions(10, 4), ...towers(4)]);
      addHome(sim, NEAR, 2, "Near", extensions(5, 3));
      sim.addRoom(COLONY, OPEN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
        { type: "source", _id: "W0N1a", x: 15, y: 25 }
      ]);
      return sim;
    },
    ready: (sim, crew) => crew.filter(c => c.room === COLONY).length >= 2 && crew.some(c => energyOf(c) > 0),
    change(sim) {
      objects(sim).find(o => o.type === "controller" && o.room === NEAR).level = 3;
      sim.addRoomObjects(NEAR, extensions(7, 3).slice(5));
    }
  },
  {
    id: "site-done",
    asks: "one room, no handover: a site finishes and the next one wants fewer builders. Do the rest get work?",
    job: /^build:W2N1:/,
    build(botFile) {
      const sim = new FastSim({ botFile, logConsole: false });
      addHome(sim, OLD, 3, "Old", [...extensions(9, 3), ...towers(3)]);
      return sim;
    },
    ready: (sim, crew) => crew.length >= 2 && crew.some(c => energyOf(c) > 0),
    prepare(sim, crew) {
      const { job, opRoom } = memoryOf(sim, crew[0]);
      const extra = ["extra1", "extra2"];
      sim.addRoomObjects(
        OLD,
        extra.map((name, i) => ({ type: "creep", name, body: BUILDER, x: 24 + i, y: 22, energy: 250 }))
      );
      for (const name of extra) sim.memoryData.creeps[name] = { job, opRoom, d: true };
    },
    change(sim) {
      for (const o of objects(sim)) if (o.type === "constructionSite") o.progress = o.progressTotal - 1;
    },
    // The twin's site must outlast the run, or it finishes too.
    hold(sim) {
      for (const o of objects(sim)) if (o.type === "constructionSite") o.progressTotal = 30000;
    }
  },
  {
    id: "next-door",
    asks: "an idle builder in the next room takes an open build job and nobody is spawned for it",
    job: /^build:W1N1:/,
    idle: "idle1",
    build(botFile) {
      const sim = new FastSim({ botFile, logConsole: false });
      addHome(sim, OLD, 3, "Old", [...extensions(10, 3), ...towers(3)]);
      addHome(sim, NEAR, 3, "Near", [...extensions(10, 3), ...towers(3)]);
      return sim;
    },
    ready(sim) {
      const oldBuild = (sim.memoryData.opsPlans?.[OLD]?.ops || []).find(o => o.kind === "build");
      const nearBuild = (sim.memoryData.opsPlans?.[NEAR]?.ops || []).find(o => o.kind === "build");
      if (!oldBuild || !nearBuild) return false;
      const oldCrew = objects(sim).filter(o => o.type === "creep" && memoryOf(sim, o).job === oldBuild.id);
      const nearCrew = objects(sim).filter(o => o.type === "creep" && memoryOf(sim, o).job === nearBuild.id);
      return oldCrew.length >= oldBuild.target && nearCrew.length >= nearBuild.target && nearCrew.every(c => !c.spawning);
    },
    prepare(sim, crew, changed) {
      for (const o of objects(sim)) {
        if (o.type === "constructionSite") o.progressTotal = 30000;
      }
      const removed = crew[crew.length - 1];
      const body = removed.body.map(p => p.type);
      delete sim.roomObjects[removed._id];
      delete sim.memoryData.creeps[removed.name];
      if (!changed) return;
      sim.addRoomObjects(OLD, [{ type: "creep", name: "idle1", body, x: 35, y: 25, energy: 0, ttl: 1000 }]);
      sim.memoryData.creeps.idle1 = { job: "build:W2N1:gone", opRoom: OLD, d: false };
    },
    change() {},
    check: (changed, twin) =>
      changed.taken === true &&
      changed.crewHired === 0 &&
      twin.crewHired > 0 &&
      changed.stranded === 0 &&
      changed.errors === 0
  },
  {
    id: "next-door-short",
    asks: "an idle builder with too little life left to reach the next room stays, and the room spawns",
    job: /^build:W1N1:/,
    idle: "idle1",
    build(botFile) {
      const sim = new FastSim({ botFile, logConsole: false });
      addHome(sim, OLD, 3, "Old", [...extensions(10, 3), ...towers(3)]);
      addHome(sim, NEAR, 3, "Near", [...extensions(10, 3), ...towers(3)]);
      return sim;
    },
    ready(sim) {
      const oldBuild = (sim.memoryData.opsPlans?.[OLD]?.ops || []).find(o => o.kind === "build");
      const nearBuild = (sim.memoryData.opsPlans?.[NEAR]?.ops || []).find(o => o.kind === "build");
      if (!oldBuild || !nearBuild) return false;
      const oldCrew = objects(sim).filter(o => o.type === "creep" && memoryOf(sim, o).job === oldBuild.id);
      const nearCrew = objects(sim).filter(o => o.type === "creep" && memoryOf(sim, o).job === nearBuild.id);
      return oldCrew.length >= oldBuild.target && nearCrew.length >= nearBuild.target && nearCrew.every(c => !c.spawning);
    },
    prepare(sim, crew, changed) {
      for (const o of objects(sim)) {
        if (o.type === "constructionSite") o.progressTotal = 30000;
      }
      const removed = crew[crew.length - 1];
      const body = removed.body.map(p => p.type);
      delete sim.roomObjects[removed._id];
      delete sim.memoryData.creeps[removed.name];
      if (!changed) return;
      const energy = body.filter(p => p === "carry").length * 50;
      sim.addRoomObjects(OLD, [{ type: "creep", name: "idle1", body, x: 10, y: 25, energy, ttl: 90 }]);
      sim.memoryData.creeps.idle1 = { job: "build:W2N1:gone", opRoom: OLD, d: true };
    },
    change() {},
    check: changed => changed.taken === false && changed.crewHired > 0 && changed.errors === 0
  }
];

const progressOf = (sim, room) =>
  objects(sim)
    .filter(o => o.type === "constructionSite" && o.room === room)
    .reduce((s, o) => s + o.progress, 0);

function run(spec, botFile, changed, ticks) {
  const sim = spec.build(botFile);
  const step = () => {
    sim.tick();
    fillHomes(sim);
  };
  let waited = 0;
  while (!spec.ready(sim, crewOf(sim, spec.job))) {
    if (++waited > 3000) throw new Error(`${spec.id}: the crew never formed`);
    step();
  }
  if (spec.prepare) spec.prepare(sim, crewOf(sim, spec.job), changed);
  if (changed) spec.change(sim);
  else if (spec.hold) spec.hold(sim);

  let orders = {};
  const processRooms = sim._processRooms;
  sim._processRooms = function (list) {
    orders = Object.assign({}, ...Object.values(list));
    return processRooms.call(this, list);
  };

  const tally = {};
  const before = new Set(
    objects(sim)
      .filter(o => o.type === "creep")
      .map(c => c.name)
  );
  const begun = spec.site && progressOf(sim, spec.site);
  const crewHired = new Set();
  let stamped = 0;
  let lifeTicks = 0;
  let taken = false;
  for (let t = 0; t < ticks; t++) {
    for (const m of Object.values(sim.memoryData.creeps || {})) delete m.lp;
    step();
    for (const c of objects(sim)) {
      if (c.type !== "creep") continue;
      if (spec.idle && c.name === spec.idle && spec.job.test(memoryOf(sim, c).job || "")) taken = true;
      if (!before.has(c.name) && spec.job.test(memoryOf(sim, c).job || "")) crewHired.add(c.name);
      if (c.spawning) continue;
      const mine = tally[c.name] || (tally[c.name] = { abandoned: 0, held: 0, streak: 0, longest: 0 });
      lifeTicks++;
      const ran = memoryOf(sim, c).lp !== undefined;
      if (ran) stamped++;
      if (ran || orders[c._id]) {
        mine.streak = 0;
        continue;
      }
      mine.abandoned++;
      mine.held += energyOf(c);
      mine.longest = Math.max(mine.longest, ++mine.streak);
    }
  }
  if (!stamped) throw new Error("the bot stamps no creep: this gym cannot see who has work");
  const all = Object.values(tally);
  const sum = f => all.reduce((s, x) => s + f(x), 0);
  return {
    creeps: all.length,
    hired: Object.keys(tally).filter(name => !before.has(name)).length,
    crewHired: crewHired.size,
    taken: spec.idle ? taken : undefined,
    gained: spec.site && progressOf(sim, spec.site) - begun,
    stranded: all.filter(x => x.longest > PATIENCE).length,
    abandoned: sum(x => x.abandoned),
    share: sum(x => x.abandoned) / lifeTicks,
    longest: Math.max(...all.map(x => x.longest)),
    heldPerTick: sum(x => x.held) / ticks,
    errors: sim.errors.length,
    tally
  };
}

function runOrphanCase(spec, botFile, ticks = 300) {
  const changed = run(spec, botFile, true, ticks);
  const twin = run(spec, botFile, false, ticks);
  const pass = spec.check
    ? spec.check(changed, twin)
    : (!spec.site || (changed.crewHired === 0 && changed.gained >= HANDOVER_GAIN * twin.gained)) &&
      changed.stranded === 0 &&
      changed.errors === 0;
  return { id: spec.id, asks: spec.asks, changed, twin, pass };
}

module.exports = { ORPHAN_CASES: CASES, HANDOVER_GAIN, PATIENCE, runOrphanCase };
