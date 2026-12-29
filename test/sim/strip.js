/**
 * The 1x10 strips: ten walled-off owned rooms in a row, each a handcrafted
 * situation with energy already banked, run together under one bot. A room asks
 * one question: how fast does the stock become control or construction points?
 */
"use strict";

const { BORDERED_TERRAIN, roomName, body, extensions, towers, runGymStrip } = require("./gymStrip");

const LIFE = 1500;
const SPAWN = { x: 25, y: 25 };
const POST = { x: 26, y: 24 };
const BANK = { x: 25, y: 23 };
const CORE_LINK = { x: 27, y: 25 };
const SOURCE = { x: 25, y: 40 };

/**
 * One room of the strip.
 *   rcl, exts, stock   level, extensions standing, energy in the storage
 *   ctrl               tiles from spawn to controller (default 15)
 *   pile               the stock lies on the ground beside the spawn, there is no storage
 *   links              core and controller links stand, so a teller can feed the wire
 *   site, at           a construction site of this kind stands `at` tiles west of the spawn
 */
const UPGRADE_ROOMS = [
  { name: "empty bank", rcl: 4, exts: 20, stock: 0 },
  { name: "20k", rcl: 4, exts: 20, stock: 20000 },
  { name: "100k", rcl: 4, exts: 20, stock: 100000 },
  { name: "300k", rcl: 4, exts: 20, stock: 300000 },
  { name: "20k on the ground", rcl: 3, exts: 10, stock: 20000, pile: true },
  { name: "100k, controller beside", rcl: 4, exts: 20, stock: 100000, ctrl: 6 },
  { name: "100k, hauled", rcl: 5, exts: 30, stock: 100000 },
  { name: "100k, linked", rcl: 5, exts: 30, stock: 100000, links: true },
  { name: "100k, linked", rcl: 7, exts: 50, stock: 100000, links: true },
  { name: "100k, linked, capped at 15", rcl: 8, exts: 60, stock: 100000, links: true }
];

const BUILD_ROOMS = [
  { name: "extension, empty bank", rcl: 4, exts: 19, stock: 0, site: "extension", at: 6 },
  { name: "extension, 20k", rcl: 4, exts: 19, stock: 20000, site: "extension", at: 6 },
  { name: "extension, 100k", rcl: 4, exts: 19, stock: 100000, site: "extension", at: 6 },
  { name: "extension far, 100k", rcl: 4, exts: 19, stock: 100000, site: "extension", at: 20 },
  { name: "tower, 100k", rcl: 4, exts: 20, stock: 100000, site: "tower", at: 6 },
  { name: "tower, 100k, 5 extensions", rcl: 4, exts: 5, stock: 100000, site: "tower", at: 6 },
  { name: "tower far, 100k", rcl: 4, exts: 20, stock: 100000, site: "tower", at: 20 },
  { name: "terminal, 20k", rcl: 6, exts: 40, stock: 20000, site: "terminal", at: 6 },
  { name: "terminal, 100k", rcl: 6, exts: 40, stock: 100000, site: "terminal", at: 6 },
  { name: "terminal, 300k", rcl: 6, exts: 40, stock: 300000, site: "terminal", at: 6 }
];

/**
 * A finished estate, so the plan has little of its own to build. In the upgrade
 * strip what the bot still builds (the RCL5 hauled room's controller wire) stands
 * and is paid from the bank; the build strip keeps only its given site.
 */
function roomObjects(c, i) {
  const ctrl = { x: SPAWN.x, y: SPAWN.y - (c.ctrl || 15) };
  const wiredSource = c.links && c.rcl >= 6;
  const minerAt = wiredSource ? { x: SOURCE.x - 1, y: SOURCE.y - 1 } : { x: SOURCE.x, y: SOURCE.y - 1 };
  const taken = new Set([BANK, minerAt].map(p => `${p.x},${p.y}`));
  const lane = [];
  for (let y = ctrl.y + 3; y < SOURCE.y; y++) {
    if (y !== SPAWN.y && !taken.has(`${SPAWN.x},${y}`)) lane.push({ type: "road", x: SPAWN.x, y });
  }
  const bank = c.pile
    ? [{ type: "container", ...BANK, energy: 2000, freezeDecay: true }, { type: "energy", ...BANK, energy: c.stock - 2000 }]
    : [{ type: "storage", ...BANK, energy: c.stock }];
  return [
    { _id: `c${i}`, type: "controller", ...ctrl, owned: true, level: c.rcl, progress: c.progress || 0 },
    { _id: `s${i}`, type: "source", ...SOURCE },
    { type: "spawn", name: `Spawn${i}`, ...SPAWN, energy: 300 },
    ...bank,
    ...extensions(c.exts, c.rcl),
    ...(c.site === "tower" ? [] : towers(c.rcl)),
    ...lane,
    ...(wiredSource
      ? [{ type: "link", x: SOURCE.x - 2, y: SOURCE.y - 2 }]
      : [{ type: "container", ...minerAt, energy: 500, freezeDecay: true }]),
    ...(c.links
      ? [{ type: "link", ...CORE_LINK }, { type: "link", x: ctrl.x, y: ctrl.y + 2 }]
      : [{ type: "container", x: ctrl.x, y: ctrl.y + 2, energy: 0, freezeDecay: true }]),
    ...(c.site ? [{ _id: `site${i}`, type: "constructionSite", structureType: c.site, x: SPAWN.x - c.at, y: SPAWN.y }] : []),
    { type: "creep", name: `m${i}`, body: body(5, 1, 1), ...minerAt },
    { type: "creep", name: `h${i}`, body: body(0, 8, 8), x: SPAWN.x + 1, y: SPAWN.y + 3 },
    { type: "creep", name: `f${i}`, body: body(0, 8, 8), x: BANK.x - 1, y: BANK.y }
  ];
}

const jobsOf = i => ({
  [`m${i}`]: { job: `mine:src:s${i}`, arrived: true },
  [`h${i}`]: { job: `haul:src:s${i}->spawn:${roomName(i)}`, arrived: true },
  [`f${i}`]: { job: `fill:${roomName(i)}`, arrived: true }
});

/** Run every room of a strip for `ticks` and report what each did with its stock. */
function runStrip(botFile, cases, ticks, watch) {
  const given = new Set(cases.map((_, i) => `site${i}`));
  return runGymStrip({
    botFile,
    cases,
    ticks,
    terrain: BORDERED_TERRAIN,
    buildRoom: roomObjects,
    initMemory: (_, i) => ({ creeps: jobsOf(i) }),
    keepSites: cases.some(c => c.site) ? given : undefined,
    onTick: (sim, t, state, indexOf) => {
      for (const o of Object.values(sim.roomObjects)) {
        if (!o || o.type !== "creep" || o.spawning) continue;
        const job = (sim.memoryData.creeps[o.name] || {}).job || "";
        if (!job.startsWith("upgrade:")) continue;
        const extra = state[indexOf(o)].extra;
        extra.work = (extra.work || 0) + o.body.filter(b => b.type === "work").length;
        if (extra.first === undefined) extra.first = t;
      }
      cases.forEach((c, i) => {
        const extra = state[i].extra;
        if (c.site && extra.doneAt === undefined && !sim.roomObjects[`site${i}`]) extra.doneAt = t;
      });
      if (watch) watch(sim, t);
    },
    summarize: (c, i, _base, roomState, sim) => {
      const left = Object.values(sim.roomObjects)
        .filter(o => o && o.room === roomName(i) && o.x === BANK.x && o.y === BANK.y && o.type !== "creep")
        .reduce((sum, o) => sum + (o.type === "energy" ? o.energy : (o.store || {}).energy || 0), 0);
      return {
        stockLeft: left,
        drawn: c.stock ? 1 - left / c.stock : 0,
        meanWork: (roomState.extra.work || 0) / ticks,
        firstUpgrader: roomState.extra.first === undefined ? null : roomState.extra.first,
        siteDoneAt: roomState.extra.doneAt === undefined ? null : roomState.extra.doneAt
      };
    }
  });
}

module.exports = { runStrip, roomObjects, jobsOf, UPGRADE_ROOMS, BUILD_ROOMS, LIFE, roomName, POST };
