/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";

describe("ops r56-spawn-wait-guard in FastSim", function () {
  this.timeout(120000);
  const bot = opsBot("ops-r56-spawn-wait");

  it("spawns imminent vital-early miner at <100% energy under upBackpressure and clears stale opsSpawn when idle", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const miner = [...Array(5).fill("work"), "move"];
    const roadHauler = [...Array(10).fill("carry"), ...Array(5).fill("move")];
    const hauler = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const filler = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const upgrader = [...Array(14).fill("work"), "carry", "move"];
    const occ = new Set(["25,25", "24,12", "23,14", "24,47", "10,25", "25,23", "25,24", "26,24"]);
    const exts = extensions(30, { level: 5, energy: 50 }).filter((e: any) => !occ.has(`${e.x},${e.y}`));
    // Leave 3 extensions empty (1650/1800) so earlyVital would stall if gated on full capacity.
    exts.slice(0, 3).forEach((e: any) => (e.energy = 0));

    sim.addRoom(HOME, BORDERED_TERRAIN, [
      { _id: "cHome", type: "controller", x: 24, y: 12, owned: true, level: 5, progress: 0 },
      { _id: "s0", type: "source", x: 10, y: 25 },
      { _id: "s1", type: "source", x: 24, y: 44 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 0 },
      { _id: "ctrlLink", type: "link", x: 23, y: 14, energy: 750 },
      { _id: "rSouth", type: "link", x: 24, y: 47, energy: 750 },
      ...exts,
      { type: "creep", name: "m0", body: miner, x: 11, y: 25, ttl: 155 },
      { type: "creep", name: "h0", body: roadHauler, x: 18, y: 25, ttl: 1400 },
      { type: "creep", name: "m1", body: miner, x: 24, y: 45, ttl: 1400 },
      { type: "creep", name: "h1", body: hauler, x: 24, y: 46, ttl: 1400 },
      { type: "creep", name: "f0", body: filler, x: 25, y: 24, ttl: 1400 },
      { type: "creep", name: "f1", body: filler, x: 26, y: 24, ttl: 1400 },
      { type: "creep", name: "u0", body: upgrader, x: 23, y: 13, ttl: 1300 },
      { type: "creep", name: "u1", body: upgrader, x: 23, y: 12, ttl: 1350 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: HOME, arrived: true },
      h0: { job: `roadHaul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
      h1: { job: "haul:src:s1->relay:rSouth", opRoom: HOME, arrived: true },
      f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
      f1: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
      u0: { job: "upgrade:ctrl:cHome", opRoom: HOME, arrived: true },
      u1: { job: "upgrade:ctrl:cHome", opRoom: HOME, arrived: true }
    };

    let vitalEarlyAtSubCap = false;
    runFor(sim, 30, tick => {
      const rep = sim.memoryData.opsSpawn?.[HOME];
      if (rep && rep.tick === tick && rep.ready && rep.rule === "vital-early" && rep.energy < rep.capacity) {
        vitalEarlyAtSubCap = true;
      }
    });

    assert.deepEqual(sim.errors, []);
    assert.isTrue(vitalEarlyAtSubCap, "expected vital-early to spawn below 100% energy capacity under upBackpressure");

    // Now verify stale Memory.opsSpawn is cleared when the spawn is idle with nothing incomplete.
    const simIdle = new FastSim({ botFile: bot.file, logConsole: false });
    simIdle.addRoom(HOME, BORDERED_TERRAIN, [
      { _id: "cHome", type: "controller", x: 24, y: 12, owned: true, level: 2, progress: 0 },
      { _id: "s0", type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(5, { level: 2, energy: 50 }).filter((e: any) => !(e.x === 25 && e.y === 25)),
      { type: "creep", name: "m0", body: miner, x: 11, y: 25, ttl: 1400 },
      { type: "creep", name: "m1", body: miner, x: 11, y: 24, ttl: 1400 },
      { type: "creep", name: "h0", body: roadHauler, x: 18, y: 25, ttl: 1400 },
      { type: "creep", name: "h1", body: roadHauler, x: 19, y: 25, ttl: 1400 },
      { type: "creep", name: "f0", body: filler, x: 25, y: 24, ttl: 1400 },
      { type: "creep", name: "u0", body: [...Array(4).fill("work"), "carry", "move"], x: 24, y: 13, ttl: 1400 },
      { type: "creep", name: "u1", body: [...Array(4).fill("work"), "carry", "move"], x: 23, y: 13, ttl: 1400 },
      { type: "creep", name: "u2", body: [...Array(4).fill("work"), "carry", "move"], x: 25, y: 13, ttl: 1400 }
    ]);
    simIdle.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: HOME, arrived: true },
      m1: { job: "mine:src:s0", opRoom: HOME, arrived: true },
      h0: { job: `haul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      h1: { job: `haul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
      u0: { job: "upgrade:ctrl:cHome", opRoom: HOME, arrived: true },
      u1: { job: "upgrade:ctrl:cHome", opRoom: HOME, arrived: true },
      u2: { job: "upgrade:ctrl:cHome", opRoom: HOME, arrived: true }
    };
    simIdle.memoryData.opsSpawn = {
      [HOME]: { ready: true, rule: "stale", queue: [], savings: 0, tick: 0, order: "old:op", energy: 300, capacity: 550 }
    };
    let sawStaleReady = false;
    runFor(simIdle, 5, () => {
      const sp = objects(simIdle).find(o => o.type === "spawn");
      const rep = simIdle.memoryData.opsSpawn?.[HOME];
      if (!sp?.spawning && rep && rep.ready && rep.tick < simIdle.gameTime - 1) {
        sawStaleReady = true;
      }
    });
    assert.deepEqual(simIdle.errors, []);
    assert.isFalse(sawStaleReady, "Memory.opsSpawn kept stale ready:true while spawn was idle with null pick");
  });
});
