/**
 * Is the t=8050 spawn stall the filler wait in nextSpawnOrder (planner.ts:1434)?
 *
 * Fresh run (the snapshot resume diverges — see probe-fidelity.js), logging the
 * three terms of that branch per tick: is the fill op understaffed, is its body
 * unaffordable now, and is it affordable in principle. All three true => the
 * planner returns null and the whole spawn queue stalls.
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const arg = (f, d) => { const i = process.argv.indexOf(f); return i === -1 ? d : process.argv[i + 1]; };
const FROM = Number(arg("--from", 7900));
const TO = Number(arg("--to", 9300));
const BOT = path.resolve(arg("--bot", path.resolve(__dirname, "../dist/ops-main.js")));
const HOME = "W1N1";
const PART_COST = { work: 100, carry: 50, move: 50, claim: 600 };
const bodyCost = b => Object.entries(b || {}).reduce((s, [p, n]) => s + (PART_COST[p] || 0) * (n || 0), 0);

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const sources = [[10, 10], [40, 10], [10, 40], [40, 40]];
const sim = new FastSim({ botFile: BOT, logConsole: false, audit: true });
for (let rx = 0; rx < 3; rx++) for (let ry = 0; ry < 3; ry++) {
  const name = `W${rx}N${ry}`;
  const home = name === HOME;
  const objs = [
    { type: "controller", x: 25, y: 10, owned: home, level: home ? 1 : 0, progress: 0 },
    ...sources.map(([x, y]) => ({ type: "source", x, y }))
  ];
  if (home) objs.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
  sim.addRoom(name, terrain, objs);
}

console.log(`[fillwait] fresh replay 0 -> ${FROM}`);
sim.run(FROM);

const homeObjs = () => Object.values(sim.roomObjects).filter(o => o && o.room === HOME);
const avail = () => homeObjs().reduce((s, o) =>
  s + (o.type === "spawn" || o.type === "extension" ? (o.store && o.store.energy) || o.energy || 0 : 0), 0);
const capacity = () => homeObjs().reduce((s, o) =>
  s + (o.type === "spawn"
    ? (o.storeCapacityResource && o.storeCapacityResource.energy) || 300
    : o.type === "extension"
      ? (o.storeCapacityResource && o.storeCapacityResource.energy) || o.energyCapacity || 50
      : 0), 0);

let stallTicks = 0, predicateTicks = 0, bothTicks = 0;
const liveFor = id => Object.values(sim.roomObjects).filter(o => {
  if (!o || o.type !== "creep" || o.spawning) return false;
  const m = sim.memoryData.creeps && sim.memoryData.creeps[o.name];
  return m && m.job === id;
}).length;

console.log("tick   eAvail/cap  piles  spawning  fill(have/target,cost)  predicate");
for (let t = FROM; t < TO; t++) {
  const before = sim.getEnergyAudit(HOME).spawnedTotal;
  sim.resetAudit();
  sim.tick();
  const tick = sim.gameTime - 1;

  const plans = sim.globals?.opsPlans ?? sim.memoryData?.opsPlans;
  const plan = plans && plans[HOME];
  const fillOp = plan && plan.ops.find(o => o.kind === "fill");
  const e = avail(), cap = capacity();
  const spentThisTick = sim.getEnergyAudit(HOME).spawnedTotal;
  const spawning = homeObjs().some(o => o.type === "spawn" && o.spawning);

  let pred = "-";
  if (fillOp) {
    const have = liveFor(fillOp.id);
    const cost = bodyCost(fillOp.body);
    const understaffed = have < fillOp.target;
    const unaffordable = cost > e;
    const eventually = cost <= cap;
    if (understaffed && unaffordable && eventually) { pred = "STALL(fill)"; predicateTicks++; }
    else pred = `${understaffed ? "under" : "staffed"},${unaffordable ? "cant" : "can"}afford`;
    if (spentThisTick === 0 && !spawning) stallTicks++;
    if (pred === "STALL(fill)" && spentThisTick === 0) bothTicks++;

    if (tick % 100 === 0 || (tick >= 8040 && tick <= 8060)) {
      console.log(
        `${tick}  ${String(e + "/" + cap).padEnd(10)}` +
        `${String(homeObjs().filter(o => o.type === "energy").reduce((s, p) => s + (p.energy || 0), 0)).padStart(6)}` +
        `  ${spawning ? "YES" : "no "}      ` +
        `  ${have}/${fillOp.target},${cost}`.padEnd(24) + `  ${pred}`
      );
    }
  }
}
console.log(`\nticks with no spawn spend & not spawning: ${stallTicks}`);
console.log(`ticks where the fill-wait predicate held:  ${predicateTicks}`);
console.log(`ticks where both held (predicate explains stall): ${bothTicks}`);
