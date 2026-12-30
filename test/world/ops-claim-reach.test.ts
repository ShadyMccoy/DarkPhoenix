/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");

const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");

function stock(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

describe("ops claim reach (CLAIM-REACH)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-claim-reach");

  it("claims an open room 4 rooms away from the RCL3+ home when the nearer home is only RCL2", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    const farHome = "W4N1";
    const nearHome = "W2N1";
    const target = "W0N1";

    sim.addRoom(farHome, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
      { type: "source", _id: "far1", x: 15, y: 25 },
      { type: "spawn", name: "FarSpawn", x: 25, y: 25, energy: 300 },
      ...extensions(10, { energy: 50, level: 3 })
    ]);
    sim.addRoom("W3N1", OPEN, []);
    sim.addRoom(nearHome, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: "near1", x: 15, y: 25 },
      { type: "spawn", name: "NearSpawn", x: 25, y: 25, energy: 300 },
      ...extensions(5, { energy: 50, level: 2 })
    ]);
    sim.addRoom("W1N1", OPEN, []);
    sim.addRoom(target, OPEN, [
      { type: "controller", x: 25, y: 10 },
      { type: "source", _id: "t1", x: 15, y: 25 },
      { type: "source", _id: "t2", x: 35, y: 25 }
    ]);
    setGcl(sim, 3);

    const claimersFrom = new Map<string, string>();
    const watch = (): void => {
      stock(sim);
      for (const c of objects(sim)) {
        if (c.type !== "creep") continue;
        if (!jobOf(sim, c).startsWith("claim:")) continue;
        if (!claimersFrom.has(c.name)) {
          claimersFrom.set(c.name, String(sim.memoryData.creeps?.[c.name]?.opRoom ?? ""));
        }
      }
    };

    const claimed = (): boolean => objects(sim).some(o => o.type === "controller" && o.room === target && o.user);
    assert.isTrue(runUntil(sim, 1500, () => (watch(), claimed())), `never claimed ${target}`);

    const senders = [...new Set(claimersFrom.values())];
    assert.deepEqual(senders, [farHome], `expected only ${farHome} to spawn claimers, saw ${JSON.stringify(senders)}`);
    assert.equal(claimersFrom.size, 1, `expected a single claimer, saw ${claimersFrom.size}`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
