/**
 * Skip the stretches of a run in which nothing changes but the counters.
 *
 * Between two events a room gains control points and fills or drains its bank at a steady rate, so
 * the wait is arithmetic: points += rate * ticks. That holds until some room levels up or its bank
 * runs dry or full, so a skip always ends just before the first of those. A bank that is as good as
 * dry or full already is no event: that room goes on at what it earns.
 */
"use strict";

const C = require("@screeps/common/lib/constants");

const TOP = 8;

/** Control points a room has taken since level 1. */
function totalCp(level, progress) {
  let sum = level < TOP ? progress : 0;
  for (let l = 1; l < level; l++) sum += C.CONTROLLER_LEVELS[l] || 0;
  return sum;
}

/** Control points that take one room from level 1 to level 8. */
const ROOM_CP = totalCp(TOP, 0);

function readRooms(sim, userId = "bot") {
  const rooms = new Map();
  const objects = Object.values(sim.roomObjects).filter(Boolean);
  for (const o of objects) {
    if (o.type !== "controller") continue;
    const owned = o.user === userId;
    rooms.set(o.room, {
      room: o.room,
      level: owned ? o.level || 0 : 0,
      progress: owned ? o.progress || 0 : 0,
      spawns: 0,
      bank: 0,
      bankFree: 0,
      buildRem: 0
    });
  }
  for (const o of objects) {
    const r = rooms.get(o.room);
    if (!r || o.user !== userId) continue;
    if (o.type === "spawn") r.spawns += 1;
    if (o.type === "constructionSite") {
      r.buildRem += Math.max(0, (o.progressTotal || 0) - (o.progress || 0));
    }
    if (o.type === "storage" || o.type === "terminal") {
      const cap = o.type === "storage" ? C.STORAGE_CAPACITY : C.TERMINAL_CAPACITY;
      const held = Object.values(o.store || {}).reduce((n, v) => n + (v || 0), 0);
      r.bank += (o.store && o.store.energy) || 0;
      r.bankFree += Math.max(0, cap - held);
    }
  }
  return [...rooms.values()].sort((a, b) => a.room.localeCompare(b.room));
}

/**
 * The rates that hold once banks within `soon` ticks of their end have reached it. A room whose bank
 * falls by d a tick spends d more than it earns, so on an empty bank it makes d fewer points.
 */
function lastingRates(rooms, rates, soon) {
  const lasting = {};
  for (const r of rooms) {
    const { cp, bank, build = 0 } = rates[r.room] || { cp: 0, bank: 0, build: 0 };
    const extra = build > 0 ? { build } : {};
    if (bank < 0 && r.bank < -bank * soon) lasting[r.room] = { cp: Math.max(0, cp + bank), bank: 0, ...extra };
    else if (bank > 0 && r.bankFree < bank * soon) lasting[r.room] = { cp, bank: 0, ...extra };
    else lasting[r.room] = { cp, bank, ...extra };
  }
  return lasting;
}

/** The longest skip the rates allow, or null when no room is on its way to an event. */
function planSkip(rooms, rates, margin) {
  let best = null;
  const offer = (ticks, room, why) => {
    const whole = Math.max(0, Math.floor(ticks));
    if (!best || whole < best.ticks) best = { ticks: whole, room, why };
  };
  let moving = false;
  for (const r of rooms) {
    const rate = rates[r.room] || { cp: 0, bank: 0, build: 0 };
    if (r.level >= 1 && r.level < TOP && rate.cp > 0) {
      moving = true;
      offer((C.CONTROLLER_LEVELS[r.level] - r.progress - margin) / rate.cp, r.room, "level");
    }
    if (r.buildRem > 0 && rate.build > 0) {
      moving = true;
      offer(Math.max(0, r.buildRem - margin) / rate.build, r.room, "build");
    }
    if (rate.bank < 0) offer(r.bank / -rate.bank, r.room, "bank empty");
    if (rate.bank > 0) offer(r.bankFree / rate.bank, r.room, "bank full");
  }
  return moving ? best : null;
}

/** Add `ticks` worth of the measured rates to the world. Nothing else in it moves. */
function applySkip(sim, rates, gclRate, ticks) {
  const byRoom = new Map();
  const sitesByRoom = new Map();
  for (const o of Object.values(sim.roomObjects)) {
    const rate = o && rates[o.room];
    if (!rate) continue;
    if (o.type === "controller" && o.level >= 1 && o.level < TOP) {
      o.progress = Math.round((o.progress || 0) + rate.cp * ticks);
    } else if (o.type === "constructionSite" && rate.build > 0) {
      const list = sitesByRoom.get(o.room) || [];
      list.push(o);
      sitesByRoom.set(o.room, list);
    } else if ((o.type === "storage" || o.type === "terminal") && o.store) {
      const list = byRoom.get(o.room) || [];
      list.push(o);
      byRoom.set(o.room, list);
    }
  }
  for (const [room, sites] of sitesByRoom) {
    let rem = Math.round((rates[room].build || 0) * ticks);
    sites.sort((a, b) => (b.progress || 0) - (a.progress || 0) || String(a._id || "").localeCompare(String(b._id || "")));
    for (const s of sites) {
      if (rem <= 0) break;
      const cur = s.progress || 0;
      const cap = Math.max(cur, (s.progressTotal || 0) - 1);
      const roomLeft = cap - cur;
      if (roomLeft <= 0) continue;
      const add = Math.min(rem, roomLeft);
      s.progress = cur + add;
      rem -= add;
    }
  }
  for (const [room, stores] of byRoom) {
    let rem = Math.round(rates[room].bank * ticks);
    stores.sort((a, b) => (a.type === "storage" ? -1 : b.type === "storage" ? 1 : 0));
    for (const o of stores) {
      if (rem === 0) break;
      const cur = o.store.energy || 0;
      const cap = o.type === "storage" ? C.STORAGE_CAPACITY : C.TERMINAL_CAPACITY;
      const other = Object.entries(o.store).reduce((n, [k, v]) => (k === "energy" ? n : n + (v || 0)), 0);
      const maxE = Math.max(0, cap - other);
      const next = Math.max(0, Math.min(maxE, cur + rem));
      rem -= next - cur;
      o.store.energy = next;
    }
  }
  sim.user.gcl += Math.round(gclRate * ticks);
}

module.exports = { TOP, ROOM_CP, totalCp, readRooms, lastingRates, planSkip, applySkip };
