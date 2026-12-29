/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
import { inFar, jobOf, runOn, shutPortals, splitWorld, stockHome } from "../sim/splitWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");

const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

describe("ops split cut builder (SPLIT-1)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-split-cut-builder");

  it("keeps building the spawn site after portals close and the room loses connectivity", () => {
    const sim = splitWorld(bot.file);
    const arrived = (): boolean => inFar(sim, "creep").some(c => jobOf(sim, c).startsWith("build:"));
    assert.isTrue(runUntil(sim, 1500, () => (stockHome(sim), arrived())), "no builder ever arrived");
    shutPortals(sim);
    runOn(sim, 600);
    const [site] = inFar(sim, "constructionSite");
    assert.isTrue(inFar(sim, "spawn").length > 0 || site?.progress > 0, "600 ticks later the site has no energy in it");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });

  it("does not hijack a connected spawnless founding colony with runPioneer", () => {
    const home = "W1N1";
    const colony = "W2N1";
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    sim.addRoom(home, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "home1", x: 15, y: 25 },
      { type: "source", _id: "home2", x: 35, y: 20 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    sim.addRoom(colony, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", _id: "col1", x: 35, y: 35 },
      { type: "constructionSite", structureType: "spawn", x: 15, y: 15, progress: 0, progressTotal: 15000 }
    ]);
    setGcl(sim, 2);

    const stock = (): void => {
      for (const o of objects(sim)) {
        if (o.room === home && o.type === "spawn") o.store.energy = 300;
        if (o.room === home && o.type === "extension") o.store.energy = 50;
      }
    };

    const arrived = (): boolean =>
      objects(sim).some(
        o =>
          o.room === colony &&
          o.type === "creep" &&
          (jobOf(sim, o) === "mine:src:col1" || jobOf(sim, o).startsWith(`build:${colony}:`))
      );
    assert.isTrue(runUntil(sim, 1200, () => (stock(), arrived())), "no home-assigned crew reached the connected colony");

    let sawMiner = false;
    let sawBuilder = false;
    let minerLeftSourceWithEnergy = false;
    let homeAssignedOpRoom = true;
    runFor(sim, 150, () => {
      stock();
      for (const c of objects(sim)) {
        if (c.room !== colony || c.type !== "creep") continue;
        const job = jobOf(sim, c);
        const opRoom = sim.memoryData.creeps?.[c.name]?.opRoom;
        if (job === "mine:src:col1") {
          sawMiner = true;
          if (opRoom !== home) homeAssignedOpRoom = false;
          const d = Math.max(Math.abs(c.x - 35), Math.abs(c.y - 35));
          if (c.store?.energy >= 50 && d > 2) minerLeftSourceWithEnergy = true;
        }
        if (job.startsWith(`build:${colony}:`)) {
          sawBuilder = true;
          if (opRoom !== home) homeAssignedOpRoom = false;
        }
      }
    });

    assert.isTrue(sawMiner || sawBuilder, "expected connected colony to be staffed by normal mining or building jobs");
    assert.isTrue(homeAssignedOpRoom, "connected colony crew should stay owned by home room");
    assert.isFalse(minerLeftSourceWithEnergy, "connected colony miner should not be hijacked by runPioneer to build the spawn site");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });
});
