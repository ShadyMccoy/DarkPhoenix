/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

function setupRemoteWorld(
  botFile: string,
  level: number,
  extCount: number,
  endTime: number,
  extEnergy = 50,
  spawnCount = 1
) {
  const sim = new FastSim({ botFile, logConsole: false });
  const spawns = Array.from({ length: spawnCount }, (_, i) => ({
    type: "spawn",
    name: `Spawn${i + 1}`,
    x: 25 + i * 2,
    y: 25,
    energy: 300
  }));
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", _id: "home0", x: 35, y: 25 },
    ...spawns,
    { type: "storage", x: 25, y: 23, store: { energy: 50000 } },
    ...extensions(extCount, { level, energy: extEnergy })
  ]);
  sim.addRoom("W0N1", OPEN, [
    { type: "controller", _id: "remCtrl", x: 40, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime } },
    { type: "source", _id: "rem0", x: 42, y: 20 }
  ]);
  return sim;
}

describe("ops res-3c-cushion: reserver claim scaling (2C/3C/6C), 1500t cushion, and cap-skip in FastSim", function () {
  this.timeout(120000);
  const bot = opsBot("ops-res-3c-cushion");

  function spawnReserverAt(level: number, extCount: number, extEnergy: number, spawnCount: number) {
    const sim = setupRemoteWorld(bot.file, level, extCount, 100, extEnergy, spawnCount);
    let resCreep: any = null;
    assert.isTrue(
      runUntil(sim, 600, () => {
        for (const o of objects(sim)) {
          if (o.type === "spawn") o.store.energy = 300;
          if (o.type === "extension") o.store.energy = extEnergy;
        }
        resCreep = objects(sim).find(
          o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === "reserve:ctrl:remCtrl"
        );
        return Boolean(resCreep);
      }),
      `expected a reserve creep to spawn at RCL${level}`
    );
    assert.deepEqual(sim.errors, []);
    return {
      claims: resCreep.body.filter((p: any) => p.type === "claim").length,
      moves: resCreep.body.filter((p: any) => p.type === "move").length
    };
  }

  it("RCL6 (40 ext, budget 2300) stays at 2C2M", () => {
    const { claims, moves } = spawnReserverAt(6, 40, 50, 1);
    assert.equal(claims, 2, `expected 2 CLAIM parts at budget 2300, got ${claims}`);
    assert.equal(moves, 2, `expected 2 MOVE parts at budget 2300, got ${moves}`);
  });

  it("RCL7 (50 ext @ 100, 2 spawns, budget 5600) spawns a 3C3M reserver", () => {
    const { claims, moves } = spawnReserverAt(7, 50, 100, 2);
    assert.equal(claims, 3, `expected 3 CLAIM parts at budget 5600, got ${claims}`);
    assert.equal(moves, 3, `expected 3 MOVE parts at budget 5600, got ${moves}`);
  });

  it("RCL8 (60 ext @ 200, 3 spawns, budget 12900) spawns a 6C6M reserver", () => {
    const { claims, moves } = spawnReserverAt(8, 60, 200, 3);
    assert.equal(claims, 6, `expected 6 CLAIM parts at budget 12900, got ${claims}`);
    assert.equal(moves, 6, `expected 6 MOVE parts at budget 12900, got ${moves}`);
  });

  it("RCL8 (6C6M) does not spawn above 1500t cushion when remTicks + netGain > 5000", () => {
    const sim = setupRemoteWorld(bot.file, 8, 60, 3000, 200, 3);
    let spawnedRes = false;
    runFor(sim, 300, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 200;
      }
      if (
        objects(sim).some(
          o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === "reserve:ctrl:remCtrl"
        )
      ) {
        spawnedRes = true;
      }
    });
    assert.deepEqual(sim.errors, []);
    assert.isFalse(spawnedRes, "6C6M reserver spawned wastefully while remTicks ~2700-3000 (>1500t cushion & would clip 5000t cap)");
  });

  it("skips reserveController intents while own reservation is >= 4996 and holds >= 4995", () => {
    const sim = setupRemoteWorld(bot.file, 6, 40, 3400);
    const botUserId = sim.user._id;
    const ctrl = objects(sim).find(o => o.type === "controller" && o.room === "W0N1")!;
    ctrl.reservation = { user: botUserId, endTime: sim.gameTime + 3400 };
    sim.memoryData.creeps = {
      resAtCap: { job: "reserve:ctrl:remCtrl", opRoom: HOME, arrived: true }
    };
    sim.roomObjects.resAtCapObj = {
      _id: "resAtCapObj",
      type: "creep",
      name: "resAtCap",
      room: "W0N1",
      x: 39,
      y: 25,
      user: botUserId,
      hits: 600,
      hitsMax: 600,
      fatigue: 0,
      ageTime: sim.gameTime + 400,
      spawning: false,
      store: { energy: 0 },
      storeCapacity: 0,
      body: [
        { type: "claim", hits: 100 },
        { type: "claim", hits: 100 },
        { type: "claim", hits: 100 },
        { type: "move", hits: 100 },
        { type: "move", hits: 100 },
        { type: "move", hits: 100 }
      ]
    };

    // Let tick 1 emit the active reserve op into the plan, then jump reservation to 4999.
    sim.tick();
    const cInit = objects(sim).find(o => o.type === "controller" && o.room === "W0N1")!;
    cInit.reservation = { user: botUserId, endTime: sim.gameTime + 4999 };

    let reserveCalls = 0;
    let minRem = Infinity;
    runFor(sim, 30, () => {
      const c = objects(sim).find(o => o.type === "controller" && o.room === "W0N1")!;
      if (c.reservation) {
        minRem = Math.min(minRem, c.reservation.endTime - sim.gameTime);
      }
      const cr = sim.roomObjects.resAtCapObj;
      if (cr?.actionLog?.reserveController || cr?._actionLog?.reserveController) reserveCalls++;
    });

    assert.deepEqual(sim.errors, []);
    assert.isAtLeast(minRem, 4994, `reservation dropped too low: minRem=${minRem}`);
    assert.isAtLeast(reserveCalls, 5, `expected reserver to still top up below 4996, got ${reserveCalls}/30`);
    assert.isBelow(reserveCalls, 18, `expected cap-skip to cut reserveController calls below 18/30, got ${reserveCalls}/30`);
  });
});
