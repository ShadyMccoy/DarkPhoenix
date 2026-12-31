/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { extensions, findAll, objects, opsBot, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const ROOM_A = "W0N0";
const ROOM_B = "W1N0";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

function terrainWithDoor(side: "west" | "east"): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      const isDoor = y >= 20 && y <= 30 && (side === "west" ? x === 0 : x === 49);
      if (isDoor) return ".";
      return x % 49 === 0 || y % 49 === 0 ? "#" : ".";
    }).join("")
  );
}

describe("gym: donor RCL6 lab room boosts GH upgrader and lends it to RCL5 room (BOOST-LEND)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-boost-lend");

  function runScenario(donorGH: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const donorTermStore: Record<string, number> = { energy: 10000 };
    if (donorGH > 0) donorTermStore.GH = donorGH;

    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, terrainWithDoor("west"), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: donorTermStore },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ROOM_B, terrainWithDoor("east"), [
      { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 30000 },
      { type: "container", x: 25, y: 12, energy: 1000 },
      ...extensions(30, { energy: 50, level: 5 })
    ]);

    let firstLentSpawnTick: number | null = null;
    let firstLentBoostTick: number | null = null;
    let firstLentArrivalTick: number | null = null;
    let boostedLentCount = 0;
    let lentWorkParts = 0;
    const seenBoosted = new Set<string>();
    const seenArrived = new Set<string>();

    let cpGainedA = 0;
    let energySpentA = 0;
    let cpGainedB = 0;
    let energySpentB = 0;
    let postArrivalCpB = 0;
    let postArrivalEnergyB = 0;
    let lentCpB = 0;
    let lentEnergyB = 0;

    runFor(sim, ticks, tick => {
      const memCreeps = sim.memoryData?.creeps ?? {};
      const byId = new Map<string, any>();
      for (const c of objects(sim)) {
        if (c.type !== "creep") continue;
        byId.set(String(c._id), c);
        const m = memCreeps[c.name];
        if (!m || m.lendTo !== ROOM_B) continue;
        if (firstLentSpawnTick === null) firstLentSpawnTick = tick;
        const hasBoost = Array.isArray(c.body) && c.body.some((p: any) => p.type === "work" && p.boost === "GH");
        if (hasBoost && !seenBoosted.has(c.name)) {
          seenBoosted.add(c.name);
          boostedLentCount++;
          lentWorkParts = Math.max(
            lentWorkParts,
            c.body.filter((p: any) => p.type === "work").length
          );
          if (firstLentBoostTick === null) firstLentBoostTick = tick;
        }
        if (
          hasBoost &&
          c.room === ROOM_B &&
          !c.spawning &&
          Math.max(Math.abs(c.x - 25), Math.abs(c.y - 10)) <= 4 &&
          !seenArrived.has(c.name)
        ) {
          seenArrived.add(c.name);
          if (firstLentArrivalTick === null) firstLentArrivalTick = tick;
        }
      }

      for (const ev of sim.eventLogs?.[ROOM_A] || []) {
        if (ev.event === C.EVENT_UPGRADE_CONTROLLER) {
          cpGainedA += ev.data.amount;
          energySpentA += ev.data.energySpent;
        }
      }
      for (const ev of sim.eventLogs?.[ROOM_B] || []) {
        if (ev.event === C.EVENT_UPGRADE_CONTROLLER) {
          cpGainedB += ev.data.amount;
          energySpentB += ev.data.energySpent;
          if (firstLentArrivalTick !== null) {
            postArrivalCpB += ev.data.amount;
            postArrivalEnergyB += ev.data.energySpent;
          }
          const actor = byId.get(String(ev.objectId));
          const isLentActor = Boolean(actor && memCreeps[actor.name]?.lendTo === ROOM_B);
          if (isLentActor) {
            lentCpB += ev.data.amount;
            lentEnergyB += ev.data.energySpent;
          }
        }
      }
    });

    const labsA = findAll(sim, "lab").filter((l: any) => l.room === ROOM_A);
    return {
      sim,
      firstLentSpawnTick,
      firstLentBoostTick,
      firstLentArrivalTick,
      boostedLentCount,
      lentWorkParts,
      cpGainedA,
      energySpentA,
      cpGainedB,
      energySpentB,
      cpPerEnergyB: energySpentB > 0 ? cpGainedB / energySpentB : 0,
      postArrivalCpB,
      postArrivalEnergyB,
      postArrivalCpPerEnergyB: postArrivalEnergyB > 0 ? postArrivalCpB / postArrivalEnergyB : 0,
      lentCpB,
      lentEnergyB,
      lentCpPerEnergyB: lentEnergyB > 0 ? lentCpB / lentEnergyB : 0,
      labCountA: labsA.length
    };
  }

  it("Room A lends a boosted even-WORK GH upgrader to Room B with lent CP/energy >= 1.45 and higher post-arrival CP/energy, 0 errors", () => {
    const TICKS = 1800;
    const control = runScenario(0, TICKS);
    const lent = runScenario(3000, TICKS);

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-lend] control: cpA=${control.cpGainedA} eA=${control.energySpentA} cpB=${control.cpGainedB} eB=${
        control.energySpentB
      } cp/eB=${control.cpPerEnergyB.toFixed(4)} | ` +
        `lent: spawnTick=${lent.firstLentSpawnTick} boostTick=${lent.firstLentBoostTick} arrTick=${
          lent.firstLentArrivalTick
        } count=${lent.boostedLentCount} work=${lent.lentWorkParts} cpA=${lent.cpGainedA} eA=${
          lent.energySpentA
        } postCpB=${lent.postArrivalCpB} postEB=${lent.postArrivalEnergyB} postCp/eB=${lent.postArrivalCpPerEnergyB.toFixed(
          4
        )} lentCp=${lent.lentCpB} lentE=${lent.lentEnergyB} lentCp/e=${lent.lentCpPerEnergyB.toFixed(4)}`
    );

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(lent.sim.errors.length, 0, lent.sim.errors[0]);
    assert.equal(control.boostedLentCount, 0, "control without GH must not lend boosted upgraders");
    assert.isAtLeast(lent.boostedLentCount, 1, "Room A must boost and lend >= 1 GH upgrader to Room B");
    assert.strictEqual(lent.lentWorkParts % 2, 0, "GH lent upgrader must have even WORK parts");
    assert.isNotNull(lent.firstLentArrivalTick, "boosted lent upgrader must arrive in Room B");
    assert.isAbove(lent.energySpentA, 5000, "Donor A must not stall");
    assert.isAbove(lent.postArrivalEnergyB, 3000, "Room B must keep upgrading after lent arrival");
    assert.isAbove(lent.lentCpB, 1000, "boosted lent upgrader must perform substantial upgrading in Room B");
    assert.isAtLeast(lent.lentCpPerEnergyB, 1.45, "boosted GH upgrader itself must upgrade >= 1.45 CP per energy");
    assert.isAbove(lent.cpPerEnergyB, control.cpPerEnergyB, "CP/energy must exceed unboosted control");
    assert.isAtLeast(
      lent.postArrivalCpPerEnergyB,
      control.cpPerEnergyB * 1.1,
      `expected post-arrival CP/e >= 1.10x control (${control.cpPerEnergyB.toFixed(4)})`
    );
  });
});

describe("gym: donor RCL6 lab room boosts LH builder and lends it to RCL5 room (BOOST-LEND-BUILDERS)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-boost-lend-builders");

  function runScenario(donorLH: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const donorTermStore: Record<string, number> = { energy: 10000 };
    if (donorLH > 0) donorTermStore.LH = donorLH;

    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, terrainWithDoor("west"), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: donorTermStore },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ROOM_B, terrainWithDoor("east"), [
      { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "container", x: 25, y: 21, energy: 2000 },
      { type: "container", x: 25, y: 12, energy: 1000 },
      { type: "constructionSite", structureType: "storage", x: 25, y: 23, progress: 0, progressTotal: 30000 },
      ...extensions(30, { energy: 50, level: 5 })
    ]);

    let firstLentSpawnTick: number | null = null;
    let firstLentBoostTick: number | null = null;
    let firstLentArrivalTick: number | null = null;
    let finishTick: number | null = null;
    let boostedLentCount = 0;
    let lentWorkParts = 0;
    const seenBoosted = new Set<string>();
    const seenArrived = new Set<string>();
    const prevEnergy = new Map<string, number>();

    let builtB = 0;
    let buildEnergyB = 0;
    let postArrivalBuiltB = 0;
    let postArrivalEnergyB = 0;
    let lentBuiltB = 0;
    let lentEnergyB = 0;

    runFor(sim, ticks, tick => {
      const memCreeps = sim.memoryData?.creeps ?? {};
      const byId = new Map<string, any>();
      for (const c of objects(sim)) {
        if (c.type !== "creep") continue;
        byId.set(String(c._id), c);
        const m = memCreeps[c.name];
        if (!m || m.lendTo !== ROOM_B || m.lendKind !== "build") continue;
        if (firstLentSpawnTick === null) firstLentSpawnTick = tick;
        const hasBoost = Array.isArray(c.body) && c.body.some((p: any) => p.type === "work" && p.boost === "LH");
        if (hasBoost && !seenBoosted.has(c.name)) {
          seenBoosted.add(c.name);
          boostedLentCount++;
          lentWorkParts = Math.max(
            lentWorkParts,
            c.body.filter((p: any) => p.type === "work").length
          );
          if (firstLentBoostTick === null) firstLentBoostTick = tick;
        }
        if (hasBoost && c.room === ROOM_B && !c.spawning && !seenArrived.has(c.name)) {
          seenArrived.add(c.name);
          if (firstLentArrivalTick === null) firstLentArrivalTick = tick;
        }
      }

      for (const ev of sim.eventLogs?.[ROOM_B] || []) {
        if (ev.event === C.EVENT_BUILD) {
          const amt = ev.data.amount || 0;
          const actor = byId.get(String(ev.objectId));
          const isLentActor = Boolean(
            actor && memCreeps[actor.name]?.lendTo === ROOM_B && memCreeps[actor.name]?.lendKind === "build"
          );
          const energyNow = actor?.store?.energy ?? actor?.energy ?? 0;
          const energyPrev = prevEnergy.get(String(ev.objectId));
          const inferred =
            typeof ev.data.energySpent === "number"
              ? ev.data.energySpent
              : energyPrev !== undefined && energyPrev > energyNow
              ? energyPrev - energyNow
              : amt /
                (actor && Array.isArray(actor.body) && actor.body.some((p: any) => p.type === "work" && p.boost === "LH")
                  ? 1.5
                  : 1);
          builtB += amt;
          buildEnergyB += inferred;
          if (firstLentArrivalTick !== null) {
            postArrivalBuiltB += amt;
            postArrivalEnergyB += inferred;
          }
          if (isLentActor) {
            lentBuiltB += amt;
            lentEnergyB += inferred;
          }
        }
      }

      prevEnergy.clear();
      for (const [id, c] of byId) prevEnergy.set(id, c.store?.energy ?? c.energy ?? 0);

      if (finishTick === null) {
        const hasStorage = objects(sim).some((o: any) => o.room === ROOM_B && o.type === "storage");
        if (hasStorage) finishTick = tick;
      }
    });

    return {
      sim,
      firstLentSpawnTick,
      firstLentBoostTick,
      firstLentArrivalTick,
      finishTick,
      boostedLentCount,
      lentWorkParts,
      builtB,
      buildEnergyB,
      builtPerEnergyB: buildEnergyB > 0 ? builtB / buildEnergyB : 0,
      postArrivalBuiltB,
      postArrivalEnergyB,
      postArrivalBuiltPerEnergyB: postArrivalEnergyB > 0 ? postArrivalBuiltB / postArrivalEnergyB : 0,
      lentBuiltB,
      lentEnergyB,
      lentBuiltPerEnergyB: lentEnergyB > 0 ? lentBuiltB / lentEnergyB : 0
    };
  }

  it("Room A lends a boosted LH builder to Room B, finishing the 30k storage site faster with higher built/energy and 0 errors", () => {
    const TICKS = 2400;
    const control = runScenario(0, TICKS);
    const lent = runScenario(3000, TICKS);

    // eslint-disable-next-line no-console
    console.log(
      `[ops-boost-lend-builders] control: finish=${control.finishTick} builtB=${control.builtB} eB=${
        control.buildEnergyB
      } built/eB=${control.builtPerEnergyB.toFixed(4)} | ` +
        `lent: spawnTick=${lent.firstLentSpawnTick} boostTick=${lent.firstLentBoostTick} arrTick=${
          lent.firstLentArrivalTick
        } finish=${lent.finishTick} count=${lent.boostedLentCount} work=${lent.lentWorkParts} builtB=${
          lent.builtB
        } eB=${lent.buildEnergyB} built/eB=${lent.builtPerEnergyB.toFixed(
          4
        )} postBuilt/eB=${lent.postArrivalBuiltPerEnergyB.toFixed(4)} lentBuilt=${lent.lentBuiltB} lentE=${
          lent.lentEnergyB
        } lentBuilt/e=${lent.lentBuiltPerEnergyB.toFixed(4)}`
    );

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(lent.sim.errors.length, 0, lent.sim.errors[0]);
    assert.equal(control.boostedLentCount, 0, "control without LH must not lend boosted builders");
    assert.isAtLeast(lent.boostedLentCount, 1, "Room A must boost and lend >= 1 LH builder to Room B");
    assert.isNotNull(lent.firstLentArrivalTick, "boosted lent builder must arrive in Room B");
    assert.isNotNull(lent.finishTick, "boosted lent builder must finish the storage site");
    assert.isAbove(lent.lentBuiltB, 1000, "boosted lent builder must perform substantial building on the site");
    assert.isAtLeast(lent.lentBuiltPerEnergyB, 1.45, "boosted LH builder itself must build >= 1.45 per energy");
    assert.isAbove(lent.builtPerEnergyB, control.builtPerEnergyB, "built/energy must exceed unboosted control");
    assert.isAtLeast(
      lent.postArrivalBuiltPerEnergyB,
      control.builtPerEnergyB * 1.1,
      `expected post-arrival built/e >= 1.10x control (${control.builtPerEnergyB.toFixed(4)})`
    );
    if (control.finishTick !== null) {
      assert.isBelow(lent.finishTick!, control.finishTick, "lent LH builder must finish major site faster than control");
    }
  });
});
