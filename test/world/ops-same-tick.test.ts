/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, rangeTo } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "carry", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];

function makeSwampTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (x % 49 === 0 || y % 49 === 0) return "#";
      if (x >= 19 && x <= 31 && y >= 17 && y <= 33) return "~";
      return ".";
    }).join("")
  );
}

const SWAMP_TERRAIN = makeSwampTerrain();
const isSwamp = (terrain: string[], x: number, y: number): boolean => terrain[y]?.[x] === "~";

function detourRoad(): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [
    { x: 16, y: 25 },
    { x: 17, y: 25 },
    { x: 18, y: 25 }
  ];
  for (let y = 24; y >= 16; y--) pts.push({ x: 18, y });
  for (let x = 19; x <= 32; x++) pts.push({ x, y: 16 });
  for (let y = 17; y <= 25; y++) pts.push({ x: 32, y });
  return pts;
}

function straightRoad(x0: number, x1: number, y: number): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  for (let x = x0; x <= x1; x++) pts.push({ x, y });
  return pts;
}

const findCreep = (sim: any, name: string): SimObject | undefined =>
  objects(sim).find(o => o.type === "creep" && o.name === name);

describe("ops same-tick intent pipelining", function () {
  this.timeout(120000);
  const bot = opsBot("ops-same-tick");

  it("keeps 2C:1M loaded-on-pickup haulers on roads around swamp with zero fatigue", () => {
    const roads = detourRoad();
    const roadKeys = new Set(roads.map(r => `${r.x},${r.y}`));
    const body = [...Array(8).fill("carry"), ...Array(4).fill("move")];
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, SWAMP_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: 34, y: 25 },
      { type: "container", _id: "c0", x: 33, y: 25, energy: 1500, freezeDecay: true },
      { type: "spawn", name: "Spawn1", x: 15, y: 23, energy: 300 },
      { type: "storage", _id: "st0", x: 15, y: 25, energy: 0 },
      { type: "creep", name: "m1", body: MINER, x: 33, y: 25 },
      { type: "creep", name: "h1", body, x: 32, y: 25, energy: 0 },
      ...roads.map(r => ({ type: "road", ...r }))
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h1: { job: "roadHaul:src:s0->spawn:W0N0", opRoom: ROOM, arrived: true, d: false }
    };

    const keepFed = (): void => {
      const box = sim.roomObjects.c0;
      if (box?.store) box.store.energy = 1500;
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "creep" && o.name !== "m1" && o.name !== "h1") delete sim.roomObjects[id];
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
      }
      sim.memoryData.creeps.h1 = {
        ...(sim.memoryData.creeps.h1 ?? {}),
        job: "roadHaul:src:s0->spawn:W0N0",
        opRoom: ROOM,
        arrived: true
      };
    };

    keepFed();
    sim.tick();
    const afterPickup = findCreep(sim, "h1")!;
    assert.equal(afterPickup.store?.energy, 400, "h1 should withdraw 400e on tick 1");
    assert.notEqual(
      `${afterPickup.x},${afterPickup.y}`,
      "32,25",
      "h1 should move on the same tick as withdraw"
    );
    assert.isFalse(
      isSwamp(SWAMP_TERRAIN, afterPickup.x, afterPickup.y),
      `h1 stepped into swamp (${afterPickup.x},${afterPickup.y}) on load+move tick`
    );
    assert.isTrue(
      roadKeys.has(`${afterPickup.x},${afterPickup.y}`),
      `h1 left road onto (${afterPickup.x},${afterPickup.y}) on load+move tick`
    );
    assert.equal(afterPickup.fatigue, 0, "loaded 2C:1M accrued fatigue on load+move tick");

    let loadedSwampSteps = 0;
    let emptySwampSteps = 0;
    let fatigueTicks = 0;
    let movedOnTransfer = false;
    let deliveries = 0;
    let prevEnergy = afterPickup.store?.energy ?? 0;
    let prevPos = `${afterPickup.x},${afterPickup.y}`;

    for (let t = 2; t <= 120; t++) {
      keepFed();
      sim.tick();
      const h = findCreep(sim, "h1")!;
      const curEnergy = h.store?.energy ?? 0;
      const curPos = `${h.x},${h.y}`;
      if (prevEnergy > 0 && curEnergy === 0) {
        deliveries++;
        if (curPos !== prevPos) movedOnTransfer = true;
      }
      if (curEnergy > 0 && isSwamp(SWAMP_TERRAIN, h.x, h.y)) loadedSwampSteps++;
      if (curEnergy === 0 && isSwamp(SWAMP_TERRAIN, h.x, h.y)) emptySwampSteps++;
      if (h.fatigue > 0) fatigueTicks++;
      prevEnergy = curEnergy;
      prevPos = curPos;
    }

    assert.equal(loadedSwampSteps, 0, `loaded 2C:1M stepped into swamp ${loadedSwampSteps} times`);
    assert.equal(fatigueTicks, 0, `2C:1M accrued fatigue on ${fatigueTicks} ticks`);
    assert.isTrue(movedOnTransfer, "h1 should step toward pickup on the same tick as transfer");
    assert.isAtLeast(emptySwampSteps, 10, "empty 2C:1M should take the swamp shortcut on return");
    assert.isAtLeast(deliveries, 2, "h1 should complete multiple deliveries");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("achieves 2d round-trip cycle parity in runHauling and pipelines multi-refill transfer+move", () => {
    const d = 16;
    const roads = straightRoad(16, 32, 25);
    const body = [...Array(8).fill("carry"), ...Array(4).fill("move")];
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: 34, y: 25 },
      { type: "container", _id: "c0", x: 33, y: 25, energy: 1500, freezeDecay: true },
      { type: "spawn", name: "Spawn1", x: 15, y: 23, energy: 300 },
      { type: "storage", _id: "st0", x: 15, y: 25, energy: 0 },
      { type: "creep", name: "m1", body: MINER, x: 33, y: 25 },
      { type: "creep", name: "h1", body, x: 32, y: 25, energy: 0 },
      ...roads.map(r => ({ type: "road", ...r }))
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h1: { job: "roadHaul:src:s0->spawn:W0N0", opRoom: ROOM, arrived: true, d: false }
    };

    const deliveryTicks: number[] = [];
    let prevEnergy = 0;
    for (let t = 1; t <= 200; t++) {
      sim.roomObjects.c0.store.energy = 1500;
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "creep" && o.name !== "m1" && o.name !== "h1") delete sim.roomObjects[id];
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
      }
      sim.memoryData.creeps.h1 = {
        ...(sim.memoryData.creeps.h1 ?? {}),
        job: "roadHaul:src:s0->spawn:W0N0",
        opRoom: ROOM,
        arrived: true
      };
      sim.tick();
      const curEnergy = findCreep(sim, "h1")!.store?.energy ?? 0;
      if (prevEnergy > 0 && curEnergy === 0) {
        deliveryTicks.push(t);
      }
      prevEnergy = curEnergy;
    }

    assert.isAtLeast(deliveryTicks.length, 5, `expected >=5 deliveries in 200t, got ${deliveryTicks.length}`);
    const cycles = deliveryTicks.slice(1).map((t, i) => t - deliveryTicks[i]);
    for (const c of cycles) {
      assert.equal(c, 2 * d, `expected exact 2*d=${2 * d} tick cycle, got cycles=${JSON.stringify(cycles)}`);
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);

    const multi = new FastSim({ botFile: bot.file, logConsole: false });
    multi.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: 34, y: 25 },
      { type: "spawn", name: "Spawn1", x: 18, y: 22, energy: 300 },
      { type: "extension", _id: "e1", x: 17, y: 25, level: 4, energy: 0 },
      { type: "extension", _id: "e2", x: 21, y: 25, level: 4, energy: 0 },
      { type: "creep", name: "m1", body: MINER, x: 33, y: 25 },
      { type: "creep", name: "h1", body: ["carry", "carry", "move", "move"], x: 18, y: 25, energy: 100 }
    ]);
    multi.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h1: { job: "haul:src:s0->spawn:W0N0", opRoom: ROOM, arrived: true, d: true }
    };
    multi.tick();
    const hm = findCreep(multi, "h1")!;
    assert.equal(multi.roomObjects.e1.store.energy, 50, "h1 should fill first adjacent extension");
    assert.equal(hm.store?.energy, 50, "h1 should keep 50e for second extension");
    assert.equal(hm.x, 19, `h1 should step toward second extension on same tick, got (${hm.x},${hm.y})`);
    assert.equal(multi.errors.length, 0, multi.errors[0]);
  });

  it("pipelines runFilling refill-tick walkToRefill while guarding adjacent needy refills", () => {
    const body = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const exts = extensions(10, { level: 4, energy: 50 });
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", _id: "st0", x: 25, y: 27, energy: 5000 },
      ...exts,
      { type: "extension", _id: "e_far", x: 25, y: 18, level: 4, energy: 0 },
      { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
      { type: "creep", name: "h1", body: HAULER, x: 32, y: 25, energy: 0 },
      { type: "creep", name: "f1", body, x: 25, y: 26, energy: 0 }
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h1: { job: "haul:src:s0->spawn:W0N0", opRoom: ROOM, arrived: true, d: false },
      f1: { job: "fill:spawn:W0N0", opRoom: ROOM, arrived: true, d: false }
    };

    sim.tick();
    const f1 = findCreep(sim, "f1")!;
    assert.equal(f1.store?.energy, 400, "filler should withdraw full capacity from storage");
    assert.isBelow(
      rangeTo(f1, { x: 25, y: 18 }),
      rangeTo({ x: 25, y: 26 }, { x: 25, y: 18 }),
      `filler should step toward needy extension on refill tick, stayed at (${f1.x},${f1.y})`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);

    const guarded = new FastSim({ botFile: bot.file, logConsole: false });
    guarded.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s0", x: 40, y: 25 },
      { type: "spawn", _id: "sp1", name: "Spawn1", x: 25, y: 25, energy: 100 },
      { type: "storage", _id: "st0", x: 25, y: 27, energy: 5000 },
      ...exts,
      { type: "extension", _id: "e_far", x: 25, y: 18, level: 4, energy: 0 },
      { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
      { type: "creep", name: "h1", body: HAULER, x: 32, y: 25, energy: 0 },
      { type: "creep", name: "f1", body, x: 25, y: 26, energy: 0 }
    ]);
    guarded.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h1: { job: "haul:src:s0->spawn:W0N0", opRoom: ROOM, arrived: true, d: false },
      f1: { job: "fill:spawn:W0N0", opRoom: ROOM, arrived: true, d: false }
    };

    guarded.tick();
    const fg = findCreep(guarded, "f1")!;
    assert.equal(fg.store?.energy, 400, "guarded filler should withdraw from storage");
    assert.equal(`${fg.x},${fg.y}`, "25,26", "filler beside needy spawn must not step away on refill tick");
    guarded.tick();
    assert.equal(guarded.roomObjects.sp1.store.energy, 300, "guarded filler should fill adjacent spawn on next tick");
    assert.equal(guarded.errors.length, 0, guarded.errors[0]);
  });

});
