/**
 * One room supporting another, cut into its links. Each case holds everything but one link fixed and asks
 * whether that link does its task. Whether support pays is the long run's question, not this gym's.
 */
"use strict";

const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects, makeUnownedRoomObjects } = require("./expandGyms");
const { syntheticMarket, resolveMarket } = require("./market");

const MOTHER = "W1N1";
const NEAR = "W1N2";
const DONOR2 = "W1N3";
const FAR = "W5N1";

/** A world of owned rooms (`cfg.rcl`) and empty corridor rooms, with every creep's use of energy counted. */
function world(botFile, rooms, opts = {}) {
  const names = Object.keys(rooms);
  const owned = names.filter(n => rooms[n] && !rooms[n].unowned);
  const gclLevel = opts.gclLevel !== undefined ? opts.gclLevel : owned.length;
  const sim = new FastSim({ botFile, gclLevel, logConsole: false, audit: true });
  for (const name of names) {
    const cfg = rooms[name];
    const terrain = makeClusterTerrain(name, names, cfg ? cfg.terrain : undefined);
    const objects = !cfg
      ? [{ type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 }]
      : cfg.unowned
      ? makeUnownedRoomObjects(cfg)
      : makeOwnedRoomObjects(name, cfg);
    sim.addRoom(name, terrain, objects);
  }
  const used = { upgrade: 0, build: 0, arrived: 0, arrivedBy: {}, firstArrival: null, firstBuild: null, sent: 0 };
  const haulsTo = room => op =>
    op.kind === "haul" && [`bank:${room}`, `spawn:${room}`].includes(op.inputs.toNodeId);
  const plan = room => (sim.globals?.opsPlans && sim.globals.opsPlans[room] && sim.globals.opsPlans[room].ops) || [];
  const arrivalRoom = opts.arrivalRoom || null;
  sim.onCreepAction = (creep, action, delta) => {
    if (action === "upgradeController") used.upgrade -= delta;
    if (action === "build") {
      used.build -= delta;
      if (arrivalRoom && creep.room === arrivalRoom && used.firstBuild === null) used.firstBuild = sim.gameTime;
    }
    const memory = sim.memoryData.creeps[creep.name] || {};
    if (action === "transfer" || action === "drop") {
      const target = arrivalRoom ? creep.room === arrivalRoom : creep.room !== MOTHER;
      const m = /^haul:spawn:(W\d+N\d+)->/.exec(memory.job || "");
      if (target && m && m[1] !== creep.room && (arrivalRoom || m[1] === MOTHER)) {
        used.arrived -= delta;
        used.arrivedBy[m[1]] = (used.arrivedBy[m[1]] || 0) - delta;
        if (used.firstArrival === null) used.firstArrival = sim.gameTime;
      }
    }
  };
  sim.onTerminalSend = ev => {
    if (ev.resourceType === "energy") used.sent += ev.amount;
  };
  const store = (room, type) => {
    const obj = Object.values(sim.roomObjects).find(o => o && o.room === room && o.type === type);
    return obj && obj.store;
  };
  const promised = (to, from = MOTHER) => plan(from).filter(haulsTo(to)).reduce((n, op) => n + op.score.gives[0].rate, 0);
  return { sim, used, store, promised, plan };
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
function absorbed(botFile, rcl, extraEt, into, windowTicks = 1500) {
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
  run(windowTicks);
  const audit = sim.getEnergyAudit(MOTHER);
  const rates = {
    used: used.upgrade + used.build,
    bodies: audit.spawnedTotal,
    waiting: audit.bufDelta,
    rot: audit.pileDecay + audit.tombstoneDecay + audit.otherDeathLoss,
    unmined: -audit.harvested
  };
  for (const k of Object.keys(rates)) rates[k] /= windowTicks;
  return { rates, sim };
}

function absorb(rcl, extraEt, into = "storage", windowTicks = 1500) {
  return botFile => {
    const alone = absorbed(botFile, rcl, 0, into, windowTicks);
    const fed = absorbed(botFile, rcl, extraEt, into, windowTicks);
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

/** An RCL8 donor feeds an RCL6 child via real `haul:` (`inflowEt > 0`). Measure where the arrived energy goes. */
function absorbDonorRun(botFile, withDonor) {
  const rooms = withDonor
    ? { [MOTHER]: { rcl: 8, storageEnergy: 500000 }, [NEAR]: { rcl: 6, storageEnergy: 0 } }
    : { [NEAR]: { rcl: 6, storageEnergy: 0 } };
  const { sim, store } = world(botFile, rooms, { arrivalRoom: NEAR });
  let childUp = 0;
  let childBuild = 0;
  let childArrived = 0;
  sim.onCreepAction = (creep, action, delta) => {
    if (creep.room !== NEAR) return;
    if (action === "upgradeController") childUp -= delta;
    if (action === "build") childBuild -= delta;
    if (action === "transfer" || action === "drop") {
      const memory = sim.memoryData.creeps[creep.name] || {};
      const m = /^haul:spawn:(W\d+N\d+)->/.exec(memory.job || "");
      if (m && m[1] === MOTHER) childArrived -= delta;
    }
  };
  const run = ticks => {
    for (let t = 0; t < ticks; t++) {
      if (withDonor) store(MOTHER, "storage").energy = 500000;
      sim.tick();
    }
  };
  run(2500);
  childUp = childBuild = childArrived = 0;
  sim.resetAudit();
  run(1500);
  const audit = sim.getEnergyAudit(NEAR);
  const rates = {
    used: childUp + childBuild,
    bodies: audit.spawnedTotal,
    waiting: audit.bufDelta,
    rot: audit.pileDecay + audit.tombstoneDecay + audit.otherDeathLoss,
    unmined: -audit.harvested
  };
  for (const k of Object.keys(rates)) rates[k] /= 1500;
  return { rates, arrivedEt: childArrived / 1500, sim };
}

function absorbDonor(botFile) {
  const alone = absorbDonorRun(botFile, false);
  const fed = absorbDonorRun(botFile, true);
  if (fed.arrivedEt < 1) {
    return { reading: `${fed.arrivedEt.toFixed(1)}/t arrived`, ok: false, arrivedEt: fed.arrivedEt, sim: fed.sim };
  }
  const went = Object.fromEntries(
    Object.keys(fed.rates).map(k => [k, Math.round((100 * (fed.rates[k] - alone.rates[k])) / fed.arrivedEt)])
  );
  return {
    reading: `${fed.arrivedEt.toFixed(1)}/t arrived -> ${Object.entries(went).map(([k, v]) => `${k} ${v}%`).join(", ")}`,
    ok: fed.arrivedEt >= 10 && went.used >= 60,
    arrivedEt: fed.arrivedEt,
    went,
    sim: fed.sim
  };
}

function terminalBuilt(botFile) {
  const { sim } = world(botFile, {
    [MOTHER]: { rcl: 6, storageEnergy: 100000 },
    [FAR]: { rcl: 6, storageEnergy: 0 }
  });
  for (const [i, [x, y]] of [[27, 27], [28, 27]].entries()) {
    const _id = `link_tower_${i}`;
    sim.roomObjects[_id] = { _id, type: "tower", room: MOTHER, x, y, user: "bot", hits: 3000, hitsMax: 3000, store: { energy: 1000 }, storeCapacityResource: { energy: 1000 }, notifyWhenAttacked: true };
  }
  for (const [i, [x, y]] of [[15, 22], [35, 36]].entries()) {
    const _id = `link_scont_${i}`;
    sim.roomObjects[_id] = { _id, type: "container", room: MOTHER, x, y, hits: 250000, hitsMax: 250000, store: { energy: 0 }, storeCapacity: 2000, nextDecayTime: 5000, notifyWhenAttacked: true };
  }
  const has = type => Object.values(sim.roomObjects).some(o => o && o.room === MOTHER && (o.type === type || o.structureType === type));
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

/** Does a room with a spare GCL slot claim an adjacent unowned 2-source room, and stop at one claimer? */
function claimRoom(botFile) {
  const { sim, store, plan } = world(
    botFile,
    { [MOTHER]: { rcl: 4, storageEnergy: 20000 }, [NEAR]: { unowned: true } },
    { gclLevel: 2 }
  );
  const ctrl = Object.values(sim.roomObjects).find(o => o && o.room === NEAR && o.type === "controller");
  const seen = new Set();
  let planned = null;
  let claimed = null;
  let claimers = 0;
  for (let t = 1; t <= 600; t++) {
    store(MOTHER, "storage").energy = 20000;
    sim.tick();
    if (planned === null && plan(MOTHER).some(op => op.kind === "claim")) planned = t;
    for (const o of Object.values(sim.roomObjects)) {
      if (o && o.type === "creep" && o.spawning && !seen.has(o._id)) {
        seen.add(o._id);
        const job = (sim.memoryData.creeps[o.name] || {}).job || "";
        if (job.startsWith("claim:")) claimers += 1;
      }
    }
    if (claimed === null && ctrl.user === "bot") claimed = t;
    if (claimed !== null && t >= claimed + 120) break;
  }
  return {
    reading: `planned at tick ${planned ?? "never"}, claimed ${claimed ?? "never"}, ${claimers} claimer(s)`,
    ok: claimed !== null && claimed <= 400 && claimers <= 2,
    planned,
    claimed,
    claimers,
    sim
  };
}

/** With a warm mother and the child already claimed, how many ticks until the child's first spawn stands? */
function spawn1Build(botFile) {
  const { sim, used, store } = world(
    botFile,
    { [MOTHER]: { rcl: 4, storageEnergy: 20000 }, [NEAR]: { unowned: true } },
    { gclLevel: 2, arrivalRoom: NEAR }
  );
  sim.user.gcl = 0;
  for (let t = 0; t < 400; t++) {
    store(MOTHER, "storage").energy = 20000;
    sim.tick();
  }
  const tClaim = sim.gameTime;
  sim.users.bot.gcl = 1e9;
  sim.gclLevel = 2;
  const ctrl = Object.values(sim.roomObjects).find(o => o && o.room === NEAR && o.type === "controller");
  ctrl.user = "bot";
  ctrl.level = 1;
  ctrl.progress = 0;
  sim.roomObjects["spawnSite_W1N2"] = {
    _id: "spawnSite_W1N2",
    type: "constructionSite",
    structureType: "spawn",
    room: NEAR,
    x: 25,
    y: 25,
    user: "bot",
    progress: 0,
    progressTotal: 15000
  };
  const childSources = new Map(
    Object.values(sim.roomObjects)
      .filter(o => o && o.room === NEAR && o.type === "source")
      .map(s => [`src:${s._id}`, s])
  );
  const preClaim = new Set(
    Object.values(sim.roomObjects)
      .filter(o => o && o.type === "creep")
      .map(o => o._id)
  );
  const spawnedAt = {};
  const walked = [];
  const arrived = new Set();
  const seen = new Set();
  let built = null;
  used.firstBuild = null;
  for (let t = 1; t <= 2000 && built === null; t++) {
    store(MOTHER, "storage").energy = 20000;
    sim.tick();
    for (const o of Object.values(sim.roomObjects)) {
      if (!o) continue;
      if (o.type === "spawn" && o.room === NEAR && built === null) built = t;
      if (o.type === "creep" && !preClaim.has(o._id)) {
        const job = (sim.memoryData.creeps[o.name] || {}).job || "";
        if (!job.startsWith("mine:")) continue;
        const src = childSources.get(job.slice(5));
        if (!src) continue;
        if (o.spawning && !seen.has(o._id)) {
          seen.add(o._id);
          spawnedAt[o._id] = t;
        }
        if (!o.spawning && !arrived.has(o._id) && o.room === NEAR && Math.max(Math.abs(o.x - src.x), Math.abs(o.y - src.y)) <= 1) {
          arrived.add(o._id);
          walked.push(t - (spawnedAt[o._id] || t));
        }
      }
    }
  }
  const firstBuild = used.firstBuild !== null ? used.firstBuild - tClaim : null;
  const maxWalk = walked.length > 0 ? Math.max(...walked) : null;
  return {
    reading: `built ${built !== null ? `+${built}t` : "never"}, first build ${firstBuild !== null ? `+${firstBuild}t` : "never"}, miner walk ${maxWalk !== null ? `${maxWalk}t` : "none"}`,
    ok: built !== null && built <= 1500,
    built,
    firstBuild,
    minerWalk: maxWalk,
    sim
  };
}

/** Two full donors feeding one poor child: does total arrival match planned without donor oscillation? */
function carryTwoDonors(donorStor = 280000) {
  return botFile => {
    const rooms = {
      [MOTHER]: { rcl: 8, storageEnergy: donorStor },
      [DONOR2]: { rcl: 8, storageEnergy: donorStor },
      [NEAR]: { rcl: 6, storageEnergy: 0 }
    };
    const { sim, used, store, promised } = world(botFile, rooms, { gclLevel: 3, arrivalRoom: NEAR });
    const donors = [MOTHER, DONOR2];
    const hold = (ticks, trackFlips) => {
      const sum = { [MOTHER]: 0, [DONOR2]: 0 };
      const flips = { [MOTHER]: 0, [DONOR2]: 0 };
      const prev = {};
      for (let t = 0; t < ticks; t++) {
        for (const d of donors) store(d, "storage").energy = donorStor;
        store(NEAR, "storage").energy = 0;
        for (const d of donors) {
          const p = promised(NEAR, d);
          sum[d] += p;
          if (trackFlips) {
            const on = p > 0;
            if (prev[d] !== undefined && prev[d] !== on) flips[d] += 1;
            prev[d] = on;
          }
        }
        sim.tick();
      }
      return {
        plan: Object.fromEntries(donors.map(d => [d, sum[d] / ticks])),
        flips
      };
    };
    hold(1000, false);
    used.arrived = 0;
    used.arrivedBy = {};
    const res = hold(1500, true);
    const p1 = res.plan[MOTHER];
    const p2 = res.plan[DONOR2];
    const g1 = (used.arrivedBy[MOTHER] || 0) / 1500;
    const g2 = (used.arrivedBy[DONOR2] || 0) / 1500;
    const planTotal = p1 + p2;
    const gotTotal = g1 + g2;
    const share = planTotal > 0 ? gotTotal / planTotal : 0;
    const maxFlips = Math.max(res.flips[MOTHER], res.flips[DONOR2]);
    return {
      reading: `${gotTotal.toFixed(1)}/${planTotal.toFixed(1)}/t (${(100 * share).toFixed(0)}%), ${MOTHER} ${g1.toFixed(1)}/${p1.toFixed(1)} f${res.flips[MOTHER]}, ${DONOR2} ${g2.toFixed(1)}/${p2.toFixed(1)} f${res.flips[DONOR2]}`,
      ok: planTotal > 0 && share >= 0.9 && maxFlips <= 1,
      share,
      flips: res.flips,
      sim
    };
  };
}

/** At GCL 3 with 3/3 claimed rooms and a better 4th room, does the bot shed swampy W2N1 and claim W1N2? */
function shedRoom(botFile) {
  const { sim, store } = world(
    botFile,
    {
      [MOTHER]: { rcl: 4, storageEnergy: 20000 },
      W0N1: {
        rcl: 2,
        spawns: 1,
        extensions: 5,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: [[8, 20], [8, 32]],
        controller: [14, 10]
      },
      W2N1: {
        rcl: 1,
        spawns: 0,
        extensions: 0,
        storage: false,
        links: false,
        ctrlContainer: false,
        sources: [[8, 20], [8, 35]],
        controller: [8, 10],
        terrain: { verticalSwamp: [15, 44] }
      },
      [NEAR]: {
        unowned: true,
        sources: [[20, 42], [30, 42]],
        controller: [10, 8],
        terrain: { walls: [[1, 24, 42, 24]] }
      }
    },
    { gclLevel: 3 }
  );
  const startOwned = [MOTHER, "W0N1", "W2N1"];
  const ctrl = room => Object.values(sim.roomObjects).find(o => o && o.room === room && o.type === "controller");
  let tShed = null;
  let tClaimed = null;
  for (let t = 1; t <= 600; t++) {
    store(MOTHER, "storage").energy = 20000;
    sim.tick();
    if (tShed === null && startOwned.some(r => ctrl(r).user !== "bot")) tShed = t;
    if (tClaimed === null && ctrl(NEAR).user === "bot") tClaimed = t;
    if (tShed !== null && tClaimed !== null) break;
  }
  const ownedEnd = [MOTHER, "W0N1", "W2N1", NEAR].filter(r => ctrl(r).user === "bot");
  const shed = startOwned.filter(r => !ownedEnd.includes(r));
  return {
    reading: `shed ${shed.length ? `${shed.join(",")}@${tShed}` : "none"}, claimed ${tClaimed ?? "never"}, owns ${ownedEnd.join(",")}`,
    ok: shed.includes("W2N1") && tClaimed !== null,
    shed,
    tShed,
    tClaimed,
    sim
  };
}

/** An RCL 8 room (2 sources, healthy storage) beside a climbing RCL 7 room (1 source, empty storage):
 * does the RCL 8 room stop burning energy on itself and forward it to the climbing room? */
function lastRoom(botFile) {
  const { sim, used } = world(
    botFile,
    {
      [MOTHER]: { rcl: 8, storageEnergy: 50000 },
      [NEAR]: { rcl: 7, sources: [[14, 21]], storageEnergy: 0 }
    },
    { gclLevel: 2, arrivalRoom: NEAR }
  );
  let selfUp = 0;
  let childUp = 0;
  const origAction = sim.onCreepAction;
  sim.onCreepAction = (creep, action, delta) => {
    origAction(creep, action, delta);
    if (action === "upgradeController") {
      if (creep.room === MOTHER) selfUp -= delta;
      if (creep.room === NEAR) childUp -= delta;
    }
  };
  const hold = ticks => {
    sim.run(ticks);
  };
  hold(1000);
  selfUp = 0;
  childUp = 0;
  used.arrivedBy = {};
  used.sent = 0;
  hold(1500);
  const selfEt = selfUp / 1500;
  const sentEt = ((used.arrivedBy[MOTHER] || 0) + used.sent) / 1500;
  const childEt = childUp / 1500;
  return {
    reading: `R8 self ${selfEt.toFixed(1)}/t, sent ${sentEt.toFixed(1)}/t, child up ${childEt.toFixed(1)}/t`,
    ok: sentEt >= 10 && selfEt <= 5,
    selfEt,
    sentEt,
    childEt,
    sim
  };
}

/** Three RCL 8 donors (mixed empty and stocked storages, all with terminals) feeding one RCL 6 terminal room. */
function termMultiDonor(botFile) {
  const donors = [MOTHER, "W0N1", "W4N1"];
  const { sim, used, store, plan } = world(
    botFile,
    {
      [MOTHER]: { rcl: 8, storageEnergy: 40000, terminal: true, terminalEnergy: 0 },
      W0N1: { rcl: 8, storageEnergy: 40000, terminal: true, terminalEnergy: 0 },
      W2N1: null,
      W3N1: null,
      W4N1: { rcl: 8, storageEnergy: 40000, terminal: true, terminalEnergy: 0 },
      [NEAR]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 }
    },
    { gclLevel: 4, arrivalRoom: NEAR }
  );
  let childUp = 0;
  let termUnloadOps = 0;
  let maxTermEnergy = 0;
  const donorsSending = new Set();
  const origAction = sim.onCreepAction;
  sim.onCreepAction = (creep, action, delta) => {
    origAction(creep, action, delta);
    if (action === "upgradeController" && creep.room === NEAR) childUp -= delta;
  };
  const origSend = sim.onTerminalSend;
  sim.onTerminalSend = ev => {
    origSend(ev);
    if (ev.resourceType === "energy" && ev.to === NEAR && donors.includes(ev.from)) donorsSending.add(ev.from);
  };
  const isTermUnload = room => op =>
    op.kind === "haul" && op.inputs.toNodeId === `spawn:${room}` && (op.inputs.supply?.at || "").startsWith("terminal:");
  sim.run(1200);
  childUp = 0;
  termUnloadOps = 0;
  maxTermEnergy = 0;
  donorsSending.clear();
  used.sent = 0;
  for (let t = 0; t < 1500; t++) {
    sim.tick();
    const termE = store(NEAR, "terminal")?.energy || 0;
    if (termE > maxTermEnergy) maxTermEnergy = termE;
    for (const d of donors) {
      if (plan(d).some(isTermUnload(d))) termUnloadOps += 1;
    }
  }
  const childEt = childUp / 1500;
  const ok = childEt >= 40 && termUnloadOps === 0 && donorsSending.size >= 2 && maxTermEnergy <= 300000;
  return {
    reading: `child ${childEt.toFixed(1)}/t, ${donorsSending.size}/3 donors sent, unloadTicks ${termUnloadOps}, maxTerm ${maxTermEnergy}`,
    ok,
    childEt,
    donorsSending: donorsSending.size,
    termUnloadOps,
    maxTermEnergy,
    sim
  };
}

/** One RCL 8 donor connected over land at lin=3 (d~150) with terminals on both ends, empty then full target terminal. */
function termVsHaulFar(botFile) {
  const TARGET = "W4N1";
  const { sim, used, store, plan } = world(botFile, {
    [MOTHER]: { rcl: 8, storageEnergy: 400000, terminal: true, terminalEnergy: 0 },
    W2N1: null,
    W3N1: null,
    [TARGET]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 }
  });
  const isLandHaul = op => op.kind === "haul" && [`bank:${TARGET}`, `spawn:${TARGET}`].includes(op.inputs.toNodeId);
  const isTermUnload = op =>
    op.kind === "haul" &&
    op.inputs.toNodeId === `spawn:${MOTHER}` &&
    (op.inputs.supply?.at || "").startsWith("terminal:");
  let landHaulA = 0;
  for (let t = 0; t < 1500; t++) {
    sim.tick();
    if (plan(MOTHER).some(isLandHaul)) landHaulA += 1;
  }
  const sentA = used.sent;
  const targetTerm = store(TARGET, "terminal");
  if (targetTerm) {
    targetTerm.energy = 0;
    targetTerm.H = 300000;
  }
  let landHaulB = 0;
  let termUnloadB = 0;
  for (let t = 0; t < 200; t++) {
    if (targetTerm) {
      targetTerm.energy = 0;
      targetTerm.H = 300000;
    }
    sim.tick();
    const ops = plan(MOTHER);
    if (ops.some(isLandHaul)) landHaulB += 1;
    if (ops.some(isTermUnload)) termUnloadB += 1;
  }
  const ok = sentA > 0 && landHaulA === 0 && landHaulB === 0 && termUnloadB === 0;
  return {
    reading: `sent ${sentA}, landA ${landHaulA}, landB ${landHaulB}, unloadB ${termUnloadB}`,
    ok,
    sentA,
    landHaulA,
    landHaulB,
    termUnloadB,
    sim
  };
}

/** One RCL 8 donor facing a lin=3 target (listed first) and a lin=1 target: prefers the lower-tax lin=1 room. */
function termRangePick(botFile) {
  const FAR_TARGET = "W4N1";
  const { sim, store } = world(
    botFile,
    {
      [MOTHER]: { rcl: 8, storageEnergy: 40000, terminal: true, terminalEnergy: 0 },
      W2N1: null,
      W3N1: null,
      [FAR_TARGET]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 },
      [NEAR]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 }
    },
    { gclLevel: 3, arrivalRoom: NEAR }
  );
  let sentNear = 0;
  let sentFar = 0;
  const origSend = sim.onTerminalSend;
  sim.onTerminalSend = ev => {
    origSend(ev);
    if (ev.resourceType !== "energy" || ev.from !== MOTHER) return;
    if (ev.to === NEAR) sentNear += ev.amount;
    else if (ev.to === FAR_TARGET) sentFar += ev.amount;
  };
  for (let t = 0; t < 1000; t++) {
    const sFar = store(FAR_TARGET, "storage");
    const sNear = store(NEAR, "storage");
    const tFar = store(FAR_TARGET, "terminal");
    const tNear = store(NEAR, "terminal");
    if (sFar) sFar.energy = 0;
    if (sNear) sNear.energy = 0;
    if (tFar) tFar.energy = 0;
    if (tNear) tNear.energy = 0;
    sim.tick();
  }
  const ok = sentNear > 0 && sentNear > sentFar * 2;
  return {
    reading: `near ${sentNear}, far ${sentFar}`,
    ok,
    sentNear,
    sentFar,
    sim
  };
}

/** With one spare GCL slot, picks a farther 2-source room over a closer 1-source room. */
function claimOrder2Src(botFile) {
  const ONE_SRC = NEAR;
  const TWO_SRC = "W0N1";
  const { sim, store } = world(
    botFile,
    {
      [MOTHER]: { rcl: 4, storageEnergy: 20000 },
      [ONE_SRC]: { unowned: true, sources: [[25, 25]], controller: [25, 40] },
      [TWO_SRC]: { unowned: true, sources: [[20, 42], [30, 42]], controller: [40, 10] }
    },
    { gclLevel: 2 }
  );
  const ctrl1 = Object.values(sim.roomObjects).find(o => o && o.room === ONE_SRC && o.type === "controller");
  const ctrl2 = Object.values(sim.roomObjects).find(o => o && o.room === TWO_SRC && o.type === "controller");
  let claimed1 = false;
  let claimed2 = false;
  for (let t = 0; t < 600; t++) {
    const st = store(MOTHER, "storage");
    if (st) st.energy = 20000;
    sim.tick();
    if (ctrl1 && ctrl1.user === "bot") claimed1 = true;
    if (ctrl2 && ctrl2.user === "bot") claimed2 = true;
    if (claimed1 || claimed2) break;
  }
  const ok = claimed2 && !claimed1;
  return {
    reading: claimed2 ? `claimed 2-src ${TWO_SRC}` : claimed1 ? `claimed 1-src ${ONE_SRC}` : "nothing claimed",
    ok,
    claimed1,
    claimed2,
    sim
  };
}

/** One stocked RCL 8 donor balances terminal energy across two equal lin=1 RCL 6 climbing rooms. */
function donorSplit2Children(botFile) {
  const CHILD_A = NEAR;
  const CHILD_B = "W0N1";
  const { sim } = world(
    botFile,
    {
      [MOTHER]: { rcl: 8, storageEnergy: 200000, terminal: true, terminalEnergy: 100000 },
      [CHILD_A]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 },
      [CHILD_B]: { rcl: 6, storageEnergy: 0, terminal: true, terminalEnergy: 0 }
    },
    { gclLevel: 3 }
  );
  let sentA = 0;
  let sentB = 0;
  const origSend = sim.onTerminalSend;
  sim.onTerminalSend = ev => {
    origSend(ev);
    if (ev.resourceType !== "energy" || ev.from !== MOTHER) return;
    if (ev.to === CHILD_A) sentA += ev.amount;
    else if (ev.to === CHILD_B) sentB += ev.amount;
  };
  sim.run(1000);
  const ok = sentA >= 10000 && sentB >= 10000;
  return {
    reading: `A ${sentA}, B ${sentB}`,
    ok,
    sentA,
    sentB,
    sim
  };
}

const LINKS = [
  { id: "start-storage", ask: "a full room begins to feed a poor one", run: start({ rcl: 6 }) },
  { id: "start-young", ask: "... and one without a storage", run: start({ rcl: 3 }) },
  { id: "carry-1", ask: "haulers bring what was planned, next door", run: carry(NEAR) },
  { id: "carry-2", ask: "... and two rooms away", run: carry("W1N3", [NEAR]) },
  { id: "carry-2donors", ask: "two full rooms feed one poor room together", run: carryTwoDonors(280000) },
  { id: "absorb-4", ask: "level 4 grows into 30/t extra", run: absorb(4, 30) },
  { id: "absorb-6", ask: "level 6 grows into 60/t extra", run: absorb(6, 60) },
  { id: "absorb-6-wide", ask: "level 6 grows into 120/t extra", run: absorb(6, 120) },
  { id: "absorb-7", ask: "level 7 grows into 120/t extra", run: absorb(7, 120) },
  { id: "absorb-donor", ask: "level 6 uses real haul: donor inflow", run: absorbDonor },
  { id: "claim-room", ask: "a room with a free slot claims its neighbour", run: claimRoom },
  { id: "spawn1-build", ask: "a mother builds a claimed room's first spawn", run: spawn1Build },
  { id: "shed-room", ask: "GCL-capped room sheds weakest claim for better", run: shedRoom },
  { id: "last-room", ask: "RCL 8 forwards energy instead of self-upgrade", run: lastRoom },
  { id: "terminal-build", ask: "level 6 places its terminal", run: terminalBuilt },
  { id: "terminal-load", ask: "a full room loads its terminal", run: terminal(0) },
  { id: "terminal-send", ask: "a loaded terminal sends to a poor room", run: terminal(100000) },
  { id: "terminal-unload", ask: "level 6 uses 60/t landing in its terminal", run: absorb(6, 60, "terminal", 3000) },
  { id: "term-multi-donor", ask: "three RCL 8 donors feed one RCL 6 room by terminal", run: termMultiDonor },
  { id: "term-vs-haul-far", ask: "lin=3 donor prefers terminal over land haul even when target is full", run: termVsHaulFar },
  { id: "term-range-pick", ask: "donor prefers lower-tax lin=1 terminal over lin=3 target", run: termRangePick },
  { id: "claim-order-2src", ask: "with one slot, picks farther 2-source room over closer 1-source", run: claimOrder2Src },
  { id: "donor-split-2children", ask: "one RCL 8 donor balances terminal sends across two equal RCL 6 rooms", run: donorSplit2Children }
];

const LAB_OFFSETS_6 = [
  [1, 0],
  [2, 0],
  [1, 2],
  [0, 0],
  [0, 1],
  [0, 2]
];

function boostRoomObjects(level, opts = {}) {
  const labCount = opts.labs || 3;
  const at = (dx, dy) => ({ x: 32 + dx, y: 27 + dy });
  const terminal = at(2, 2);
  const labs = LAB_OFFSETS_6.slice(0, labCount).map(([dx, dy]) => at(dx, dy));
  const reserved = new Set(
    [terminal, ...labs, { x: 25, y: 25 }, { x: 23, y: 25 }, { x: 25, y: 23 }, { x: 25, y: 10 }, { x: 40, y: 25 }, { x: 10, y: 25 }].map(
      p => `${p.x},${p.y}`
    )
  );
  const extCap = level >= 8 ? 200 : level >= 7 ? 100 : 50;
  const extCount = level >= 8 ? 60 : level >= 7 ? 50 : 40;
  const exts = [];
  for (let y = 17; y <= 37 && exts.length < extCount; y += 2) {
    for (let x = 5; x <= 45 && exts.length < extCount; x += 2) {
      if (Math.abs(x - 25) <= 2 && Math.abs(y - 25) <= 2) continue;
      if (x >= 31 && x <= 36 && y >= 26 && y <= 31) continue;
      if (reserved.has(`${x},${y}`)) continue;
      exts.push({ type: "extension", x, y, level, energy: extCap });
    }
  }
  const spawns = [{ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }];
  if (level >= 7) spawns.push({ type: "spawn", name: "Spawn2", x: 23, y: 25, energy: 300 });
  return [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    ...spawns,
    { type: "storage", x: 25, y: 23, energy: opts.storageEnergy !== undefined ? opts.storageEnergy : 50000 },
    { type: "terminal", ...terminal, energy: opts.terminalEnergy !== undefined ? opts.terminalEnergy : 5000, store: opts.terminalStore || {} },
    ...labs.map(p => ({ type: "lab", ...p })),
    ...exts
  ];
}

function boostUpgradeGh(opts = {}) {
  const { useMarket = false, terminalGH = 0, ticks = useMarket ? 8000 : 2500 } = opts;
  return botFile => {
    const sim = new FastSim({ botFile, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(
      MOTHER,
      makeClusterTerrain(MOTHER, [MOTHER]),
      boostRoomObjects(6, { labs: 3, terminalStore: terminalGH > 0 ? { GH: terminalGH } : {} })
    );
    const market = useMarket ? syntheticMarket(resolveMarket("cheap")) : null;
    if (market) market.open(sim, { setCredits: true });

    const totalGH = () => Object.values(sim.roomObjects).reduce((n, o) => n + ((o && o.store && o.store.GH) || 0), 0);
    const rawBids = () => Object.values(sim.marketOrders).filter(o => o.user && o.type === "buy").length;
    const credits0 = sim.credits;
    let firstBoostTick = null;
    let cpAll = 0;
    let eAll = 0;
    let cpPost = 0;
    let ePost = 0;
    let ghSeen = totalGH();
    let ghConsumed = 0;

    for (let t = 1; t <= ticks; t++) {
      const ghBefore = totalGH();
      sim.tick();
      if (market) market.step(sim);
      const ghAfter = totalGH();
      if (ghAfter < ghBefore) {
        const used = ghBefore - ghAfter;
        const boostedNow = Object.values(sim.roomObjects).some(
          o => o && o.type === "creep" && Array.isArray(o.body) && o.body.some(p => p.type === "work" && p.boost === "GH")
        );
        if (boostedNow) {
          ghConsumed += used;
          if (firstBoostTick === null) firstBoostTick = t;
        }
      }
      if (firstBoostTick === null) {
        const hasBoosted = Object.values(sim.roomObjects).some(
          o => o && o.type === "creep" && Array.isArray(o.body) && o.body.some(p => p.type === "work" && p.boost === "GH")
        );
        if (hasBoosted) firstBoostTick = t;
      }
      ghSeen = Math.max(ghSeen, ghAfter);
      const logs = (sim.eventLogs && sim.eventLogs[MOTHER]) || [];
      for (const ev of logs) {
        if (ev.event !== C.EVENT_UPGRADE_CONTROLLER) continue;
        cpAll += ev.data.amount;
        eAll += ev.data.energySpent;
        if (firstBoostTick !== null) {
          cpPost += ev.data.amount;
          ePost += ev.data.energySpent;
        }
      }
    }
    const cpPerEnergy = eAll > 0 ? cpAll / eAll : 0;
    const postCpPerEnergy = ePost > 0 ? cpPost / ePost : 0;
    const spent = credits0 - sim.credits;
    const ok = firstBoostTick !== null && ghConsumed >= 300 && ePost >= 2000 && postCpPerEnergy >= 1.35;
    const mktNote = useMarket ? `, spent ${Math.round(spent)}cr, ghPeak ${ghSeen}, bids ${rawBids()}` : "";
    return {
      reading: `boost@${firstBoostTick ?? "never"}, GH ${ghConsumed}, full ${cpPerEnergy.toFixed(3)}, post ${postCpPerEnergy.toFixed(3)} CP/e (ceil 1.500)${mktNote}`,
      ok,
      firstBoostTick,
      ghConsumed,
      cpPerEnergy,
      postCpPerEnergy,
      creditsSpent: Math.round(spent),
      sim
    };
  };
}

function bodyCost(body) {
  return (body || []).reduce((sum, p) => sum + (C.BODYPART_COST[p.type || p] || 0), 0);
}

/** Long 2-room swamp haul from W1N3 -> W1N2 (swamp) -> W1N1 (RCL7, 6 labs, KH/ZO/UO stocked). */
function boostHaulMine(opts = {}) {
  const ticks = opts.ticks || 3000;
  const warm = opts.warm || 1000;
  const measure = ticks - warm;
  return botFile => {
    const rooms = [MOTHER, NEAR, "W1N3"];
    const sim = new FastSim({ botFile, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(
      MOTHER,
      makeClusterTerrain(MOTHER, rooms),
      boostRoomObjects(7, { labs: 6, terminalStore: { KH: 3000, ZO: 3000, UO: 3000 } })
    );
    sim.addRoom(NEAR, makeClusterTerrain(NEAR, rooms, { swampBelt: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0, reservation: { user: "bot", endTime: 1001 } }
    ]);
    const w1n3Objects = makeUnownedRoomObjects({ sources: [[25, 25]], controller: [25, 10] });
    for (const o of w1n3Objects) {
      if (o.type === "controller") o.reservation = { user: "bot", endTime: 1001 };
    }
    sim.addRoom("W1N3", makeClusterTerrain("W1N3", rooms), w1n3Objects);

    const remoteSrc = Object.values(sim.roomObjects).find(o => o && o.room === "W1N3" && o.type === "source");
    const srcTag = remoteSrc ? remoteSrc._id : "W1N3";
    const remoteCtrl = Object.values(sim.roomObjects).find(o => o && o.room === "W1N3" && o.type === "controller");
    const ctrlTag = remoteCtrl ? remoteCtrl._id : "W1N3";
    const seenSpawn = new Set();
    const boosted = { KH: 0, ZO: 0, UO: 0 };
    const seenBoostCreep = new Set();
    let arrived = 0;
    let spawnEnergy = 0;
    let spawnParts = 0;

    const origAction = sim.onCreepAction;
    sim.onCreepAction = (creep, action, delta) => {
      if (origAction) origAction(creep, action, delta);
      if (creep.room === MOTHER && (action === "transfer" || action === "drop")) {
        const job = (sim.memoryData.creeps[creep.name] || {}).job || "";
        if (job.startsWith(`haul:src:${srcTag}`)) arrived -= delta;
      }
    };

    for (let t = 1; t <= ticks; t++) {
      const stor = Object.values(sim.roomObjects).find(o => o && o.room === MOTHER && o.type === "storage");
      if (stor && stor.store) stor.store.energy = Math.max(stor.store.energy || 0, 20000);
      if (t === warm + 1) arrived = 0;
      sim.tick();
      for (const o of Object.values(sim.roomObjects)) {
        if (!o || o.type !== "creep" || !Array.isArray(o.body)) continue;
        const job = (sim.memoryData.creeps[o.name] || {}).job || "";
        const isRemote =
          job.includes(srcTag) || (job.startsWith("reserve:ctrl:") && (job.includes("W1N3") || job.includes(ctrlTag)));
        if (t > warm && isRemote && o.spawning && !seenSpawn.has(o._id)) {
          seenSpawn.add(o._id);
          spawnEnergy += bodyCost(o.body);
          spawnParts += o.body.length;
        }
        if (isRemote && !seenBoostCreep.has(`${o._id}`)) {
          let any = false;
          for (const p of o.body) {
            if (p.boost && boosted[p.boost] !== undefined) {
              boosted[p.boost] += 1;
              any = true;
            }
          }
          if (any) seenBoostCreep.add(`${o._id}`);
        }
      }
    }

    const arrivedEt = arrived / Math.max(1, measure);
    const spawnCostPerLanded = arrived > 0 ? spawnEnergy / arrived : Infinity;
    const ok = boosted.KH > 0 && boosted.ZO > 0 && boosted.UO > 0 && arrivedEt >= 5;
    return {
      reading: `KH ${boosted.KH}, ZO ${boosted.ZO}, UO ${boosted.UO}, arrived ${arrivedEt.toFixed(1)}/t, spawn ${spawnEnergy}e (${spawnParts}p, ${Number.isFinite(spawnCostPerLanded) ? spawnCostPerLanded.toFixed(2) : "inf"} e/landed)`,
      ok,
      boosted,
      arrivedEt,
      spawnEnergy,
      spawnParts,
      spawnCostPerLanded,
      sim
    };
  };
}

const BOOST_LINKS = [
  { id: "boost-upgrade-gh", ask: "level 6 buys+reacts GH via cheap market (>=1.35 CP/e)", run: boostUpgradeGh({ useMarket: true, ticks: 8000 }) },
  { id: "boost-upgrade-stock", ask: "level 6 boosts upgraders from stocked GH (>=1.35 CP/e)", run: boostUpgradeGh({ useMarket: false, terminalGH: 3000, ticks: 2500 }) },
  { id: "boost-haul-mine", ask: "level 7 boosts long/swamp haul+mine (KH+ZO+UO)", run: boostHaulMine({ ticks: 3000, warm: 1000 }) }
];

const ALL_LINKS = [...LINKS, ...BOOST_LINKS];

/** Runs one link; `sim` stays out of the result so it can cross a process. */
function runLink(id, botFile) {
  const link = ALL_LINKS.find(l => l.id === id);
  if (!link) throw new Error(`unknown link case: ${id}`);
  const { sim, ...result } = link.run(botFile);
  return { id, ask: link.ask, ...result, errors: sim.errors.length };
}

module.exports = { LINKS, BOOST_LINKS, runLink };
