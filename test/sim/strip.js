/**
 * The 1x10 strips: ten walled-off owned rooms in a row, each a handcrafted
 * situation with energy already banked, run together under one bot. A room asks
 * one question: how fast does the stock become control or construction points?
 */
"use strict";

const { FastSim } = require("./fastSim");

const LIFE = 1500;
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const SPAWN = { x: 25, y: 25 };
const POST = { x: 26, y: 24 };
const BANK = { x: 25, y: 23 };
const CORE_LINK = { x: 27, y: 25 };
const SOURCE = { x: 25, y: 40 };
const EXTENSION_SIZE = { 7: 100, 8: 200 };

const many = (n, part) => Array(n).fill(part);
const body = (work, carry, move) => [...many(work, "work"), ...many(carry, "carry"), ...many(move, "move")];

/** Rows of extensions two apart, off the lanes between source, spawn and controller. */
function extensions(count, level) {
  const size = EXTENSION_SIZE[level] || 50;
  const spots = [];
  for (let y = 29; y <= 37; y += 2) {
    for (let x = 5; x <= 21; x += 2) spots.push({ x, y });
    for (let x = 29; x <= 45; x += 2) spots.push({ x, y });
  }
  spots.sort((a, b) => Math.abs(a.x - 25) + a.y - (Math.abs(b.x - 25) + b.y));
  return spots.slice(0, count).map(s => ({ type: "extension", ...s, level, energy: size }));
}

const capacityOf = c => 300 + c.exts * (EXTENSION_SIZE[c.rcl] || 50);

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

const roomName = i => `W${i}N0`;

/** A finished estate, so the plan has nothing of its own to build. */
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
    { _id: `c${i}`, type: "controller", ...ctrl, owned: true, level: c.rcl, progress: 0 },
    { _id: `s${i}`, type: "source", ...SOURCE },
    { type: "spawn", name: `Spawn${i}`, ...SPAWN, energy: 300 },
    ...bank,
    ...extensions(c.exts, c.rcl),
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
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.memoryData.creeps = {};
  cases.forEach((c, i) => {
    sim.addRoom(roomName(i), TERRAIN, roomObjects(c, i));
    Object.assign(sim.memoryData.creeps, jobsOf(i));
  });
  const given = new Set(cases.map((_, i) => `site${i}`));
  const seen = cases.map(() => ({ busy: 0, doneAt: null, work: 0, first: null, bodies: {}, burned: 0, built: 0 }));
  const indexOf = o => Number(/^W(\d+)N0$/.exec(o.room)[1]);
  // Counted from the creeps: at RCL8 the controller itself stops counting.
  sim.onCreepAction = (creep, action, delta) => {
    if (action === "upgradeController") seen[indexOf(creep)].burned -= delta;
    if (action === "build") seen[indexOf(creep)].built -= delta;
  };

  for (let t = 1; t <= ticks; t++) {
    // The estate is finished: a site the bot adds would be a second question.
    for (const [id, o] of Object.entries(sim.roomObjects)) {
      if (o && o.type === "constructionSite" && !given.has(id)) delete sim.roomObjects[id];
    }
    sim.tick();
    const all = Object.values(sim.roomObjects).filter(Boolean);
    for (const o of all) {
      const i = indexOf(o);
      const room = seen[i];
      if (o.type === "spawn" && o.spawning) room.busy++;
      if (o.type !== "creep") continue;
      const job = (sim.memoryData.creeps[o.name] || {}).job || "";
      const parts = p => o.body.filter(b => b.type === p).length;
      if (job.startsWith("upgrade:") && !o.spawning) {
        room.work += parts("work");
        if (room.first === null) room.first = t;
      }
      if (!room.bodies[o.name]) room.bodies[o.name] = `${job.split(":")[0]} ${parts("work")}W${parts("carry")}C${parts("move")}M`;
    }
    cases.forEach((c, i) => {
      if (c.site && seen[i].doneAt === null && !sim.roomObjects[`site${i}`]) seen[i].doneAt = t;
    });
    if (watch) watch(sim, t);
  }

  const rooms = cases.map((c, i) => {
    const e = sim.getEnergyAudit(roomName(i));
    const left = Object.values(sim.roomObjects)
      .filter(o => o && o.room === roomName(i) && o.x === BANK.x && o.y === BANK.y && o.type !== "creep")
      .reduce((sum, o) => sum + (o.type === "energy" ? o.energy : (o.store || {}).energy || 0), 0);
    return {
      ...c,
      label: `RCL${c.rcl} ${c.name}`,
      capacity: capacityOf(c),
      cpEt: seen[i].burned / ticks,
      built: seen[i].built,
      stockLeft: left,
      drawn: c.stock ? 1 - left / c.stock : 0,
      meanWork: seen[i].work / ticks,
      firstUpgrader: seen[i].first,
      spawnBusy: seen[i].busy / ticks,
      rot: e.pileDecay / ticks,
      siteDoneAt: seen[i].doneAt,
      bodies: seen[i].bodies
    };
  });
  return { rooms, errors: sim.errors, sim };
}

module.exports = { runStrip, UPGRADE_ROOMS, BUILD_ROOMS, LIFE, roomName, POST };
