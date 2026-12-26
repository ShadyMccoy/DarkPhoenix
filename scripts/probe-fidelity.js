/**
 * Does resuming the t=7500 snapshot reproduce the drill's trajectory, or does it
 * diverge? Compares creep count per tick against drill-7500-11500.json.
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
const positionalTo = process.argv.slice(2).find((a, idx, arr) => !a.startsWith("--") && (idx === 0 || !arr[idx - 1].startsWith("--")));
const SCRATCH = path.resolve(arg("--dir", path.join(os.tmpdir(), "darkphoenix-drill")));
const DRILL = path.resolve(arg("--drill", path.join(SCRATCH, "drill-7500-11500.json")));
const SNAP = path.resolve(arg("--snap", path.join(SCRATCH, "3x3-t7500.json")));
const BOT = path.resolve(arg("--bot", path.resolve(__dirname, "../dist/ops-main.js")));
const TO = Number(arg("--to", positionalTo || 9200));

if (!fs.existsSync(DRILL)) throw new Error(`no drill output at ${DRILL} — run drill-3x3.js first`);
if (!fs.existsSync(SNAP)) throw new Error(`no snapshot at ${SNAP} — run drill-3x3.js first`);

const rows = JSON.parse(fs.readFileSync(DRILL, "utf8"));
const byTick = new Map(rows.map(r => [r.tick, r]));

const sim = FastSim.loadSnapshot(SNAP, { botFile: BOT, logConsole: false, audit: true });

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
