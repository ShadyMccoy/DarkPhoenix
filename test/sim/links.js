/**
 * One room supporting another, cut into its links. Each case holds everything but one link fixed and asks
 * whether that link does its task. Whether support pays is the long run's question, not this gym's.
 */
"use strict";

const { FastSim } = require("./fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects } = require("./expandGyms");

const MOTHER = "W1N1";
const NEAR = "W1N2";
const FAR = "W5N1";

/** A world of owned rooms (`cfg.rcl`) and empty corridor rooms, with every creep's use of energy counted. */
function world(botFile, rooms) {
  const names = Object.keys(rooms);
  const owned = names.filter(n => rooms[n]);
  const sim = new FastSim({ botFile, gclLevel: owned.length, logConsole: false, audit: true });
  for (const name of names) {
    const objects = rooms[name]
      ? makeOwnedRoomObjects(name, rooms[name])
      : [{ type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 }];
    sim.addRoom(name, makeClusterTerrain(name, names), objects);
  }
  const used = { upgrade: 0, build: 0, arrived: 0, firstArrival: null, sent: 0 };
  const haulsTo = room => op =>
    op.kind === "haul" && [`bank:${room}`, `spawn:${room}`].includes(op.inputs.toNodeId);
  const plan = room => (sim.memoryData.opsPlans && sim.memoryData.opsPlans[room] && sim.memoryData.opsPlans[room].ops) || [];
  sim.onCreepAction = (creep, action, delta) => {
    if (action === "upgradeController") used.upgrade -= delta;
    if (action === "build") used.build -= delta;
    const memory = sim.memoryData.creeps[creep.name] || {};
    if (creep.room !== MOTHER && /^haul:spawn:W1N1->/.test(memory.job || "") && (action === "transfer" || action === "drop")) {
      used.arrived -= delta;
      if (used.firstArrival === null) used.firstArrival = sim.gameTime;
    }
  };
  sim.onTerminalSend = ev => {
    if (ev.resourceType === "energy") used.sent += ev.amount;
  };
  const store = (room, type) => Object.values(sim.roomObjects).find(o => o && o.room === room && o.type === type).store;
  const promised = to => plan(MOTHER).filter(haulsTo(to)).reduce((n, op) => n + op.score.gives[0].rate, 0);
  return { sim, used, store, promised };
}

/** Does a full room begin to support a poor one at all? */
function start(child) {
  return botFile => {
    const { sim, used, promised } = world(botFile, { [MOTHER]: { rcl: 8, storageEnergy: 400000 }, [NEAR]: child });
    let planned = null;
    for (let t = 1; t <= 600 && used.firstArrival === null; t++) {
      sim.tick();
      if (planned === null && promised(NEAR) > 0) planned = t;
    }
    const at = used.firstArrival;
    return { reading: `planned at tick ${planned ?? "never"}, first energy ${at ?? "never"}`, ok: at !== null, sim };
  };
}

/** Does what arrives match what the plan promised? The mother never runs dry and the child never fills. */
function carry(to, between = []) {
  return botFile => {
    const rooms = { [MOTHER]: { rcl: 8, storageEnergy: 400000 }, ...Object.fromEntries(between.map(r => [r, null])), [to]: { rcl: 6 } };
    const { sim, used, store, promised } = world(botFile, rooms);
    const hold = ticks => {
      let sum = 0;
      for (let t = 0; t < ticks; t++) {
        store(MOTHER, "storage").energy = 400000;
        store(to, "storage").energy = 0;
        sum += promised(to);
        sim.tick();
      }
      return sum / ticks;
    };
    hold(1000);
    used.arrived = 0;
    const plan = hold(1500);
    const got = used.arrived / 1500;
    const share = plan > 0 ? got / plan : 0;
    return { reading: `${got.toFixed(1)} of ${plan.toFixed(1)}/t planned (${(100 * share).toFixed(0)}%)`, ok: share >= 0.9, share, sim };
  };
}

/** Energy simply appears in one room's `into`. Where does it go? `used` is upgrading and building,
 * `waiting` is stock that still grows, `unmined` is mining the room gave up for it. */
function absorbed(botFile, rcl, extraEt, into) {
  const { sim, used, store } = world(botFile, { [MOTHER]: { rcl, terminal: into === "terminal", storageEnergy: 20000 } });
  const run = ticks => {
    for (let t = 0; t < ticks; t++) {
      store(MOTHER, into).energy = (store(MOTHER, into).energy || 0) + extraEt;
      sim.tick();
    }
  };
  run(2500);
  used.upgrade = used.build = 0;
  sim.resetAudit();
  run(1500);
  const audit = sim.getEnergyAudit(MOTHER);
  const rates = {
    used: used.upgrade + used.build,
    bodies: audit.spawnedTotal,
    waiting: audit.bufDelta,
    rot: audit.pileDecay + audit.tombstoneDecay + audit.otherDeathLoss,
    unmined: -audit.harvested
  };
  for (const k of Object.keys(rates)) rates[k] /= 1500;
  return { rates, sim };
}

function absorb(rcl, extraEt, into = "storage") {
  return botFile => {
    const alone = absorbed(botFile, rcl, 0, into);
    const fed = absorbed(botFile, rcl, extraEt, into);
    const went = Object.fromEntries(
      Object.keys(fed.rates).map(k => [k, Math.round((100 * (fed.rates[k] - alone.rates[k])) / extraEt)])
    );
    return {
      reading: `of the extra: ${Object.entries(went).map(([k, v]) => `${k} ${v}%`).join(", ")}`,
      ok: went.used >= 60,
      went,
      sim: fed.sim
    };
  };
}

function terminalBuilt(botFile) {
  const { sim } = world(botFile, { [MOTHER]: { rcl: 6, storageEnergy: 100000 } });
  const has = type => Object.values(sim.roomObjects).some(o => o && (o.type === type || o.structureType === type));
  sim.run(300);
  const site = has("terminal");
  return { reading: site ? "site placed" : "no site in 300 ticks", ok: site, sim };
}

/** A full room whose only way to a poor one is the terminal: does it load it, and does it send? */
function terminal(preload) {
  return botFile => {
    const { sim, used, store } = world(botFile, {
      [MOTHER]: { rcl: 8, storageEnergy: 500000, terminal: true, terminalEnergy: preload },
      [FAR]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 }
    });
    sim.run(600);
    if (preload) return { reading: `${used.sent} sent`, ok: used.sent > 0, sim };
    const held = (store(MOTHER, "terminal").energy || 0) + used.sent;
    return { reading: `${held} loaded`, ok: held > 0, sim };
  };
}

const LINKS = [
  { id: "start-storage", ask: "a full room begins to feed a poor one", run: start({ rcl: 6 }) },
  { id: "start-young", ask: "... and one without a storage", run: start({ rcl: 3 }) },
  { id: "carry-1", ask: "haulers bring what was planned, next door", run: carry(NEAR) },
  { id: "carry-2", ask: "... and two rooms away", run: carry("W1N3", [NEAR]) },
  { id: "absorb-4", ask: "level 4 grows into 30/t extra", run: absorb(4, 30) },
  { id: "absorb-6", ask: "level 6 grows into 60/t extra", run: absorb(6, 60) },
  { id: "absorb-6-wide", ask: "level 6 grows into 120/t extra", run: absorb(6, 120) },
  { id: "absorb-7", ask: "level 7 grows into 120/t extra", run: absorb(7, 120) },
  { id: "terminal-build", ask: "level 6 places its terminal", run: terminalBuilt },
  { id: "terminal-load", ask: "a full room loads its terminal", run: terminal(0) },
  { id: "terminal-send", ask: "a loaded terminal sends to a poor room", run: terminal(100000) },
  { id: "terminal-unload", ask: "level 6 uses 60/t landing in its terminal", run: absorb(6, 60, "terminal") }
];

/** Runs one link; `sim` stays out of the result so it can cross a process. */
function runLink(id, botFile) {
  const link = LINKS.find(l => l.id === id);
  const { sim, ...result } = link.run(botFile);
  return { id, ask: link.ask, ...result, errors: sim.errors.length };
}

module.exports = { LINKS, runLink };
