/**
 * test/sim/pileAudit.js — attribute ground-pile loss to places and tiles.
 * A pile loses ceil(energy/1000) per tick, after pickups; loss is taken from
 * the engine's own decay step, so the places sum to the audit's pileDecay.
 */
"use strict";

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function placeOf(pile, objs) {
  const near = (type, r) => objs.some(o => o.type === type && range(o, pile) <= r);
  if (near("source", 2)) return "source";
  if (near("spawn", 2)) return "spawn";
  if (near("constructionSite", 2)) return "site";
  if (near("controller", 4)) return "ctrl";
  return "transit";
}

/** Run `ticks`, returning per-tick averages: { places, tiles } of { loss, held, piles }. */
function runPileAudit(sim, room, ticks) {
  const places = {};
  const tiles = {};
  const add = (map, key, held, lost) => {
    const e = map[key] || (map[key] = { loss: 0, held: 0, piles: 0 });
    e.loss += lost / ticks;
    e.held += held / ticks;
    e.piles += 1 / ticks;
  };
  sim.onPileDecay = (p, held, lost) => {
    if (p.room !== room) return;
    const objs = Object.values(sim.roomObjects).filter(o => o && o.room === room);
    const place = placeOf(p, objs);
    add(places, place, held, lost);
    add(tiles, `${place}@${p.x},${p.y}`, held, lost);
  };
  sim.run(ticks);
  sim.onPileDecay = null;
  return { places, tiles };
}

const byLoss = map => Object.entries(map).sort((a, b) => b[1].loss - a[1].loss);

module.exports = { runPileAudit, byLoss };
