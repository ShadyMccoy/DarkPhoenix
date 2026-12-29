/**
 * Many upgraders on one controller: one real room at level 7 with the bot's own layout, all built, and a full bank.
 * Energy is never short, so every upgrader standing dry is a fault of the herd or the way in. Measured over a whole
 * creep life after the first crew has walked in: big bodies are slow to arrive before the roads are built.
 *
 *   npm run gym:herd                                       dist/ops-main.js on six rooms, about two minutes
 *   node scripts/gym-herd.js [bot.js,other.js] [--rooms W2N6,W8S26] [--bank 300000]
 *
 *   cp/t    points a tick          staffed  WORK within reach of the controller
 *   dry     share of that WORK holding no energy                bodies   upgraders there
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");
const { placementModule, layout } = require("./upgrade-seats");

const ROOMS = path.resolve(__dirname, "../test/fixtures/real-rooms");
const PICK = ["W43N23", "W2N5", "W2N6", "W8S26", "W33N11", "W1N4"];
const LEVEL = 7;
const SETTLE = 1500;
const MEASURE = 1500;

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function run(bot, room, bank) {
  const file = fs.readdirSync(ROOMS).find(f => f.endsWith(`-${room}.json`));
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOMS, file)));
  const { controller, sources, spawn, plan } = layout(placementModule(), fixture);
  delete global.Game;
  const at = (p, type, extra) => ({ type, x: p.x, y: p.y, ...extra });
  const sim = new FastSim({ botFile: path.resolve(bot), logConsole: false });
  sim.addRoom(room, fixture.terrain, [
    at(controller, "controller", { owned: true, level: LEVEL, progress: 0 }),
    ...sources.map(s => at(s, "source")),
    at(spawn, "spawn", { name: "Spawn1", energy: 300 }),
    at(plan.storage, "storage", { energy: bank }),
    ...[plan.controllerLink, plan.spawnLink].filter(Boolean).map(p => at(p, "link", { energy: 0 })),
    ...(plan.controllerContainer ? [at(plan.controllerContainer, "container", { energy: 0 })] : []),
    ...plan.extensions.slice(0, 50).map(p => at(p, "extension", { energy: 100, level: LEVEL }))
  ]);
  const ctrl = Object.values(sim.roomObjects).find(o => o.type === "controller");
  const seen = { work: 0, dry: 0, bodies: 0 };
  let from = 0;
  for (let t = 0; t < SETTLE + MEASURE; t++) {
    sim.tick();
    if (t < SETTLE) {
      from = ctrl.progress;
      continue;
    }
    for (const c of Object.values(sim.roomObjects)) {
      if (!c || c.type !== "creep" || c.spawning || range(c, ctrl) > 3) continue;
      if (!String((sim.memoryData.creeps[c.name] || {}).job).startsWith("upgrade:")) continue;
      const work = c.body.filter(p => p.type === "work").length;
      seen.bodies += 1;
      seen.work += work;
      if (!(c.store.energy > 0)) seen.dry += work;
    }
  }
  return {
    cp: (ctrl.progress - from) / MEASURE,
    work: seen.work / MEASURE,
    dry: seen.dry / Math.max(1, seen.work),
    bodies: seen.bodies / MEASURE,
    errors: sim.errors.length
  };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, otherwise) => (args.includes(name) ? args[args.indexOf(name) + 1] : otherwise);
  const bots = (args[0] && !args[0].startsWith("--") ? args[0] : "dist/ops-main.js").split(",");
  const rooms = flag("--rooms", PICK.join(",")).split(",");
  const bank = Number(flag("--bank", 300000));
  if (args.includes("--one")) return console.log(JSON.stringify(run(bots[0], rooms[0], bank)));
  const queue = rooms.flatMap(room => bots.map(bot => ({ room, bot })));
  const rows = [...queue];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const argv = [__filename, job.bot, "--rooms", job.room, "--bank", String(bank), "--one"];
      job.out = await new Promise((ok, fail) =>
        execFile("node", argv, (err, out) => (err ? fail(err) : ok(JSON.parse(out.trim().split("\n").pop()))))
      );
    }
  };
  await Promise.all(Array.from({ length: Number(flag("--workers", 4)) }, worker));
  console.log("room     bot               cp/t staffed   dry bodies");
  for (const { room, bot, out } of rows) {
    const cells = [out.cp.toFixed(1).padStart(6), out.work.toFixed(1).padStart(7), `${(100 * out.dry).toFixed(0)}%`.padStart(5)];
    const errors = out.errors ? `  ERRORS ${out.errors}` : "";
    console.log(room.padEnd(8), path.basename(bot, ".js").padEnd(15), ...cells, out.bodies.toFixed(1).padStart(6) + errors);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
