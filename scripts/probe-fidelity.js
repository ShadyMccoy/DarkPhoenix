/**
 * Does resuming the t=7500 snapshot reproduce the drill's trajectory, or does it
 * diverge? Compares creep count per tick against drill-7500-11500.json.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const SCRATCH = path.join(process.env.TEMP || "/tmp",
  "claude/d--repo-DarkPhoenix/1f036c89-b6d6-4c55-b5fd-5316a2216c0e/scratchpad");
const rows = JSON.parse(fs.readFileSync(path.join(SCRATCH, "drill-7500-11500.json"), "utf8"));
const byTick = new Map(rows.map(r => [r.tick, r]));
const BOT = path.resolve(__dirname, "../dist/ops-main.js");
const TO = Number(process.argv[2] || 9200);

const sim = FastSim.loadSnapshot(path.join(SCRATCH, "3x3-t7500.json"),
  { botFile: BOT, logConsole: false, audit: true });

const creeps = () => Object.values(sim.roomObjects).filter(o => o && o.type === "creep").length;
console.log(`start t=${sim.gameTime} creeps=${creeps()}`);

let firstDiverge = null;
while (sim.gameTime <= TO) {
  sim.tick();
  const t = sim.gameTime - 1;
  const want = byTick.get(t);
  if (!want) continue;
  const got = creeps();
  if (got !== want.creeps && firstDiverge === null) firstDiverge = { t, got, want: want.creeps };
  if (t % 100 === 0) console.log(`t=${t} resumed=${got} drill=${want.creeps}${got === want.creeps ? "" : "  <-- DIFF"}`);
}
console.log(firstDiverge
  ? `\nfirst divergence at t=${firstDiverge.t}: resumed=${firstDiverge.got} drill=${firstDiverge.want}`
  : `\nidentical through t=${TO}`);
