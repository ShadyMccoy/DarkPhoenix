/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const REMOTE = "W1N2";
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

const MINER_5W = ["work", "work", "work", "work", "work", "move"];
const HAUL_7C = [...Array(7).fill("carry"), ...Array(7).fill("move")];
const FILL_8C = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const BUILD_4W = [...Array(4).fill("work"), ...Array(6).fill("carry"), ...Array(10).fill("move")];
const UP_11W = [...Array(11).fill("work"), "carry", "move"];

describe("ops dead-miner spawn priority (RCL4)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-dead-miner");

  it("replaces a dead remote miner before its expiring hauler, extra builders, or extra upgraders", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const jobs: Record<string, object> = {};
    const crew: any[] = [];
    const hire = (name: string, body: string[], x: number, y: number, job: string, ttl = 1400) => {
      crew.push({ type: "creep", name, body, x, y, ticksToLive: ttl });
      jobs[name] = { job, arrived: true };
    };

    hire("ms1", MINER_5W, 11, 25, "mine:src:s1");
    hire("hs1", HAUL_7C, 18, 25, `haul:src:s1->spawn:${HOME}`);
    hire("ms2", MINER_5W, 39, 25, "mine:src:s2");
    hire("hs2", HAUL_7C, 32, 25, `haul:src:s2->spawn:${HOME}`);
    hire("f0", FILL_8C, 25, 24, `fill:spawn:${HOME}`);
    hire("f1", FILL_8C, 26, 24, `fill:spawn:${HOME}`);
    hire("hr1", HAUL_7C, 25, 12, "haul:src:r1->ctrl:c1", 55);
    hire("b0", BUILD_4W, 25, 22, `build:${HOME}:25,23:storage`);
    hire("u0", UP_11W, 24, 11, "upgrade:ctrl:c1");

    sim.addRoom(HOME, OPEN, [
      { _id: "c1", type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { _id: "s1", type: "source", x: 10, y: 25 },
      { _id: "s2", type: "source", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      { type: "constructionSite", x: 25, y: 23, structureType: "storage", progress: 5000, progressTotal: 30000 },
      { type: "energy", x: 25, y: 26, energy: 800 },
      ...crew
    ]);
    sim.addRoom(REMOTE, OPEN, [
      { _id: "rc1", type: "controller", x: 25, y: 35 },
      { _id: "r1", type: "source", x: 25, y: 40 }
    ]);
    sim.memoryData.creeps = jobs;

    let firstOrder: string | undefined;
    const spawned = runUntil(sim, 30, () => {
      const sp = objects(sim).find(o => o.room === HOME && o.type === "spawn");
      if (sp?.spawning) {
        firstOrder = sim.memoryData.creeps?.[sp.spawning.name]?.job;
        return true;
      }
      return false;
    });
    assert.isTrue(spawned, "spawn stayed idle for 30 ticks");
    assert.equal(firstOrder, "mine:src:r1", `expected dead remote miner mine:src:r1 first, spawned ${firstOrder}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
