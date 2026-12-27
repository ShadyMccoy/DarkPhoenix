/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

function setupValleyWorld(botFile: string, endTime: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
    { type: "source", _id: "home0", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, store: { energy: 50000 } },
    ...extensions(30, { level: 5, energy: 50 })
  ]);
  sim.addRoom("W0N1", OPEN, [
    { type: "controller", _id: "remCtrl", x: 40, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime } },
    { type: "source", _id: "rem0", x: 42, y: 20 }
  ]);
  return sim;
}

describe("ops res-early: spawn-time battery in FastSim", function () {
  this.timeout(120000);
  const bot = opsBot("ops-res-early");

  it("spawns a reserver opportunistically in an idle valley above the old 3,500t cliff", () => {
    const sim = setupValleyWorld(bot.file, 4150);
    const seen = new Set<string>();
    let earlyResSpawnTick = -1;
    let remAtSpawn = 0;

    runFor(sim, 700, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
      const sp = objects(sim).find(o => o.type === "spawn" && o.spawning);
      if (sp && !seen.has(sp.spawning.name)) {
        seen.add(sp.spawning.name);
        const job = sim.memoryData.creeps?.[sp.spawning.name]?.job ?? "";
        if (job === "reserve:ctrl:remCtrl") {
          earlyResSpawnTick = sim.gameTime;
          const ctrl = objects(sim).find(o => o.type === "controller" && o.room === "W0N1");
          remAtSpawn = (ctrl?.reservation?.endTime ?? 0) - sim.gameTime;
        }
      }
    });

    assert.deepEqual(sim.errors, []);
    assert.isAbove(earlyResSpawnTick, 0, "expected opportunistic reserver spawn in idle valley");
    assert.isAbove(remAtSpawn, 3500, `expected spawn above 3,500t cliff, got rem=${remAtSpawn}`);
  });

  it("never spawns a reserver when remTicks + netGain exceeds 5,000t", () => {
    const sim = setupValleyWorld(bot.file, 5300);
    const seen = new Set<string>();
    const resSpawns: number[] = [];

    runFor(sim, 700, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
      const sp = objects(sim).find(o => o.type === "spawn" && o.spawning);
      if (sp && !seen.has(sp.spawning.name)) {
        seen.add(sp.spawning.name);
        const job = sim.memoryData.creeps?.[sp.spawning.name]?.job ?? "";
        if (job === "reserve:ctrl:remCtrl") resSpawns.push(sim.gameTime);
      }
    });

    assert.deepEqual(sim.errors, []);
    assert.isEmpty(resSpawns, `wasted reserver near 5,000t cap at ticks ${resSpawns.join(", ")}`);
  });

  it("defers cushioned remote reservation behind upgraders while keeping un-cushioned rooms urgent", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(HOME, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "source", _id: "home0", x: 35, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, store: { energy: 50000 } },
      ...extensions(30, { level: 5, energy: 50 })
    ]);
    sim.addRoom("W0N1", OPEN, [
      { type: "controller", _id: "cushCtrl", x: 40, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 3000 } },
      { type: "source", _id: "cushSrc", x: 42, y: 20 }
    ]);
    sim.addRoom("W2N1", OPEN, [
      { type: "controller", _id: "urgCtrl", x: 10, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 600 } },
      { type: "source", _id: "urgSrc", x: 8, y: 20 }
    ]);

    const seen = new Set<string>();
    const jobs: string[] = [];
    runFor(sim, 1000, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
      const sp = objects(sim).find(o => o.type === "spawn" && o.spawning);
      if (sp && !seen.has(sp.spawning.name)) {
        seen.add(sp.spawning.name);
        const job = sim.memoryData.creeps?.[sp.spawning.name]?.job ?? "";
        if (job) jobs.push(job);
      }
    });

    assert.deepEqual(sim.errors, []);
    const urgIdx = jobs.indexOf("reserve:ctrl:urgCtrl");
    const upIdx = jobs.findIndex(j => j.startsWith("upgrade:"));
    const cushIdx = jobs.indexOf("reserve:ctrl:cushCtrl");
    assert.isAbove(urgIdx, -1, `un-cushioned reserve missing: ${jobs.join(", ")}`);
    assert.isAbove(upIdx, -1, `upgrader missing: ${jobs.join(", ")}`);
    assert.isAbove(cushIdx, -1, `cushioned reserve missing: ${jobs.join(", ")}`);
    assert.isBelow(urgIdx, upIdx, `un-cushioned reserve should precede upgrader: ${jobs.join(", ")}`);
    assert.isAbove(cushIdx, upIdx, `cushioned reserve should defer behind upgrader: ${jobs.join(", ")}`);
  });
});
