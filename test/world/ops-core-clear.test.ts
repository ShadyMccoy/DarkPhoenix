/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");

const HOME = "W1N1";
const WEAK = "W1N2";
const BEST = "W0N1";
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const CORE_POS = { x: 27, y: 12 };
const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");

function stock(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

describe("ops core clear (CORE-CLEAR)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-core-clear");

  it("clears a level-0 invader core in the best room, holds the GCL slot, and claims it before replanting", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    sim.addRoom(HOME, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "ha", x: 15, y: 25 },
      { type: "source", _id: "hb", x: 35, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 20000 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    sim.addRoom(WEAK, OPEN, [
      { type: "controller", _id: "wctrl", x: 25, y: 40 },
      { type: "source", _id: "wa", x: 20, y: 20 }
    ]);
    sim.addRoom(BEST, OPEN, [
      { type: "controller", _id: "bctrl", x: 25, y: 25 },
      { type: "source", _id: "ba", x: 15, y: 20 },
      { type: "source", _id: "bb", x: 35, y: 30 },
      { type: "invaderCore", level: 0, ...CORE_POS }
    ]);
    setGcl(sim, 2);
    sim.memoryData.roomRanks = {
      [HOME]: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "" },
      [WEAK]: { alone: 30, added: 30, mean: 30, at: 1, ownerSig: HOME },
      [BEST]: { alone: 120, added: 120, mean: 120, at: 1, ownerSig: HOME }
    };

    let sawBuster = false;
    let coreKilledAt: number | null = null;
    let weakClaimed = false;
    let bestClaimedAt: number | null = null;

    const done = runUntil(sim, 2000, () => {
      stock(sim);
      if (objects(sim).some(o => o.type === "creep" && o.user === "bot" && jobOf(sim, o) === `clearCore:${BEST}`)) {
        sawBuster = true;
      }
      if (coreKilledAt === null && !objects(sim).some(o => o.type === "invaderCore" && o.room === BEST)) {
        coreKilledAt = sim.gameTime;
      }
      if (objects(sim).some(o => o.type === "controller" && o.room === WEAK && o.user)) {
        weakClaimed = true;
      }
      if (objects(sim).some(o => o.type === "controller" && o.room === BEST && o.user)) {
        bestClaimedAt = sim.gameTime;
        return true;
      }
      return false;
    });

    assert.isTrue(sawBuster, "never spawned a clearCore creep for BEST");
    assert.isNotNull(coreKilledAt, "coreBuster never destroyed the level-0 core");
    assert.isFalse(weakClaimed, "claimed weaker room WEAK instead of holding slot for BEST");
    assert.isTrue(done && bestClaimedAt !== null, `BEST was never claimed (core killed at ${coreKilledAt})`);
    assert.isAtMost(bestClaimedAt!, 2000, "claimed within one replanting window");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
