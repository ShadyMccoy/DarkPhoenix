/**
 * Tick-by-tick drill into one span of the 3x3 open world.
 *
 * Replays to --from once, snapshots there (reused on later runs), then runs the
 * span one tick at a time printing what each tick did: who died, who was
 * spawned by which op, and where the energy went.
 *
 *   node scripts/drill-3x3.js --from 7500 --to 11500
 *   node scripts/drill-3x3.js --from 7500 --to 11500 --fresh   (re-replay)
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const arg = (flag, dflt) => {
  const i = process.argv.indexOf(flag);
  return i === -1 ? dflt : process.argv[i + 1];
};
const FROM = Number(arg("--from", 7500));
const TO = Number(arg("--to", 11500));
const FRESH = process.argv.includes("--fresh");
const BOT = path.resolve(arg("--bot", path.resolve(__dirname, "../dist/ops-main.js")));
const DEFAULT_DIR = path.resolve(arg("--dir", path.join(os.tmpdir(), "darkphoenix-drill")));
const SNAP = path.resolve(arg("--snap", path.join(DEFAULT_DIR, `3x3-t${FROM}.json`)));
const HOME = "W1N1";

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const sources = [[10, 10], [40, 10], [10, 40], [40, 40]];
const rooms = [];
for (let rx = 0; rx < 3; rx++) for (let ry = 0; ry < 3; ry++) rooms.push(`W${rx}N${ry}`);

function buildWorld() {
  const sim = new FastSim({ botFile: BOT, logConsole: false, audit: true });
  for (const name of rooms) {
    const home = name === HOME;
    const objects = [
      { type: "controller", x: 25, y: 10, owned: home, level: home ? 1 : 0, progress: 0 },
      ...sources.map(([x, y]) => ({ type: "source", x, y }))
    ];
    if (home) objects.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
    sim.addRoom(name, terrain, objects);
  }
  return sim;
}

let sim;
if (!FRESH && fs.existsSync(SNAP)) {
  console.log(`[drill] resuming from ${path.basename(SNAP)}`);
  sim = FastSim.loadSnapshot(SNAP, { botFile: BOT, logConsole: false, audit: true });
} else {
  console.log(`[drill] replaying 0 -> ${FROM} (one time)`);
  sim = buildWorld();
  sim.run(FROM);
  fs.mkdirSync(path.dirname(SNAP), { recursive: true });
  sim.saveSnapshot(SNAP);
  console.log(`[drill] snapshot written: ${SNAP}`);
}

const creepsNow = () => {
  const out = new Map();
  for (const o of Object.values(sim.roomObjects)) {
    if (o && o.type === "creep") out.set(o.name, o);
  }
  return out;
};

const spawnEnergy = () => {
  let e = 0, cap = 0;
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || o.room !== HOME) continue;
    if (o.type === "spawn") {
      e += (o.store && o.store.energy) || o.energy || 0;
      cap += (o.storeCapacityResource && o.storeCapacityResource.energy) || 300;
    }
    if (o.type === "extension") {
      e += (o.store && o.store.energy) || o.energy || 0;
      cap += (o.storeCapacityResource && o.storeCapacityResource.energy) || o.energyCapacity || 50;
    }
  }
  return { e, cap };
};

const opOf = name => {
  const m = sim.memoryData.creeps && sim.memoryData.creeps[name];
  return (m && (m.op || m.role || m.kind)) || "?";
};

let prev = creepsNow();
let prevCp = sim.roomSummary(HOME).totalCp;
const rows = [];

for (let t = FROM; t < TO; t++) {
  sim.resetAudit();
  sim.tick();

  const now = creepsNow();
  const died = [...prev.keys()].filter(n => !now.has(n));
  const born = [...now.keys()].filter(n => !prev.has(n));

  const energy = {};
  for (const room of rooms) {
    for (const [k, v] of Object.entries(sim.getEnergyAudit(room))) {
      if (typeof v === "number") energy[k] = (energy[k] || 0) + v;
    }
  }

  const summary = sim.roomSummary(HOME);
  const store = spawnEnergy();
  const spawning = Object.values(sim.roomObjects).some(o => o && o.room === HOME && o.type === "spawn" && o.spawning);
  const row = {
    tick: t + 1,
    rcl: summary.rcl,
    cpDelta: summary.totalCp - prevCp,
    creeps: now.size,
    died: died.map(n => `${n}:${prev.get(n).ageTicks || "?"}`),
    bornOps: born.map(n => opOf(n)),
    store: `${store.e}/${store.cap}`,
    spawning,
    sites: summary.sites,
    piles: summary.pileEnergy,
    harvested: energy.harvested || 0,
    upgraded: energy.upgraded || 0,
    spawned: energy.spawnedTotal || 0,
    built: energy.built || 0,
    rot: energy.pileDecay || 0,
    deathLoss: (energy.tombstoneDecay || 0) + (energy.otherDeathLoss || 0)
  };
  rows.push(row);
  prev = now;
  prevCp = summary.totalCp;

  const notable = row.died.length || row.bornOps.length || t === FROM;
  if (t % 25 === 0 || notable) {
    console.log(
      `t=${row.tick} RCL${row.rcl} cp+${row.cpDelta} creeps=${row.creeps} store=${row.store}` +
      `${row.spawning ? " SPAWNING" : ""} harv=${row.harvested} upg=${row.upgraded} sites=${row.sites} piles=${row.piles}` +
      `${row.bornOps.length ? ` born=[${row.bornOps.join(",")}]` : ""}` +
      `${row.died.length ? ` DIED=[${row.died.join(",")}]` : ""}`
    );
  }
}

const out = path.join(path.dirname(SNAP), `drill-${FROM}-${TO}.json`);
fs.writeFileSync(out, JSON.stringify(rows));
console.log(`\n[drill] ${rows.length} ticks -> ${out}`);

const deaths = rows.reduce((s, r) => s + r.died.length, 0);
const births = rows.reduce((s, r) => s + r.bornOps.length, 0);
console.log(`[drill] ${deaths} deaths, ${births} births, creeps ${rows[0].creeps} -> ${rows[rows.length - 1].creeps}`);
