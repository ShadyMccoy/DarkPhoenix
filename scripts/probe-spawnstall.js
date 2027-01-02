/**
 * Why did the 3x3 stop spawning at t=8050? Resume the drill snapshot and print,
 * per tick, the plan's ops (kind, target, live headcount) next to what the spawn
 * could actually afford.
 *
 *   node scripts/probe-spawnstall.js --at 8050 --pad 20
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
const AT = Number(arg("--at", 8050));
const PAD = Number(arg("--pad", 20));
const BOT = path.resolve(arg("--bot", path.resolve(__dirname, "../dist/ops-main.js")));
const DEFAULT_DIR = path.resolve(arg("--dir", path.join(os.tmpdir(), "darkphoenix-drill")));
const SNAP = path.resolve(arg("--snap", path.join(DEFAULT_DIR, "3x3-t7500.json")));
const HOME = "W1N1";

if (!fs.existsSync(SNAP)) throw new Error(`no snapshot at ${SNAP} — run drill-3x3.js first`);
const sim = FastSim.loadSnapshot(SNAP, { botFile: BOT, logConsole: false, audit: true });

const homeObjs = () => Object.values(sim.roomObjects).filter(o => o && o.room === HOME);
const spawnOf = () => homeObjs().find(o => o.type === "spawn");
const store = () => {
  let e = 0, cap = 0;
  for (const o of homeObjs()) {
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
const jobCounts = () => {
  const n = {};
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || o.type !== "creep") continue;
    const m = sim.memoryData.creeps && sim.memoryData.creeps[o.name];
    const job = (m && m.job) || "none";
    const kind = String(job).split(":")[0];
    n[kind] = (n[kind] || 0) + 1;
  }
  return n;
};
/** BodyShape is {work, carry, move, claim?} — part counts, not a parts array. */
const PART_COST = { work: 100, carry: 50, move: 50, claim: 600 };
const bodyCost = body => {
  let s = 0;
  for (const [part, n] of Object.entries(body || {})) s += (PART_COST[part] || 0) * (n || 0);
  return s;
};
const bodyStr = body =>
  Object.entries(body || {}).filter(([, n]) => n).map(([p, n]) => n + p[0].toUpperCase()).join("");

// Run quietly up to the window.
while (sim.gameTime <= AT - PAD) sim.tick();

console.log(`tick  store    piles  | spawning | plan ops (kind:target/live)                      | jobs`);
for (let i = 0; i < PAD * 2; i++) {
  sim.tick();
  const t = sim.gameTime - 1;
  const plans = sim.globals?.opsPlans ?? sim.memoryData?.opsPlans;
  const plan = plans && plans[HOME];
  const sp = spawnOf();
  const st = store();
  const piles = homeObjs().filter(o => o.type === "energy").reduce((s, p) => s + (p.energy || 0), 0);
  const jobs = jobCounts();

  const live = {};
  for (const o of Object.values(sim.roomObjects)) {
    if (!o || o.type !== "creep") continue;
    const m = sim.memoryData.creeps && sim.memoryData.creeps[o.name];
    if (m && m.job) live[m.job] = (live[m.job] || 0) + 1;
  }
  const ops = plan
    ? plan.ops.map(o => `${o.kind}:${o.target}/${live[o.id] || 0}`).join(" ")
    : "NO PLAN";

  // What the cheapest planned spawn op would cost to actually start.
  const spawnOps = plan ? plan.ops.filter(o => o.kind === "spawn") : [];
  const costs = spawnOps.map(o => `${bodyStr(o.body)}=${bodyCost(o.body)}`);

  console.log(
    `${t} ${String(st.e + "/" + st.cap).padEnd(9)}${String(piles).padStart(6)} | ` +
    `${sp && sp.spawning ? "YES" : "no "}      | ${ops.padEnd(48)} | ` +
    `${Object.entries(jobs).map(([k, v]) => k + ":" + v).join(" ")}` +
    `${costs.length ? "  spawnCost=[" + costs.join(",") + "]" : ""}` +
    `${plan ? "  planTick=" + plan.tick : ""}`
  );
}
