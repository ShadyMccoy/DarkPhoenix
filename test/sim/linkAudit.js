/**
 * test/sim/linkAudit.js — per-link: how often it sits full, what it fires, and
 * what a full, cooled-down link is waiting on. Sim must run with audit: true.
 * Roles: src (beside a source), ctrl (near the controller), hub (beside the spawn).
 */
"use strict";

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function roleOf(link, objs) {
  if (objs.some(o => o.type === "source" && range(o, link) <= 2)) return "src";
  if (objs.some(o => o.type === "spawn" && range(o, link) <= 3)) return "hub";
  if (objs.some(o => o.type === "controller" && range(o, link) <= 4)) return "ctrl";
  return "relay";
}

function runLinkAudit(sim, room, ticks) {
  const links = {};
  const inRoom = () => Object.values(sim.roomObjects).filter(o => o && o.room === room);
  const entry = (l, objs) =>
    links[l._id] ||
    (links[l._id] = { role: roleOf(l, objs), x: l.x, y: l.y, full: 0, cooling: 0, shots: [], waitSmallRoom: 0, waitReady: 0 });
  sim.onLinkSend = (l, sent) => {
    if (l.room === room) entry(l, inRoom()).shots.push(sent);
  };
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    const objs = inRoom();
    const all = objs.filter(o => o.type === "link");
    const ctrl = all.find(l => roleOf(l, objs) === "ctrl");
    for (const l of all) {
      const e = entry(l, objs);
      const energy = l.store.energy || 0;
      const cooling = l.cooldown > 0;
      if (cooling) e.cooling++;
      if (energy < 800) continue;
      e.full++;
      if (e.role === "ctrl" || cooling || !ctrl) continue;
      if (800 - (ctrl.store.energy || 0) <= 0) e.waitSmallRoom++;
      else e.waitReady++;
    }
  }
  sim.onLinkSend = null;
  return Object.values(links).map(e => ({
    role: e.role,
    at: `${e.x},${e.y}`,
    full: (100 * e.full) / ticks,
    cooling: (100 * e.cooling) / ticks,
    fullBlocked: (100 * e.waitSmallRoom) / ticks,
    fullReady: (100 * e.waitReady) / ticks,
    shots: e.shots.length,
    perShot: e.shots.length ? e.shots.reduce((a, b) => a + b, 0) / e.shots.length : 0,
    tiny: e.shots.filter(s => s < 400).length,
    sent: e.shots.reduce((a, b) => a + b, 0) / ticks
  }));
}

module.exports = { runLinkAudit };
