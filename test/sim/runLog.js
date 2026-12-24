/**
 * One run, one log: everything a later question needs without running again.
 * Call observe() after every sim.tick(), then close() for the rows.
 */
"use strict";

const C = require("@screeps/common/lib/constants");

const WINDOW = 100;

function openRunLog(sim, home) {
  const rows = [];
  let moved = {};
  let rot = {};
  let busy = 0;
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

  const place = pile => {
    let best = "open";
    let reach = 4;
    for (const o of Object.values(sim.roomObjects)) {
      if (!o || o.room !== pile.room || !["source", "controller", "spawn"].includes(o.type)) continue;
      const d = Math.max(Math.abs(o.x - pile.x), Math.abs(o.y - pile.y));
      if (d < reach) {
        reach = d;
        best = o.type === "source" ? `source ${o.x},${o.y}` : o.type;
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
    ticks = 0;
  };

  return {
    observe() {
      ticks++;
      for (const o of Object.values(sim.roomObjects)) {
        if (!o) continue;
        if (o.type === "spawn" && o.room === home && o.spawning) busy++;
        if (o.type === "energy" && o.energy > 0) {
          const at = (rot[place(o)] ??= { rot: 0, size: 0 });
          at.rot += Math.ceil(o.energy / C.ENERGY_DECAY);
          at.size += o.energy;
        }
      }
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

module.exports = { openRunLog };
