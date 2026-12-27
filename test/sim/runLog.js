/**
 * One run, one log: everything a later question needs without running again.
 * Call observe() after every sim.tick(), then close() for the rows.
 */
"use strict";

const C = require("@screeps/common/lib/constants");
const { bankEnergyOf } = require("./profit");

const WINDOW = 100;

function openRunLog(sim, home) {
  const rows = [];
  let moved = {};
  let rot = {};
  let busy = 0;
  let idleFull = 0;
  let ticks = 0;
  let ledgerStart;
  let choice = null;

  sim.onCreepAction = (creep, action, delta) => {
    const job = sim.memoryData.creeps?.[creep.name]?.job;
    if (!job) return;
    const op = (moved[job] ??= { took: 0, put: 0, by: {} });
    if (delta > 0) op.took += delta;
    else op.put -= delta;
    op.by[action] = (op.by[action] || 0) + delta;
  };

  const placeWith = (pile, landmarks) => {
    let best = "open";
    let reach = 4;
    if (landmarks) {
      for (let i = 0; i < landmarks.length; i++) {
        const o = landmarks[i];
        const d = Math.max(Math.abs(o.x - pile.x), Math.abs(o.y - pile.y));
        if (d < reach) {
          reach = d;
          best = o.type === "source" ? `source ${o.x},${o.y}` : o.type;
        }
      }
    }
    return `${pile.room} ${best}`;
  };

  const flushChoice = () => {
    if (choice) rows.push({ type: "spawn", ...choice });
    choice = null;
  };

  const noteChoice = () => {
    const pick = sim.memoryData.opsSpawn?.[home];
    if (!pick || pick.tick !== sim.gameTime - 1) return;
    const { tick, energy, savings, ...what } = pick;
    const same = choice && JSON.stringify(what) === choice.key;
    if (!same) flushChoice();
    choice = same
      ? { ...choice, to: tick, n: choice.n + 1 }
      : { from: tick, to: tick, n: 1, ...what, energy, savings, key: JSON.stringify(what) };
  };

  const closeWindow = () => {
    const buildings = {};
    const sites = [];
    let creeps = 0;
    const bankEnergy = bankEnergyOf(sim.roomObjects, home);
    for (const o of Object.values(sim.roomObjects)) {
      if (!o) continue;
      if (o.type === "creep") creeps++;
      else if (o.type === "constructionSite") sites.push({ type: o.structureType, progress: o.progress || 0 });
      else if (C.CONSTRUCTION_COST[o.type]) buildings[o.type] = (buildings[o.type] || 0) + 1;
    }
    const ops = {};
    const variances = sim.memoryData.opsVariance?.[home];
    const start = sim.memoryData.opsLedger?.[home]?.start;
    if (start !== ledgerStart && ledgerStart !== undefined) {
      for (const v of variances || []) {
        const { id, ...line } = v;
        ops[id] = line;
      }
    }
    ledgerStart = start;
    for (const [id, m] of Object.entries(moved)) ops[id] = { ...ops[id], ...m };
    const summary = sim.roomSummary(home);
    rows.push({
      type: "window",
      tick: sim.gameTime,
      cp: summary.totalCp,
      rcl: summary.rcl,
      creeps,
      spawnBusy: busy / ticks,
      spawnIdleFull: idleFull / ticks,
      bankEnergy,
      buildings,
      sites,
      piles: Object.fromEntries(
        Object.entries(rot).map(([k, v]) => [k, { rot: v.rot / ticks, avg: v.size / ticks }])
      ),
      ops
    });
    moved = {};
    rot = {};
    busy = 0;
    idleFull = 0;
    ticks = 0;
  };

  let homeController = null;
  const findHomeController = () => {
    if (homeController && sim.roomObjects[homeController._id] === homeController) return homeController;
    homeController = null;
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (o && o.room === home && o.type === "controller") {
        homeController = o;
        break;
      }
    }
    return homeController;
  };

  return {
    observe() {
      ticks++;
      let spawning = false;
      let energyNow = 0;
      let energyCap = 0;
      const ctrl = findHomeController();
      const rcl = (ctrl && ctrl.level) || 1;
      const extCap = rcl >= 8 ? 200 : rcl >= 7 ? 100 : 50;
      const piles = [];
      const landmarksByRoom = new Map();
      for (const id in sim.roomObjects) {
        const o = sim.roomObjects[id];
        if (!o) continue;
        if (o.room === home && o.type === "spawn") {
          if (o.spawning) spawning = true;
          energyNow += o.store?.energy || 0;
          energyCap += 300;
        } else if (o.room === home && o.type === "extension") {
          energyNow += o.store?.energy || 0;
          energyCap += o.energyCapacity || extCap;
        }
        if (o.type === "energy" && o.energy > 0) {
          piles.push(o);
        } else if (o.type === "source" || o.type === "controller" || o.type === "spawn") {
          let list = landmarksByRoom.get(o.room);
          if (!list) {
            list = [];
            landmarksByRoom.set(o.room, list);
          }
          list.push(o);
        }
      }
      for (let i = 0; i < piles.length; i++) {
        const pile = piles[i];
        const at = (rot[placeWith(pile, landmarksByRoom.get(pile.room))] ??= { rot: 0, size: 0 });
        at.rot += Math.ceil(pile.energy / C.ENERGY_DECAY);
        at.size += pile.energy;
      }
      if (spawning) busy++;
      else if (energyCap > 0 && energyNow >= energyCap) idleFull++;
      noteChoice();
      if (ticks === WINDOW) closeWindow();
    },
    close() {
      if (ticks > 0) closeWindow();
      flushChoice();
      delete sim.onCreepAction;
      for (const row of rows) delete row.key;
      return rows;
    }
  };
}

/**
 * What the ops promised against what they gave, per tick: each job over the
 * whole log, and CP + construction for every `step` ticks.
 */
function variance(rows, step = 1000) {
  const windows = rows.filter(r => r.type === "window");
  const jobs = {};
  const overTime = [];
  let cp = 0;
  let ticks = 0;
  let last = 0;
  let sum = { promised: 0, actual: 0 };
  for (const w of windows) {
    const span = w.tick - last;
    const closed = Math.floor(w.tick / step) > Math.floor(last / step);
    last = w.tick;
    ticks += span;
    sum.actual += w.cp - cp;
    cp = w.cp;
    for (const op of Object.values(w.ops)) {
      sum.actual -= (op.by && op.by.build) || 0;
      if (!op.kind) continue;
      for (const line of [op, ...(op.also || [])]) {
        const job = (jobs[`${op.kind} ${line.good}`] ??= { promised: 0, actual: 0, had: 0, wanted: 0, lost: 0 });
        job.promised += line.planned * span;
        job.actual += line.actual * span;
        if (line.good === "control" || line.good === "progress") sum.promised += line.planned * span;
      }
      const job = jobs[`${op.kind} ${op.good}`];
      job.had += op.bodies * span;
      job.wanted += op.wantedBodies * span;
      job.lost += (op.idlePct / 100) * op.bodies * span;
    }
    if (closed || w === windows[windows.length - 1]) {
      overTime.push({ tick: closed ? Math.floor(w.tick / step) * step : w.tick, promised: sum.promised / ticks, actual: sum.actual / ticks });
      sum = { promised: 0, actual: 0 };
      ticks = 0;
    }
  }
  return {
    overTime,
    jobs: Object.keys(jobs)
      .sort()
      .map(name => {
        const j = jobs[name];
        return {
          job: name,
          promised: j.promised / last,
          actual: j.actual / last,
          had: j.had / last,
          wanted: j.wanted / last,
          lost: j.had > 0 ? (100 * j.lost) / j.had : 0
        };
      })
  };
}

/** The variance as markdown tables. */
function varianceTables(rows) {
  const { overTime, jobs } = variance(rows);
  const share = r => (r.promised > 0 ? `${((100 * r.actual) / r.promised).toFixed(0)}%` : "-");
  return [
    "## Promised against actual",
    "",
    "| Tick | CP + B promised/tick | actual/tick | actual of promised |",
    "|---|---|---|---|",
    ...overTime.map(r => `| ${r.tick} | ${r.promised.toFixed(1)} | ${r.actual.toFixed(1)} | ${share(r)} |`),
    "",
    "| Job and good (whole run, per tick) | Promised | Actual | Of promised | Creeps had / wanted | Time lost |",
    "|---|---|---|---|---|---|",
    ...jobs.map(
      j =>
        `| ${j.job} | ${j.promised.toFixed(2)} | ${j.actual.toFixed(2)} | ${share(j)} | ` +
        (j.wanted > 0 ? `${j.had.toFixed(1)} / ${j.wanted.toFixed(1)} | ${j.lost.toFixed(0)}% |` : "- | - |")
    ),
    ""
  ];
}

module.exports = { openRunLog, variance, varianceTables };
