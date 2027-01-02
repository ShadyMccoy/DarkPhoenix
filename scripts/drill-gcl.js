/**
 * Zoom into one stretch of an empire run, from a snapshot that `audit:gcl` saved in records/.
 * Resuming from a snapshot is deterministic and models a Screeps global reset (persistent world and Memory preserved; ephemeral heap caches rebuild cold; test/world/drill-gcl.test.ts).
 *
 *   node scripts/drill-gcl.js records/gcl-open-<sha>-t30000.json
 *   node scripts/drill-gcl.js <snapshot> --ticks 1500 --window 500 --rooms W1N1,W2N2
 *   node scripts/drill-gcl.js <snapshot> --bot other-bundle.js          (another bot from the same moment)
 *   node scripts/drill-gcl.js <snapshot> --ticks 700 --save tight.json  (a later start, closer to the trouble)
 *
 * One row a room and window, energy a tick. `in` is what other rooms plan to haul here.
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { ownedRoomsOf, bankEnergyOf, colonyNetGcl } = require("../test/sim/profit");

const RATES = { mined: "harvested", built: "built", bodies: "spawnedTotal", rot: "pileDecay" };

/** Energy a tick that other rooms plan to haul to `room`. */
function plannedInto(sim, room) {
  const ends = [`bank:${room}`, `spawn:${room}`];
  return Object.entries(sim.globals?.opsPlans ?? sim.memoryData?.opsPlans ?? {})
    .filter(([from]) => from !== room)
    .flatMap(([, plan]) => plan.ops)
    .filter(op => op.kind === "haul" && !op.retiring && ends.includes(op.inputs.toNodeId))
    .reduce((n, op) => n + op.score.gives[0].rate, 0);
}

/** Runs `ticks` from a snapshot and returns one entry a window: the empire's totals and each owned room's. */
function drillGcl(snapshot, { bot, ticks = 1500, window = 500, cpuPrice = 3, save = null } = {}) {
  const sim = FastSim.loadSnapshot(snapshot, {
    botFile: path.resolve(bot || path.resolve(__dirname, "../dist/ops-main.js")),
    logConsole: false,
    audit: true
  });
  // Counted from the creeps: at level 8 the controller itself stops counting.
  let upgraded = {};
  sim.onCreepAction = (creep, action, delta) => {
    if (action === "upgradeController") upgraded[creep.room] = (upgraded[creep.room] || 0) - delta;
  };
  const bankOf = room => bankEnergyOf(sim.roomObjects, room);
  const windows = [];
  for (let done = 0; done < ticks; ) {
    const span = Math.min(window, ticks - done);
    sim.resetAudit();
    upgraded = {};
    const gcl = sim.user.gcl;
    const cpu = sim.intentCpuTotal;
    const errors = sim.errors.length;
    const before = Object.fromEntries(Object.keys(sim.rooms).map(r => [r, bankOf(r)]));
    sim.run(span);
    done += span;
    const levels = Object.fromEntries(ownedRoomsOf(sim.roomObjects).map(r => [r.room, r.level]));
    const rooms = Object.keys(levels)
      .sort()
      .map(room => {
        const audit = sim.getEnergyAudit(room);
        const row = { room, level: levels[room], upgraded: (upgraded[room] || 0) / span };
        for (const [name, key] of Object.entries(RATES)) row[name] = audit[key] / span;
        const bank = bankOf(room);
        return { ...row, bank, bankEt: (bank - before[room]) / span, in: plannedInto(sim, room) };
      });
    const built = Object.keys(sim.rooms).reduce((n, r) => n + sim.getEnergyAudit(r).built, 0);
    const gclDelta = sim.user.gcl - gcl;
    const intentCpu = sim.intentCpuTotal - cpu;
    windows.push({
      tick: sim.gameTime,
      span,
      gclEt: gclDelta / span,
      netEt: colonyNetGcl({ gclDelta, built, intentCpu, cpuPrice }) / span,
      bankEt: rooms.reduce((n, r) => n + r.bankEt, 0),
      cpu: intentCpu / span,
      errors: sim.errors.length - errors,
      rooms
    });
  }
  if (save) sim.saveSnapshot(save);
  return { windows, sim };
}

function print(windows, only) {
  const cols = ["mined", "upgraded", "built", "bodies", "rot", "in", "bankEt"];
  const num = v => v.toFixed(1).padStart(9);
  for (const w of windows) {
    console.log(
      `\n[tick ${w.tick}] GCL ${w.gclEt.toFixed(1)}/t  net ${w.netEt.toFixed(1)}/t  bank ${w.bankEt.toFixed(1)}/t  ` +
        `cpu ${w.cpu.toFixed(2)}/t  errors ${w.errors}`
    );
    console.log(`${"room".padEnd(12)}${cols.map(c => c.padStart(9)).join("")}${"bank".padStart(9)}`);
    for (const r of w.rooms) {
      if (only && !only.includes(r.room)) continue;
      console.log(
        `${`${r.room} L${r.level}`.padEnd(12)}${cols.map(c => num(r[c])).join("")}${String(Math.round(r.bank)).padStart(9)}`
      );
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const arg = (flag, dflt) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : dflt);
  const snapshot = args[0];
  if (!snapshot || snapshot.startsWith("-")) {
    console.log("Usage: node scripts/drill-gcl.js <snapshot> [--ticks 1500] [--window 500] [--rooms A,B] [--bot js] [--save json]");
    process.exit(snapshot === "-h" || snapshot === "--help" ? 0 : 1);
  }
  const bot = arg("--bot");
  if (!bot) require("./stale-bundle")(path.resolve(__dirname, "../dist/ops-main.js"));
  const { windows } = drillGcl(snapshot, {
    bot,
    ticks: Number(arg("--ticks", 1500)),
    window: Number(arg("--window", 500)),
    save: arg("--save", null)
  });
  const rooms = arg("--rooms");
  print(windows, rooms && rooms.split(","));
}

module.exports = { drillGcl };

if (require.main === module) main();
