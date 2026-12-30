/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
import { claimGainEt, claimerFor } from "../../src/sizing";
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

  it("wears down what is left of the Invaders' reservation instead of waiting for it, relieving a claimer that dies first", () => {
    const HELD = 3000;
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
      { type: "source", _id: "bb", x: 35, y: 30 }
    ]);
    setGcl(sim, 2);
    sim.memoryData.roomRanks = {
      [HOME]: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "" },
      [WEAK]: { alone: 30, added: 30, mean: 30, at: 1, ownerSig: HOME },
      [BEST]: { alone: 120, added: 120, mean: 120, at: 1, ownerSig: HOME }
    };
    const start = sim.gameTime;
    const ctrl = objects(sim).find(o => o._id === "bctrl") as any;
    ctrl.reservation = { user: "2", endTime: start + HELD };
    const entry = {
      id: "ctrl:bctrl",
      kind: "controller",
      room: BEST,
      x: ctrl.x,
      y: ctrl.y,
      spots: 3,
      owned: false,
      taken: true,
      invaders: true,
      takenUntil: start + HELD
    };
    const source = (id: string, x: number, y: number): object => ({
      id: `src:${id}`,
      kind: "source",
      room: BEST,
      x,
      y,
      spots: 8,
      controllerNodeId: entry.id,
      energyCapacity: 3000
    });
    sim.memoryData.opsWorld = { [entry.id]: entry, "src:ba": source("ba", 15, 20), "src:bb": source("bb", 35, 30) };
    sim.memoryData.opsRooms = { [BEST]: { seen: start } };

    const claimers = new Map<string, number>();
    const done = runUntil(sim, HELD, () => {
      stock(sim);
      for (const o of objects(sim) as any[]) {
        if (o.type !== "creep" || jobOf(sim, o) !== "claim:ctrl:bctrl") continue;
        claimers.set(o.name, o.body.filter((p: any) => p.type === "claim").length);
      }
      assert.isFalse(objects(sim).some((o: any) => o._id === "wctrl" && o.user), "claimed the weaker room");
      return objects(sim).some((o: any) => o._id === "bctrl" && o.user);
    });
    const took = sim.gameTime - start;
    const trail = `after ${took} ticks, CLAIM parts ${JSON.stringify([...claimers.values()])}`;
    const planned = claimerFor(1300, { held: HELD, walk: 50, gainEt: claimGainEt(2) })!;
    assert.isTrue(done, `never claimed ${trail}`);
    assert.isTrue([...claimers.values()].every(n => n <= planned.body.claim), trail);
    assert.equal(claimers.size, planned.lives, trail);
    assert.isAtMost(took, planned.opensIn * 1.2, `planned ${planned.opensIn}, ${trail}`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });
});
