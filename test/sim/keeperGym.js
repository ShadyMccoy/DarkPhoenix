/**
 * The keeper gym: one grown home beside one source keeper room, run alone in its own world.
 *
 * A case asks what the bot earns from the keeper room. The answer is the home's net value per
 * tick, priced by profit.js as audit:v2 prices it, less that of the same home with no neighbour.
 */
"use strict";

const { readFileSync } = require("fs");
const path = require("path");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { BORDERED_TERRAIN, body, extensions } = require("./gymStrip");
const { bankEnergyOf, bankCredit, nonEnergyStockOf, resourceCredit, netValuePerTick } = require("./profit");

const HOME = "W7S25";
const KEEPER_ROOM = "W6S25";
/** Behind the keeper room: three rich sources and no keepers. */
const CENTRE_ROOM = "W5S25";
const KEEPER = "3";
const PLAYER = "bot";
/** Small on purpose: a big bank is spent at a moment that varies by run, which swamped the gain. */
const STOCK = 20000;
const HOME_MINERAL = "H";
const KEEPER_MINERAL = "X";

const SPAWN = { x: 25, y: 25 };
const SPAWNS = [SPAWN, { x: 22, y: 22 }, { x: 28, y: 22 }];
const BANK = { x: 25, y: 23 };
const EXTENSIONS = { 6: 40, 7: 50, 8: 60 };

/** A lair due on the first tick, so that the world opens with its keeper out. */
const lair = (x, y) => ({ type: "keeperLair", x, y, nextSpawnTime: 1 });
const keeperSource = (x, y) => ({
  type: "source",
  x,
  y,
  energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
  energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
});
/** The extractor of a keeper room comes with the map and belongs to nobody. */
const keeperMineral = (x, y) => [
  { type: "mineral", x, y, mineralType: KEEPER_MINERAL },
  { type: "extractor", x, y }
];
const guarded = ([x, y, lairX, lairY]) => [keeperSource(x, y), lair(lairX, lairY)];

/** Open ground with a gate in the west wall. */
const OPEN = BORDERED_TERRAIN.map((row, y) => (y >= 14 && y <= 28 ? "." : "#") + row.slice(1));

const NEAR_SOURCES = [
  [10, 9, 13, 6],
  [9, 25, 12, 28],
  [12, 41, 15, 44]
].flatMap(guarded);
const NEAR_MINERAL = [...keeperMineral(20, 17), lair(23, 14)];

/** A captured keeper room, with the full mineral of the gym in place of its own. */
function live(room) {
  const file = path.resolve(__dirname, "../fixtures/real-rooms", `shard0-${room}.json`);
  const { terrain, objects } = JSON.parse(readFileSync(file, "utf8"));
  const make = { source: keeperSource, keeperLair: lair, mineral: keeperMineral };
  return { terrain, objects: objects.flatMap(o => make[o.type](o.x, o.y)) };
}

const LAYOUTS = {
  near: () => ({ terrain: OPEN, objects: [...NEAR_SOURCES, ...NEAR_MINERAL] }),
  far: () => ({
    terrain: OPEN,
    objects: [
      ...[
        [39, 9, 36, 6],
        [40, 25, 37, 28],
        [37, 41, 34, 44]
      ].flatMap(guarded),
      ...keeperMineral(30, 17),
      lair(27, 14)
    ]
  }),
  "near, energy only": () => ({ terrain: OPEN, objects: NEAR_SOURCES }),
  "near, mineral only": () => ({ terrain: OPEN, objects: NEAR_MINERAL }),
  "live W6S25": () => live("W6S25"),
  "live W6S26": () => live("W6S26")
};

const CASES = [
  { rcl: 6, layout: "near" },
  { rcl: 7, layout: "near" },
  { rcl: 8, layout: "near" },
  { rcl: 7, layout: "far" },
  { rcl: 7, layout: "near, energy only" },
  { rcl: 7, layout: "near, mineral only" },
  { rcl: 7, layout: "live W6S25" },
  { rcl: 7, layout: "live W6S26" },
  { rcl: 7, layout: "live W6S25", centre: true },
  { rcl: 8, layout: "live W6S26" }
];

/** The same home and nothing next door. */
const controlOf = ({ rcl }) => ({ rcl, layout: null });
const labelOf = ({ rcl, layout, centre }) => `RCL${rcl} ${layout || "no keeper room"}${centre ? " and centre" : ""}`;
const neighbourOf = ({ layout }) => (layout ? LAYOUTS[layout]() : null);

/** Open ground whose east wall opens where the neighbour's west wall does. */
function homeTerrain(neighbour) {
  return BORDERED_TERRAIN.map((row, y) => row.slice(0, 49) + (neighbour && neighbour.terrain[y][0] !== "#" ? "." : "#"));
}

/** A finished estate: linked source and controller, a source with a container, a mineral ready to dig. */
function home(rcl) {
  return [
    { _id: "ctrl", type: "controller", x: 25, y: 10, owned: true, level: rcl, progress: 0 },
    { _id: "s0", type: "source", x: 25, y: 41 },
    { _id: "s1", type: "source", x: 6, y: 20 },
    { type: "mineral", x: 7, y: 8, mineralType: HOME_MINERAL },
    { type: "extractor", x: 7, y: 8, user: PLAYER },
    ...SPAWNS.slice(0, C.CONTROLLER_STRUCTURES.spawn[rcl]).map((at, i) => ({ type: "spawn", name: `Spawn${i + 1}`, ...at })),
    { type: "storage", ...BANK, energy: STOCK },
    { type: "terminal", x: 27, y: 23 },
    ...extensions(EXTENSIONS[rcl], rcl),
    { type: "link", x: 27, y: 25 },
    { type: "link", x: 25, y: 12 },
    { type: "link", x: 23, y: 39 },
    { type: "container", x: 7, y: 20 },
    { type: "creep", name: "m0", body: body(5, 1, 1), x: 24, y: 40 },
    { type: "creep", name: "m1", body: body(5, 1, 1), x: 7, y: 20 },
    { type: "creep", name: "h1", body: body(0, 8, 8), x: 12, y: 21 },
    { type: "creep", name: "f0", body: body(0, 8, 8), x: 24, y: 23 }
  ];
}

const JOBS = {
  m0: { job: "mine:src:s0", arrived: true },
  m1: { job: "mine:src:s1", arrived: true },
  h1: { job: `haul:src:s1->spawn:${HOME}`, arrived: true },
  f0: { job: `fill:${HOME}`, arrived: true }
};

/** Lairs a quarter cycle apart, so that the keepers do not all die of age together. */
function staggered(objects) {
  let due = 1 - C.ENERGY_REGEN_TIME / 4;
  return objects.map(o => (o.type === "keeperLair" ? { ...o, nextSpawnTime: (due += C.ENERGY_REGEN_TIME / 4) } : o));
}

/** The world of one case. `draw` shifts the crew's age and the spawn's energy, as audit:v2 does. */
function keeperGymWorld(bot, c, draw = 0) {
  const sim = new FastSim({ ...bot, logConsole: false, audit: true });
  const neighbour = neighbourOf(c);
  sim.addRoom(HOME, homeTerrain(neighbour), home(c.rcl));
  if (neighbour) sim.addRoom(KEEPER_ROOM, neighbour.terrain, staggered(neighbour.objects));
  if (c.centre) {
    const { terrain, objects } = live(CENTRE_ROOM);
    sim.addRoom(CENTRE_ROOM, terrain, objects);
  }
  sim.memoryData.creeps = JSON.parse(JSON.stringify(JOBS));
  for (const o of Object.values(sim.roomObjects)) {
    if (o.type === "creep") o.ageTime -= (draw * 17) % 45;
    if (o.type === "spawn") o.store.energy -= draw * 15;
  }
  return sim;
}

const rateOf = flows => flows.reduce((sum, f) => sum + f.rate, 0);

/** What the plan's ops promise to land beside the keeper room's own sources and mineral. */
function promisedAt(sim, ids) {
  const plan = (sim.memoryData.opsPlans || {})[HOME];
  const flows = (plan ? plan.ops : []).flatMap(op => op.score.gives).filter(f => f.good !== "crew");
  return rateOf(flows.filter(f => ids.some(id => String(f.at).endsWith(`:${id}`))));
}

const costOf = creep => creep.body.reduce((sum, p) => sum + C.BODYPART_COST[p.type], 0);

/** RCL6/7/8-safe 6-lab cluster next to terminal (27, 23), tender posts at (28, 24) and (29, 24). */
const BOOST_LABS = [
  { x: 28, y: 23 },
  { x: 28, y: 25 },
  { x: 27, y: 24 },
  { x: 29, y: 23 },
  { x: 29, y: 25 },
  { x: 30, y: 24 }
];
const BOOST_STOCK = { energy: 20000, KH: 10000, ZO: 10000, UO: 10000 };
const BOOST_MARKET_BIDS = { energy: 83, K: 80, H: 354, Z: 120, U: 110, O: 100 };

/** Runs one case and reports the ticks after `warm`. */
function runKeeperCase(bot, c, { warm, ticks, draw = 0, boost = false, market = false, onWorld }) {
  const sim = keeperGymWorld(bot, c, draw);
  if (boost) {
    const term = Object.values(sim.roomObjects).find(o => o && o.room === HOME && o.type === "terminal");
    if (term && term.store) Object.assign(term.store, BOOST_STOCK);
    sim.addRoomObjects(HOME, BOOST_LABS.map(p => ({ type: "lab", ...p })));
  }
  if (market) {
    sim.setHistory("energy", Array(14).fill(148));
    sim.setHistory("X", Array(14).fill(898));
    for (const [resourceType, price] of Object.entries(BOOST_MARKET_BIDS)) {
      sim.addOrder({ type: "buy", resourceType, price, amount: 1000000, roomName: HOME });
    }
  }
  if (onWorld) onWorld(sim);
  for (let t = 0; t < warm; t++) sim.tick();

  const all = () => Object.values(sim.roomObjects).filter(Boolean);
  const next = all().filter(o => o.room === KEEPER_ROOM);
  const sources = next.filter(o => o.type === "source").map(o => o._id);
  const minerals = next.filter(o => o.type === "mineral").map(o => o._id);
  const lairs = next.filter(o => o.type === "keeperLair").length;
  const inGround = () => minerals.reduce((sum, id) => sum + sim.roomObjects[id].mineralAmount, 0);

  sim.resetAudit();
  const start = {
    bank: bankEnergyOf(sim.roomObjects, HOME),
    stock: nonEnergyStockOf(sim.roomObjects, HOME),
    intents: sim.intentCpuTotal,
    ground: inGround()
  };
  const seen = { kills: 0, keepers: 0, lost: 0, busy: 0, spawns: 0, promisedEnergy: 0, promisedMineral: 0, burned: 0, built: 0 };
  const seenBoostCreep = new Set();
  const boostedParts = {};
  // Counted from the creeps: at RCL8 the controller itself stops counting.
  sim.onCreepAction = (_creep, action, delta) => {
    if (action === "upgradeController") seen.burned -= delta;
    if (action === "build") seen.built -= delta;
  };
  const inKeeperRoom = () => all().filter(o => o.type === "creep" && !o.spawning && o.room === KEEPER_ROOM);

  let before = inKeeperRoom();
  for (let t = 0; t < ticks; t++) {
    sim.tick();
    for (const creep of before) {
      const life = creep.ageTime - sim.gameTime;
      if (sim.roomObjects[creep._id] || life <= 0) continue;
      if (creep.user === KEEPER) seen.kills++;
      else seen.lost += (costOf(creep) * life) / C.CREEP_LIFE_TIME;
    }
    before = inKeeperRoom();
    seen.keepers += before.filter(o => o.user === KEEPER).length;
    for (const o of all()) {
      if (o.type === "spawn") {
        seen.spawns++;
        if (o.spawning) seen.busy++;
      } else if (boost && o.type === "creep" && o.user === PLAYER && Array.isArray(o.body) && !seenBoostCreep.has(o._id)) {
        let any = false;
        for (const p of o.body) {
          if (p.boost) {
            boostedParts[p.boost] = (boostedParts[p.boost] || 0) + 1;
            any = true;
          }
        }
        if (any) seenBoostCreep.add(o._id);
      }
    }
    seen.promisedEnergy += promisedAt(sim, sources);
    seen.promisedMineral += promisedAt(sim, minerals);
  }

  const audits = Object.keys(sim.rooms).map(r => sim.getEnergyAudit(r));
  const next0 = sim.getEnergyAudit(KEEPER_ROOM);
  const stock = nonEnergyStockOf(sim.roomObjects, HOME);
  const banked = bankCredit(start.bank, bankEnergyOf(sim.roomObjects, HOME), c.rcl);
  const cpSust = (seen.burned + seen.built + banked) / ticks;
  const mineralCreditPerTick = resourceCredit(start.stock, stock) / ticks;
  const intentCpuPerTick = (sim.intentCpuTotal - start.intents) / ticks;
  return {
    ...c,
    label: labelOf(c),
    draw,
    net: netValuePerTick({ cpSust, mineralCreditPerTick, intentCpuPerTick }),
    cpSust,
    mineralCreditPerTick,
    intentCpuPerTick,
    energyPossible: (sources.length * C.SOURCE_ENERGY_KEEPER_CAPACITY) / C.ENERGY_REGEN_TIME,
    energyPromised: seen.promisedEnergy / ticks,
    energyMined: next0.harvested / ticks,
    mineralPromised: seen.promisedMineral / ticks,
    mineralDug: (start.ground - inGround()) / ticks,
    mineralLanded: ((stock[KEEPER_MINERAL] || 0) - (start.stock[KEEPER_MINERAL] || 0)) / ticks,
    lairs,
    keepersOut: seen.keepers / ticks,
    kills: seen.kills,
    lostEt: seen.lost / ticks,
    spawnBusy: seen.busy / seen.spawns,
    rot: audits.reduce((sum, a) => sum + a.pileDecay, 0) / ticks,
    boostedParts,
    bodies: bodiesIn(sim),
    ...failuresOf(sim)
  };
}

/** The bot catches its own crash and logs it: every such tick is a tick it did nothing. */
function failuresOf(sim) {
  const failures = [...sim.errors, ...sim.consoleLines.filter(line => line.includes("LOOP ERROR"))];
  return { errorCount: failures.length, firstError: failures.length ? failures[0].split("\n")[0] : null };
}

/** The crew alive at the end, by op kind and body. */
function bodiesIn(sim) {
  const count = {};
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || o.type !== "creep" || o.user !== PLAYER) continue;
    const job = ((sim.memoryData.creeps || {})[o.name] || {}).job || "idle";
    const parts = o.body.reduce((n, p) => ({ ...n, [p.type]: (n[p.type] || 0) + 1 }), {});
    const key = `${job.split(":")[0]} ${Object.entries(parts).map(([type, n]) => `${n}${type}`).join("+")}`;
    count[key] = (count[key] || 0) + 1;
  }
  return count;
}

module.exports = {
  HOME,
  KEEPER_ROOM,
  CENTRE_ROOM,
  KEEPER_MINERAL,
  SPAWN,
  BANK,
  CASES,
  BOOST_LABS,
  BOOST_STOCK,
  BOOST_MARKET_BIDS,
  lair,
  keeperSource,
  controlOf,
  labelOf,
  keeperGymWorld,
  runKeeperCase
};
