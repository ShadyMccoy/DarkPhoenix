/**
 * test/sim/haulAudit.js — measure what the hauler plan assumes, per source route:
 * round trip = 2 x (d + 1), every trip leaves full, the crew is always complete.
 */
"use strict";

const { runPileAudit } = require("./pileAudit");

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

const nearSink = (c, objs) =>
  objs.some(o => (o.type === "spawn" || o.type === "extension" || o.type === "controller") && range(o, c) <= 3);

function currentPlan(sim) {
  for (const v of Object.values(sim.memoryData)) {
    if (!v || typeof v !== "object") continue;
    for (const p of Object.values(v)) if (p && Array.isArray(p.ops)) return p;
  }
  return null;
}

/**
 * Run `ticks` and return one row per source-fed haul route:
 * { route, plan, got, trips, trip, load, atSource, out, back, atSink, crew, short, full }.
 */
function runHaulAudit(sim, room, ticks) {
  const routes = {};
  const track = {};
  const route = id =>
    routes[id] ||
    (routes[id] = {
      trips: 0, tripTicks: 0, loaded: 0, capacity: 0, delivered: 0,
      atSource: 0, out: 0, back: 0, atSink: 0, moved: 0, tired: 0, blocked: 0, live: 0, target: 0, short: 0, samples: 0, full: 0
    });
  const sample = () => {
    const objs = Object.values(sim.roomObjects).filter(o => o && o.room === room);
    const plan = currentPlan(sim);
    const sources = objs.filter(o => o.type === "source");
    const boxes = objs.filter(o => o.type === "container");
    const liveBy = {};
    for (const c of objs) {
      if (c.type !== "creep") continue;
      const job = (sim.memoryData.creeps[c.name] || {}).job || "";
      if (!/^(haul|roadHaul):src:/.test(job)) continue;
      const [from] = job.slice(job.indexOf(":src:") + 5).split("->");
      const src = sources.find(s => s._id === from);
      if (!src) continue;
      const r = route(job);
      if (!c.spawning) liveBy[job] = (liveBy[job] || 0) + 1;
      const d = Boolean(sim.memoryData.creeps[c.name].d);
      const e = c.store.energy || 0;
      const t = track[c.name] || (track[c.name] = { d, e, x: c.x, y: c.y, since: null });
      if (d && !t.d) {
        r.loaded += e;
        r.capacity += c.body.filter(p => p.type === "carry").length * 50;
        if (t.since !== null) {
          r.trips++;
          r.tripTicks += i - t.since;
        }
        t.since = i;
      }
      if (e < t.e && d) r.delivered += t.e - e;
      const moved = c.x !== t.x || c.y !== t.y;
      if (!d) r[!moved && range(c, src) <= 3 ? "atSource" : "out"]++;
      else r[moved ? "back" : "atSink"]++;
      if (moved) r.moved++;
      else if (c.fatigue > 0) r.tired++;
      else if (!d ? range(c, src) > 3 : !nearSink(c, objs)) r.blocked++;
      t.d = d;
      t.e = e;
      t.x = c.x;
      t.y = c.y;
    }
    for (const op of (plan && plan.ops) || []) {
      if (!routes[op.id]) continue;
      const r = routes[op.id];
      const have = liveBy[op.id] || 0;
      r.samples++;
      r.live += have;
      r.target += op.target;
      if (have < op.target) r.short++;
      const src = sources.find(s => op.inputs.supply?.at === `src:${s._id}`);
      if (src && boxes.some(b => range(b, src) <= 1 && b.store.energy >= 2000)) r.full++;
    }
  };
  let i = 0;
  const tick = sim.tick.bind(sim);
  sim.tick = () => {
    tick();
    sample();
    i++;
  };
  const piles = runPileAudit(sim, room, ticks);
  sim.tick = tick;
  const planLine = sim.consoleLines.filter(l => l.startsWith("[ops]")).pop() || "";
  const planned = [...planLine.matchAll(/src\d+: \S+ -> (\d+)x(?:H|RH)\((\d+)C[^@]*@ d=(\d+)\)->(\w+)/g)].map(m => ({
    count: +m[1], carry: +m[2], d: +m[3], sink: m[4]
  }));
  const pct = (a, b) => (b ? (100 * a) / b : 0);
  const rows = Object.entries(routes).map(([id, r]) => {
    const ticksSeen = r.atSource + r.out + r.back + r.atSink || 1;
    return {
      route: id.replace(/0{8,}/g, ""),
      got: r.delivered / ticks,
      trip: r.trips ? r.tripTicks / r.trips : 0,
      tiles: r.trips ? r.moved / r.trips : 0,
      tired: r.trips ? r.tired / r.trips : 0,
      blocked: r.trips ? r.blocked / r.trips : 0,
      load: pct(r.loaded, r.capacity),
      atSource: pct(r.atSource, ticksSeen),
      out: pct(r.out, ticksSeen),
      back: pct(r.back, ticksSeen),
      atSink: pct(r.atSink, ticksSeen),
      crew: r.samples ? r.live / r.samples : 0,
      target: r.samples ? r.target / r.samples : 0,
      short: pct(r.short, r.samples),
      full: pct(r.full, r.samples)
    };
  });
  return { rows, planned, piles };
}

module.exports = { runHaulAudit };
