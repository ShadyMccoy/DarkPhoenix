/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, find, findAll, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const WORK_PARTS = 10;
const CARRY_PARTS = 4;
const MOVE_PARTS = 5;
const UPGRADER_BODY = [
  ...Array(WORK_PARTS).fill("work"),
  ...Array(CARRY_PARTS).fill("carry"),
  ...Array(MOVE_PARTS).fill("move")
];
const HAULER_BODY = [...Array(4).fill("carry"), ...Array(4).fill("move")];
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];
const UPGRADE_TICKS = 1400;

const BOOST_AND_UPGRADE_BOT = `module.exports.loop = () => {
  const cfg = Memory.boostCfg || {};
  const up = Game.creeps.upgrader;
  const hauler = Game.creeps.hauler;
  const room = Game.rooms.${ROOM};
  if (!room || !up) return;
  const ctrl = room.controller;
  const lab = cfg.labId ? Game.getObjectById(cfg.labId) : null;

  if (cfg.wantBoost && lab && !Memory.boostDone) {
    if (up.pos.isNearTo(lab)) {
      const rc = lab.boostCreep(up, cfg.bodyPartsCount);
      Memory.lastBoostRc = rc;
      Memory.boostDone = true;
    } else {
      up.moveTo(lab);
    }
    return;
  }

  if (up.pos.getRangeTo(ctrl) > 3) {
    up.moveTo(ctrl, { range: 3 });
  } else {
    up.upgradeController(ctrl);
  }

  if (hauler && room.storage) {
    if (hauler.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && hauler.store.getUsedCapacity(RESOURCE_ENERGY) < 100) {
      if (hauler.pos.isNearTo(room.storage)) {
        hauler.withdraw(room.storage, RESOURCE_ENERGY);
      } else {
        hauler.moveTo(room.storage);
      }
    } else if (hauler.pos.isNearTo(up)) {
      hauler.transfer(up, RESOURCE_ENERGY);
    } else {
      hauler.moveTo(up);
    }
  }
};`;

interface WorldOpts {
  boost?: boolean;
  labEnergy?: number;
  labGH?: number;
  terminalGH?: number;
  storageEnergy?: number;
  bodyPartsCount?: number;
  upgraderPos?: { x: number; y: number };
  upgraderEnergy?: number;
  upgraderBody?: string[];
  upgraderStoreCapacity?: number;
}

function makeWorld(opts: WorldOpts = {}) {
  const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
  const terminalStore: Record<string, number> = { energy: 5000 };
  if (opts.terminalGH) terminalStore.GH = opts.terminalGH;

  const labStores: Record<string, number>[] = LAB_OFFSETS.map((_, i) => {
    if (i !== 0) return {};
    const store: Record<string, number> = {};
    if (opts.labEnergy !== undefined) store.energy = opts.labEnergy;
    if (opts.labGH !== undefined && opts.labGH > 0) store.GH = opts.labGH;
    return store;
  });

  const upPos = opts.upgraderPos ?? { x: 32, y: 27 };
  const sim = new FastSim({ botCode: BOOST_AND_UPGRADE_BOT, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: opts.storageEnergy ?? 50000 },
    { type: "terminal", ...TERMINAL_POS, store: terminalStore },
    ...LAB_OFFSETS.map(([dx, dy], i) => ({ type: "lab", ...at(dx, dy), store: labStores[i] })),
    ...extensions(40, { energy: 50, level: 6 }),
    {
      type: "creep",
      name: "upgrader",
      x: upPos.x,
      y: upPos.y,
      body: opts.upgraderBody ?? UPGRADER_BODY,
      energy: opts.upgraderEnergy ?? 0
    },
    {
      type: "creep",
      name: "hauler",
      x: 25,
      y: 22,
      body: HAULER_BODY,
      energy: 0
    }
  ]);

  const labs = findAll(sim, "lab");
  const upgrader = findAll(sim, "creep").find(c => c.name === "upgrader")!;
  if (opts.upgraderStoreCapacity !== undefined) {
    upgrader.storeCapacity = opts.upgraderStoreCapacity;
  }

  sim.memoryData.boostCfg = {
    wantBoost: Boolean(opts.boost),
    labId: labs[0]._id,
    bodyPartsCount: opts.bodyPartsCount
  };

  return { sim, labs, upgrader };
}

function measureRun(opts: WorldOpts, ticks: number) {
  const { sim, labs, upgrader } = makeWorld(opts);
  const lab0 = labs[0];
  const initialLabGH = lab0.store.GH || 0;
  const initialLabEnergy = lab0.store.energy || 0;

  let cpGained = 0;
  let energySpentOnUpgrading = 0;
  let upgradeEvents = 0;

  runFor(sim, ticks, () => {
    const events: any[] = sim.eventLogs?.[ROOM] || [];
    for (const ev of events) {
      if (ev.event === C.EVENT_UPGRADE_CONTROLLER) {
        cpGained += ev.data.amount;
        energySpentOnUpgrading += ev.data.energySpent;
        upgradeEvents++;
      }
    }
  });

  const boostedWorkParts = upgrader.body.filter((p: any) => p.type === "work" && p.boost === "GH").length;
  const ghConsumed = initialLabGH - (lab0.store.GH || 0);
  const labEnergyConsumed = initialLabEnergy - (lab0.store.energy || 0);
  const grossCpPerEnergy = energySpentOnUpgrading > 0 ? cpGained / energySpentOnUpgrading : 0;
  const netCpPerEnergy =
    energySpentOnUpgrading + labEnergyConsumed > 0 ? cpGained / (energySpentOnUpgrading + labEnergyConsumed) : 0;

  return {
    sim,
    lab0,
    upgrader,
    cpGained,
    energySpentOnUpgrading,
    upgradeEvents,
    boostedWorkParts,
    ghConsumed,
    labEnergyConsumed,
    grossCpPerEnergy,
    netCpPerEnergy,
    lastBoostRc: sim.memoryData.lastBoostRc as number | undefined
  };
}

describe("gym: lab GH boost physics & depletion (MIN-BOOST PR1)", function () {
  this.timeout(15000);

  it("GH boost yields 1.5x gross CP/energy, depletes lab cleanly, and logs net baseline vs unboosted control", () => {
    const control = measureRun({ boost: false, upgraderEnergy: CARRY_PARTS * C.CARRY_CAPACITY }, UPGRADE_TICKS);
    const boosted = measureRun(
      {
        boost: true,
        labEnergy: WORK_PARTS * C.LAB_BOOST_ENERGY,
        labGH: WORK_PARTS * C.LAB_BOOST_MINERAL,
        terminalGH: 3000,
        upgraderEnergy: CARRY_PARTS * C.CARRY_CAPACITY
      },
      UPGRADE_TICKS
    );

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(boosted.sim.errors.length, 0, boosted.sim.errors[0]);
    assert.equal(boosted.lastBoostRc, C.OK);
    assert.equal(boosted.boostedWorkParts, WORK_PARTS);

    assert.isAbove(control.energySpentOnUpgrading, 10000);
    assert.isAbove(boosted.energySpentOnUpgrading, 10000);
    assert.closeTo(control.grossCpPerEnergy, 1.0, 0.001);
    assert.isAtLeast(boosted.grossCpPerEnergy, 1.49);
    assert.closeTo(boosted.grossCpPerEnergy, 1.5, 0.001);

    assert.equal(boosted.ghConsumed, WORK_PARTS * C.LAB_BOOST_MINERAL);
    assert.equal(boosted.labEnergyConsumed, WORK_PARTS * C.LAB_BOOST_ENERGY);
    assert.equal(boosted.lab0.store.GH || 0, 0);
    assert.equal(boosted.lab0.store.energy || 0, 0);
    assert.isNull(boosted.lab0.storeCapacityResource.GH);
    assert.equal(boosted.lab0.storeCapacity, C.LAB_ENERGY_CAPACITY + C.LAB_MINERAL_CAPACITY);

    const expectedCap = CARRY_PARTS * C.CARRY_CAPACITY;
    assert.equal(boosted.upgrader.storeCapacity, expectedCap);

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost] control: cp=${control.cpGained} e=${control.energySpentOnUpgrading} events=${
        control.upgradeEvents
      } cp/e=${control.grossCpPerEnergy.toFixed(4)} | ` +
        `boosted(GH, ${WORK_PARTS}W): cp=${boosted.cpGained} e=${boosted.energySpentOnUpgrading} labE=${
          boosted.labEnergyConsumed
        } gh=${boosted.ghConsumed} events=${boosted.upgradeEvents} gross=${boosted.grossCpPerEnergy.toFixed(
          4
        )} net=${boosted.netCpPerEnergy.toFixed(4)}`
    );
  });

  it("resets lab store.getUsedCapacity/getFreeCapacity and runs _recalc-body storeCapacity recalc on full depletion", () => {
    const inspectBot = `module.exports.loop = () => {
      const up = Game.creeps.upgrader;
      const lab = Game.getObjectById(Memory.labId);
      if (!Memory.ran) {
        Memory.ran = true;
        Memory.beforeCap = up.store.getCapacity();
        Memory.rc = lab.boostCreep(up);
      } else if (!Memory.after) {
        Memory.after = {
          ghUsed: lab.store.getUsedCapacity("GH"),
          ghFree: lab.store.getFreeCapacity("GH"),
          ohFree: lab.store.getFreeCapacity("OH"),
          energyUsed: lab.store.getUsedCapacity("energy"),
          energyFree: lab.store.getFreeCapacity("energy"),
          mineralType: lab.mineralType,
          mineralAmount: lab.mineralAmount,
          creepCap: up.store.getCapacity(),
          boostedWork: up.body.filter(p => p.type === WORK && p.boost === "GH").length
        };
      }
    };`;

    const sim = new FastSim({ botCode: inspectBot, logConsole: false });
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 20000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 5000, GH: 3000 } },
      ...LAB_OFFSETS.map(([dx, dy], i) => ({
        type: "lab",
        ...at(dx, dy),
        store: i === 0 ? { energy: WORK_PARTS * C.LAB_BOOST_ENERGY, GH: WORK_PARTS * C.LAB_BOOST_MINERAL } : {}
      })),
      ...extensions(40, { energy: 50, level: 6 }),
      { type: "creep", name: "upgrader", x: 32, y: 27, body: UPGRADER_BODY, energy: 0 }
    ]);

    const lab0 = findAll(sim, "lab")[0];
    const upgrader = find(sim, "creep")!;
    // Poison storeCapacity to prove _recalc-body recalculates it during boostCreep.
    upgrader.storeCapacity = 9999;
    sim.memoryData.labId = lab0._id;

    runFor(sim, 2);

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(sim.memoryData.beforeCap, 9999);
    assert.equal(sim.memoryData.rc, C.OK);
    assert.deepEqual(sim.memoryData.after, {
      ghUsed: 0,
      ghFree: C.LAB_MINERAL_CAPACITY,
      ohFree: C.LAB_MINERAL_CAPACITY,
      energyUsed: 0,
      energyFree: C.LAB_ENERGY_CAPACITY,
      mineralType: undefined,
      mineralAmount: 0,
      creepCap: CARRY_PARTS * C.CARRY_CAPACITY,
      boostedWork: WORK_PARTS
    });
    assert.isNull(lab0.storeCapacityResource.GH);
    assert.equal(lab0.storeCapacity, C.LAB_ENERGY_CAPACITY + C.LAB_MINERAL_CAPACITY);
    assert.equal(upgrader.storeCapacity, CARRY_PARTS * C.CARRY_CAPACITY);
  });

  it("matches @screeps/engine rejection and partial-boost behavior when energy or GH is short", () => {
    // Below single-part minimum (< 20 energy or < 30 GH): rejected with ERR_NOT_ENOUGH_RESOURCES.
    const lowEnergy = measureRun(
      {
        boost: true,
        labEnergy: C.LAB_BOOST_ENERGY - 1,
        labGH: WORK_PARTS * C.LAB_BOOST_MINERAL
      },
      1
    );
    assert.equal(lowEnergy.sim.errors.length, 0, lowEnergy.sim.errors[0]);
    assert.equal(lowEnergy.lastBoostRc, C.ERR_NOT_ENOUGH_RESOURCES);
    assert.equal(lowEnergy.boostedWorkParts, 0);
    assert.equal(lowEnergy.ghConsumed, 0);

    const lowGH = measureRun(
      {
        boost: true,
        labEnergy: WORK_PARTS * C.LAB_BOOST_ENERGY,
        labGH: C.LAB_BOOST_MINERAL - 1
      },
      1
    );
    assert.equal(lowGH.sim.errors.length, 0, lowGH.sim.errors[0]);
    assert.equal(lowGH.lastBoostRc, C.ERR_NOT_ENOUGH_RESOURCES);
    assert.equal(lowGH.boostedWorkParts, 0);
    assert.equal(lowGH.labEnergyConsumed, 0);

    // Between 1 part and full body: engine returns OK and partially boosts from the back of the body.
    const partialParts = 4;
    const partialEnergy = measureRun(
      {
        boost: true,
        labEnergy: partialParts * C.LAB_BOOST_ENERGY,
        labGH: WORK_PARTS * C.LAB_BOOST_MINERAL
      },
      1
    );
    assert.equal(partialEnergy.sim.errors.length, 0, partialEnergy.sim.errors[0]);
    assert.equal(partialEnergy.lastBoostRc, C.OK);
    assert.equal(partialEnergy.boostedWorkParts, partialParts);
    assert.equal(partialEnergy.ghConsumed, partialParts * C.LAB_BOOST_MINERAL);
    assert.equal(partialEnergy.labEnergyConsumed, partialParts * C.LAB_BOOST_ENERGY);

    const partialGH = measureRun(
      {
        boost: true,
        labEnergy: WORK_PARTS * C.LAB_BOOST_ENERGY,
        labGH: partialParts * C.LAB_BOOST_MINERAL,
        bodyPartsCount: WORK_PARTS
      },
      1
    );
    assert.equal(partialGH.sim.errors.length, 0, partialGH.sim.errors[0]);
    assert.equal(partialGH.lastBoostRc, C.OK);
    assert.equal(partialGH.boostedWorkParts, partialParts);
    assert.equal(partialGH.ghConsumed, partialParts * C.LAB_BOOST_MINERAL);
    assert.equal(partialGH.lab0.store.GH || 0, 0);
    assert.isNull(partialGH.lab0.storeCapacityResource.GH);

    // Requesting more parts than exist returns ERR_NOT_FOUND.
    const tooMany = measureRun(
      {
        boost: true,
        labEnergy: WORK_PARTS * C.LAB_BOOST_ENERGY,
        labGH: WORK_PARTS * C.LAB_BOOST_MINERAL,
        bodyPartsCount: WORK_PARTS + 1
      },
      1
    );
    assert.equal(tooMany.sim.errors.length, 0, tooMany.sim.errors[0]);
    assert.equal(tooMany.lastBoostRc, C.ERR_NOT_FOUND);
    assert.equal(tooMany.boostedWorkParts, 0);
  });

  it("documents the Math.floor quirk on odd GH-boosted WORK counts", () => {
    const oddWork = 9;
    const oddRun = measureRun(
      {
        boost: true,
        upgraderBody: [
          ...Array(oddWork).fill("work"),
          ...Array(CARRY_PARTS).fill("carry"),
          ...Array(MOVE_PARTS).fill("move")
        ],
        upgraderPos: { x: 32, y: 27 },
        upgraderEnergy: CARRY_PARTS * C.CARRY_CAPACITY,
        labEnergy: oddWork * C.LAB_BOOST_ENERGY,
        labGH: oddWork * C.LAB_BOOST_MINERAL
      },
      50
    );
    assert.equal(oddRun.sim.errors.length, 0, oddRun.sim.errors[0]);
    assert.equal(oddRun.boostedWorkParts, oddWork);
    assert.isAbove(oddRun.upgradeEvents, 0);
    // Math.floor(9 + 9 * 0.5) = 13 CP per 9 energy (1.4444x, losing 0.5 CP/tick).
    assert.closeTo(oddRun.grossCpPerEnergy, 13 / 9, 0.001);
  });
});

describe("gym: end-to-end real opsBot GH upgrader boosting (MIN-BOOST PR2b-wire)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-boost-e2e");

  function runBotScenario(terminalGH: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const terminalStore: Record<string, number> = { energy: 5000 };
    if (terminalGH > 0) terminalStore.GH = terminalGH;
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: terminalStore },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);

    let cpGained = 0;
    let energySpent = 0;
    let events = 0;
    let boostedCp = 0;
    let boostedEnergy = 0;
    let boostedEvents = 0;
    let firstBoostTick: number | null = null;
    let ghLeft = terminalGH;
    let lastBoostTick = 0;
    let labsEmptyAt = 0;
    const totalGH = (s: any): number => objects(s).reduce((sum, o) => sum + (o.store?.GH || 0), 0);

    const startGH = totalGH(sim);
    runFor(sim, ticks, tick => {
      if (firstBoostTick === null && terminalGH > 0 && totalGH(sim) < startGH) {
        firstBoostTick = tick;
      }
      const gh = totalGH(sim);
      if (gh < ghLeft) lastBoostTick = tick;
      ghLeft = gh;
      if (!findAll(sim, "lab").some(l => l.store.GH || l.store.energy)) labsEmptyAt = tick;
      const logs: any[] = sim.eventLogs?.[ROOM] || [];
      for (const ev of logs) {
        if (ev.event === C.EVENT_UPGRADE_CONTROLLER) {
          cpGained += ev.data.amount;
          energySpent += ev.data.energySpent;
          events++;
          if (firstBoostTick !== null) {
            boostedCp += ev.data.amount;
            boostedEnergy += ev.data.energySpent;
            boostedEvents++;
          }
        }
      }
    });

    const endGH = totalGH(sim);
    return {
      sim,
      cpGained,
      energySpent,
      events,
      cpPerEnergy: energySpent > 0 ? cpGained / energySpent : 0,
      boostedCp,
      boostedEnergy,
      boostedEvents,
      boostedCpPerEnergy: boostedEnergy > 0 ? boostedCp / boostedEnergy : 0,
      firstBoostTick,
      ghConsumed: startGH - endGH,
      lastBoostTick,
      labsEmptyAt
    };
  }

  it("boosts RCL6 upgrader with pre-stocked GH and achieves >= +40% CP/energy without stalling", () => {
    const TICKS = 2200;
    const control = runBotScenario(0, TICKS);
    const boosted = runBotScenario(3000, TICKS);

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(boosted.sim.errors.length, 0, boosted.sim.errors[0]);
    assert.isAbove(control.energySpent, 5000, "control upgraded too little");
    assert.isAbove(boosted.boostedEnergy, 5000, "boosted upgraded too little after boosting");
    assert.isAtLeast(boosted.ghConsumed, 300, "expected GH to be consumed by boostCreep");
    assert.isNotNull(boosted.firstBoostTick);
    assert.isAtLeast(boosted.boostedCpPerEnergy, control.cpPerEnergy * 1.4);
    assert.isAtLeast(boosted.labsEmptyAt, boosted.lastBoostTick, "GH or energy left in the labs after the last boost");

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-e2e] control: cp=${control.cpGained} e=${control.energySpent} cp/e=${control.cpPerEnergy.toFixed(
        4
      )} | ` +
        `boosted: firstBoostTick=${boosted.firstBoostTick} gh=${boosted.ghConsumed} full=${boosted.cpPerEnergy.toFixed(
          4
        )} ` +
        `postBoost=${boosted.boostedCpPerEnergy.toFixed(4)} (cp=${boosted.boostedCp} e=${boosted.boostedEnergy}) ` +
        `gain=+${((boosted.boostedCpPerEnergy / control.cpPerEnergy - 1) * 100).toFixed(1)}% lastBoost=${
          boosted.lastBoostTick
        } labsEmpty=${boosted.labsEmptyAt}`
    );
  });
});
