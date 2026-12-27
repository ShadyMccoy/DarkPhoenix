/**
 * The server's raid rules, seeded: when NPC invaders come, how many, and with what bodies.
 *
 * On a server these live in a wall-clock job outside the engine (genInvaders in
 * @screeps/backend/lib/cronjobs.js), so no simulator of the engine alone ever raids anybody.
 * The bodies, the odds and the gates below are copied from that job. FastSim runs the raiders
 * themselves with the engine's own invader AI.
 */
"use strict";

const C = require("@screeps/common/lib/constants");

const INVADER = "2";
const many = (n, part) => Array(n).fill(part);

/** The last MOVE dies last, so a raider limps until the end. */
const BODIES = {
  smallMelee: [...many(2, "tough"), ...many(4, "move"), "ranged_attack", "work", "attack", "move"],
  smallRanged: [...many(2, "tough"), ...many(4, "move"), ...many(3, "ranged_attack"), "move"],
  smallHealer: [...many(4, "move"), ...many(5, "heal"), "move"],
  bigMelee: [...many(16, "tough"), ...many(24, "move"), ...many(3, "ranged_attack"), ...many(4, "work"), ...many(2, "attack"), "move"],
  bigRanged: [...many(6, "tough"), ...many(24, "move"), ...many(18, "ranged_attack"), "work", "move"],
  bigHealer: [...many(24, "move"), ...many(25, "heal"), "move"]
};
const BOOSTS = { heal: "LO", ranged_attack: "KO", work: "ZH", attack: "UH", tough: "GO" };
const CENTER_BOOSTS = { heal: "XLHO2", ranged_attack: "XKHO2", work: "XZH2O", attack: "XUH2O", tough: "XGHO2" };

/** Small raiders for remotes and rooms below level 4, big ones from level 4. */
const sizeFor = level => (level >= 4 ? "big" : "small");

/** The nine rooms in the middle of a sector: always a group, always the strongest boosts. */
function isCenter(room) {
  const [, , x, , y] = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  return [x, y].every(n => n % 10 >= 4 && n % 10 <= 6);
}

/** mulberry32: the same seed gives the same raids. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Who comes to `room`: [{ kind: "smallMelee", boosted }]. `level` is 0 unless a player owns the room. */
function drawParty(level, room, random) {
  const size = sizeFor(level);
  const center = isCenter(room);
  let count = 1;
  let boostChance = 0.5;
  if (random() > 0.9 || center) {
    let max = 2;
    boostChance = size === "big" ? 0 : 0.5;
    if (random() > 0.8 || center) {
      max = size === "small" ? 5 : level < 6 ? 2 : level < 8 ? 3 : 5;
      if (size === "big" && level >= 7) boostChance = 0.4;
    }
    count = Math.floor(random() * (max - 1)) + 2;
  }
  return Array.from({ length: count }, (_, i) => {
    const shooter = i === 0 || ((i === 1 || (i === 2 && count === 5)) && random() > 0.5);
    const role = i === 0 && !center ? "Melee" : shooter ? "Ranged" : "Healer";
    return { kind: size + role, boosted: random() < boostChance };
  });
}

/** The energy mined in a room before its next raid. */
function drawGoal(random) {
  let goal = Math.floor(C.INVADERS_ENERGY_GOAL * (random() * 0.6 + 0.7));
  if (random() < 0.1) goal *= Math.floor(random() > 0.5 ? 2 : 0.5);
  return goal || C.INVADERS_ENERGY_GOAL;
}

function bodyOf({ kind, boosted }, room) {
  const boosts = isCenter(room) ? CENTER_BOOSTS : BOOSTS;
  return BODIES[kind].map(type => ({ type, hits: 100, ...(boosted && boosts[type] ? { boost: boosts[type] } : {}) }));
}

/** The room's open border tiles, by side. The server never looks at the last tile of a side. */
function exitsOf(sim, room) {
  const terrain = sim.staticTerrainData[room];
  const open = ({ x, y }) => !(terrain[y * 50 + x] & C.TERRAIN_MASK_WALL);
  const side = tile => Array.from({ length: 49 }, (_, i) => tile(i)).filter(open);
  return {
    top: side(i => ({ x: i, y: 0 })),
    bottom: side(i => ({ x: i, y: 49 })),
    left: side(i => ({ x: 0, y: i })),
    right: side(i => ({ x: 49, y: i }))
  };
}

const reach = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Puts `party` on the border: the first on `at`, each next one on the free exit tile nearest the last. */
function sendRaid(sim, room, party, { at, exits } = {}) {
  const sides = exitsOf(sim, room);
  const free = exits ? [...exits] : Object.values(sides).find(tiles => tiles.length > 0) || [];
  let last = at || free[Math.floor(free.length / 2)];
  const specs = [];
  for (const raider of party.slice(0, free.length)) {
    const tile = free.reduce((best, t) => (reach(t, last) < reach(best, last) ? t : best));
    free.splice(free.indexOf(tile), 1);
    last = tile;
    const name = `invader_${room}_${sim.gameTime}_${specs.length}`;
    specs.push({ type: "creep", user: INVADER, name, body: bodyOf(raider, room), ...tile });
  }
  return sim.addRoomObjects(room, specs);
}

/** The room beyond a side. */
function beyond(room, side) {
  const [, we, wx, ns, wy] = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  let x = we === "W" ? -Number(wx) - 1 : Number(wx);
  let y = ns === "N" ? -Number(wy) - 1 : Number(wy);
  if (side === "left") x--;
  if (side === "right") x++;
  if (side === "top") y--;
  if (side === "bottom") y++;
  return `${x < 0 ? `W${-x - 1}` : `E${x}`}${y < 0 ? `N${-y - 1}` : `S${y}`}`;
}

/**
 * Raids that the bot's own mining brings on. Call `step(sim)` after every tick.
 *
 * `every` stands for the server's five minutes. A room is raided once `goal` energy was mined in it,
 * no invader is there, and one of its exits leads to a room nobody owns or has reserved. Without
 * such an exit the raid waits, and the energy stays counted. The server also wants a stronghold in
 * the sector; here there always is one. `rate` 4 brings raids after a quarter of the energy.
 */
function raidClock({ seed = 1, every = 100, rate = 1 } = {}) {
  const random = seeded(seed);
  const goals = {};
  const raids = [];
  const step = sim => {
    if (sim.gameTime % every !== 0) return;
    const byRoom = {};
    for (const o of Object.values(sim.roomObjects)) if (o) (byRoom[o.room] = byRoom[o.room] || []).push(o);
    const controllerOf = room => (byRoom[room] || []).find(o => o.type === "controller");
    for (const room of Object.keys(sim.rooms)) {
      const here = byRoom[room] || [];
      const sources = here.filter(o => o.type === "source");
      const mined = sources.reduce((sum, s) => sum + (s.invaderHarvested || 0), 0);
      if (mined * rate < (goals[room] || C.INVADERS_ENERGY_GOAL)) continue;
      if (here.some(o => o.type === "creep" && o.user === INVADER)) continue;
      const sides = Object.entries(exitsOf(sim, room)).filter(([side, tiles]) => {
        const next = controllerOf(beyond(room, side));
        return tiles.length > 0 && !(next && (next.user || next.reservation));
      });
      if (sides.length === 0) continue;
      const exits = sides[Math.floor(random() * sides.length)][1];
      const own = controllerOf(room);
      const party = drawParty(own && own.user ? own.level : 0, room, random);
      sendRaid(sim, room, party, { exits, at: exits[Math.floor(random() * exits.length)] });
      raids.push({ tick: sim.gameTime, room, mined, party });
      goals[room] = drawGoal(random);
      for (const s of sources) s.invaderHarvested = 0;
    }
  };
  return { step, raids };
}

module.exports = { INVADER, BODIES, seeded, drawParty, drawGoal, bodyOf, exitsOf, beyond, sendRaid, raidClock };
