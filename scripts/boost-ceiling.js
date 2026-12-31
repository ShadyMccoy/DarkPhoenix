#!/usr/bin/env node
/**
 * The most boosted upgrading can give: the bot plays the 2x2 with all rooms level 6, and every WORK part of an
 * upgrader is boosted for free as it is born. No labs, no market.
 *
 *   node scripts/boost-ceiling.js [bot.js]    all boosts side by side, about a minute (npm run build:ops first)
 */
"use strict";

const path = require("path");
const { execFile } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");

const STAGE = path.resolve(__dirname, "../test/fixtures/race/2x2/stage-44.97.json");
const [WARM, TICKS] = [1500, 4000];
const BOOSTS = ["none", "GH", "GH2O", "XGH2O"];

function measure(bot, boost) {
  const sim = FastSim.loadSnapshot(STAGE, { botFile: bot, logConsole: false });
  const upgraders = () =>
    Object.values(sim.roomObjects).filter(
      o => o.type === "creep" && String((sim.memoryData.creeps[o.name] || {}).job).startsWith("upgrade:")
    );
  let [start, energy] = [0, 0];
  for (let i = 0; i < WARM + TICKS; i++) {
    if (boost !== "none") for (const c of upgraders()) for (const p of c.body) if (p.type === "work") p.boost = boost;
    if (i === WARM) start = sim.user.gcl;
    sim.tick();
    if (i < WARM) continue;
    for (const c of upgraders()) if (c.actionLog && c.actionLog.upgradeController) energy += c.body.filter(p => p.type === "work").length;
  }
  const points = (sim.user.gcl - start) / TICKS;
  return { boost, "points/t": +points.toFixed(1), "energy/t": +(energy / TICKS).toFixed(1), errors: sim.errors.length };
}

const [bot = path.resolve(__dirname, "../dist/ops-main.js"), one] = process.argv.slice(2);
if (one) console.log(JSON.stringify(measure(path.resolve(bot), one)));
else {
  const run = boost =>
    new Promise((done, fail) => execFile(process.execPath, [__filename, bot, boost], (err, out) => (err ? fail(err) : done(JSON.parse(out)))));
  Promise.all(BOOSTS.map(run)).then(rows => console.table(rows));
}
