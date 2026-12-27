/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, objects, opsBot, rangeTo } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(4).fill("carry"), ...Array(4).fill("move")];
const BUILDER = [...Array(5).fill("work"), ...Array(5).fill("carry"), ...Array(5).fill("move")];
const REPAIRER = [...Array(2).fill("work"), ...Array(2).fill("carry"), ...Array(2).fill("move")];
const WORKMAN = ["work", "carry", "move", "move"];

function makeSwampTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (x % 49 === 0 || y % 49 === 0) return "#";
      if (x >= 27 && x <= 33 && y >= 22 && y <= 30) return "~";
      return ".";
    }).join("")
  );
}

const SWAMP_TERRAIN = makeSwampTerrain();
const isSwamp = (terrain: string[], x: number, y: number): boolean => terrain[y]?.[x] === "~";

function detourRoad(): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [{ x: 26, y: 26 }];
  for (let y = 25; y >= 21; y--) pts.push({ x: 26, y });
  for (let x = 27; x <= 34; x++) pts.push({ x, y: 21 });
  for (let y = 22; y <= 26; y++) pts.push({ x: 34, y });
  return pts;
}

const findCreep = (sim: any, name: string): SimObject | undefined =>
  objects(sim).find(o => o.type === "creep" && o.name === name);

function baseSupport(extra: object[] = []): object[] {
  return [
    { type: "controller", _id: "c1", x: 25, y: 10, owned: true, level: 5, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 40, energy: 3000 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", _id: "st1", x: 25, y: 26, energy: 50000 },
    { type: "creep", name: "m1", body: MINER, x: 39, y: 40 },
    { type: "creep", name: "h1", body: HAULER, x: 32, y: 32 },
    { type: "creep", name: "f1", body: HAULER, x: 26, y: 25 },
    ...extra
  ];
}

function keepBaseFed(sim: any, keepNames: string[]): void {
  for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
    if (o && o.type === "creep" && !keepNames.includes(o.name)) delete sim.roomObjects[id];
    if (o && o.type === "spawn") o.store.energy = 300;
  }
  if (sim.roomObjects.st1?.store) sim.roomObjects.st1.store.energy = 50000;
  if (sim.roomObjects.s1) sim.roomObjects.s1.energy = 3000;
}

describe("ops same-tick pipelining for build, work, and repair", function () {
  this.timeout(120000);
  const bot = opsBot("ops-same-tick-bw");

  it("pipelines runBuilding withdraw+move on roads around swamp with zero fatigue (B1)", () => {
    const roads = detourRoad();
    const roadKeys = new Set(roads.map(r => `${r.x},${r.y}`));
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(
      ROOM,
      SWAMP_TERRAIN,
      baseSupport([
        ...roads.map(r => ({ type: "road", ...r })),
        { type: "constructionSite", _id: "cs1", x: 35, y: 26, structureType: "extension", progress: 0, progressTotal: 3000 },
        { type: "creep", name: "b1", body: BUILDER, x: 26, y: 26, energy: 0 }
      ])
    );
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `haul:src:s1->spawn:${ROOM}`, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, arrived: true },
      b1: { job: `build:${ROOM}:35,26:extension`, arrived: true, d: false }
    };

    keepBaseFed(sim, ["m1", "h1", "f1", "b1"]);
    sim.tick();
    const b1 = findCreep(sim, "b1")!;
    assert.equal(b1.store?.energy, 250, "b1 should withdraw full 250e on tick 1");
    assert.notEqual(`${b1.x},${b1.y}`, "26,26", "b1 should move toward site on the same tick as withdraw");
    assert.isFalse(
      isSwamp(SWAMP_TERRAIN, b1.x, b1.y),
      `b1 stepped into swamp (${b1.x},${b1.y}) on withdraw+move tick`
    );
    assert.isTrue(roadKeys.has(`${b1.x},${b1.y}`), `b1 left road onto (${b1.x},${b1.y}) on withdraw+move tick`);
    assert.equal(b1.fatigue, 0, "loaded builder accrued fatigue on withdraw+move tick");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("keeps a parked builder adjacent to storage topping up without wasting a tick (B2)", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseSupport([
        { type: "constructionSite", _id: "cs1", x: 28, y: 26, structureType: "extension", progress: 0, progressTotal: 3000 },
        { type: "creep", name: "b1", body: BUILDER, x: 26, y: 26, energy: 0 }
      ])
    );
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `haul:src:s1->spawn:${ROOM}`, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, arrived: true },
      b1: { job: `build:${ROOM}:28,26:extension`, arrived: true, d: false }
    };

    let progress = 0;
    for (let t = 0; t < 50; t++) {
      keepBaseFed(sim, ["m1", "h1", "f1", "b1"]);
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite" && o._id !== "cs1") delete sim.roomObjects[id];
      }
      sim.memoryData.creeps.b1 = { ...sim.memoryData.creeps.b1, job: `build:${ROOM}:28,26:extension`, arrived: true };
      sim.tick();
      progress += sim.roomObjects.cs1.progress;
      sim.roomObjects.cs1.progress = 0;
    }
    assert.isAtLeast(progress, 49 * 25, `parked builder built only ${progress}/${50 * 25} over 50 ticks`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("pipelines runBuilding last-drop build+return while skipping blocked obstacle sites (B3)", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseSupport([
        { type: "constructionSite", _id: "cs1", x: 38, y: 26, structureType: "extension", progress: 0, progressTotal: 3000 },
        { type: "creep", name: "b1", body: BUILDER, x: 35, y: 26, energy: 25 }
      ])
    );
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `haul:src:s1->spawn:${ROOM}`, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, arrived: true },
      b1: { job: `build:${ROOM}:38,26:extension`, arrived: true, d: true }
    };

    keepBaseFed(sim, ["m1", "h1", "f1", "b1"]);
    sim.tick();
    const b1 = findCreep(sim, "b1")!;
    assert.equal(sim.roomObjects.cs1.progress, 25, "b1 should spend its last 25e building");
    assert.equal(b1.store?.energy, 0, "b1 should be empty after last-drop build");
    assert.isBelow(
      rangeTo(b1, { x: 25, y: 26 }),
      rangeTo({ x: 35, y: 26 }, { x: 25, y: 26 }),
      `b1 did not step back toward storage on last-drop build tick, stayed at (${b1.x},${b1.y})`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);

    const blocked = new FastSim({ botFile: bot.file, logConsole: false });
    blocked.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseSupport([
        { type: "constructionSite", _id: "cs1", x: 38, y: 26, structureType: "extension", progress: 0, progressTotal: 3000 },
        { type: "creep", name: "blocker", body: ["move"], x: 38, y: 26 },
        { type: "creep", name: "b1", body: BUILDER, x: 35, y: 26, energy: 25 }
      ])
    );
    blocked.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `haul:src:s1->spawn:${ROOM}`, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, arrived: true },
      blocker: { job: "upgrade:ctrl:c1", arrived: true },
      b1: { job: `build:${ROOM}:38,26:extension`, arrived: true, d: true }
    };
    keepBaseFed(blocked, ["m1", "h1", "f1", "blocker", "b1"]);
    blocked.tick();
    const bb = findCreep(blocked, "b1")!;
    assert.equal(bb.store?.energy, 25, "b1 should keep 25e when obstacle site is blocked");
    assert.equal(`${bb.x},${bb.y}`, "35,26", "b1 must not retreat toward storage when obstacle site blocked build");
    assert.equal(blocked.errors.length, 0, blocked.errors[0]);
  });

  it("pipelines runWork harvest+move and transfer+move for higher shuttle delivery (W1-W4)", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", _id: "c1", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: "s1", x: 35, y: 25, energy: 3000 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 0, storeCapacityResource: { energy: 300 } },
      { type: "creep", name: "w1", body: WORKMAN, x: 34, y: 25, energy: 48 }
    ]);
    sim.memoryData.creeps = { w1: { job: "work:src:s1", arrived: true, d: false } };

    sim.tick();
    const wAfterHarvest = findCreep(sim, "w1")!;
    assert.equal(wAfterHarvest.store?.energy, 50, "w1 should harvest its final 2e");
    assert.isBelow(
      rangeTo(wAfterHarvest, { x: 25, y: 25 }),
      rangeTo({ x: 34, y: 25 }, { x: 25, y: 25 }),
      `w1 did not step toward spawn on final harvest tick, stayed at (${wAfterHarvest.x},${wAfterHarvest.y})`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);

    const deliver = new FastSim({ botFile: bot.file, logConsole: false });
    deliver.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", _id: "c1", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: "s1", x: 35, y: 25, energy: 3000 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 0, storeCapacityResource: { energy: 300 } },
      { type: "creep", name: "w1", body: WORKMAN, x: 34, y: 25, energy: 0 }
    ]);
    deliver.memoryData.creeps = { w1: { job: "work:src:s1", arrived: true, d: false } };

    let delivered = 0;
    for (let t = 0; t < 200; t++) {
      for (const [id, o] of Object.entries<any>(deliver.roomObjects)) {
        if (o && o.type === "creep" && o.name !== "w1") delete deliver.roomObjects[id];
        if (o && o.type === "constructionSite") delete deliver.roomObjects[id];
        if (o && o.type === "spawn") {
          delivered += o.store.energy;
          o.store.energy = 0;
        }
      }
      deliver.roomObjects.s1.energy = 3000;
      deliver.memoryData.creeps.w1 = { ...deliver.memoryData.creeps.w1, job: "work:src:s1", arrived: true };
      deliver.tick();
    }
    assert.isAtLeast(delivered, 440, `workman delivered only ${delivered}e in 200t (expected >= 440e with W1-W4)`);
    assert.equal(deliver.errors.length, 0, deliver.errors[0]);
  });

  it("pipelines runRepair withdraw+move, last-drop repair+return, and parked top-up (R1-R3)", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseSupport([
        { type: "road", _id: "r1", x: 38, y: 26, hits: 100, hitsMax: 50000 },
        { type: "creep", name: "r0", body: REPAIRER, x: 26, y: 26, energy: 0 }
      ])
    );
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `haul:src:s1->spawn:${ROOM}`, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, arrived: true },
      r0: { job: `repair:${ROOM}`, arrived: true, d: false }
    };

    keepBaseFed(sim, ["m1", "h1", "f1", "r0"]);
    sim.tick();
    const r0 = findCreep(sim, "r0")!;
    assert.equal(r0.store?.energy, 100, "r0 should withdraw full 100e on tick 1");
    assert.isBelow(
      rangeTo(r0, { x: 38, y: 26 }),
      rangeTo({ x: 26, y: 26 }, { x: 38, y: 26 }),
      `r0 did not move toward damaged road on withdraw tick, stayed at (${r0.x},${r0.y})`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);

    const ret = new FastSim({ botFile: bot.file, logConsole: false });
    ret.addRoom(
      ROOM,
      BORDERED_TERRAIN,
      baseSupport([
        { type: "road", _id: "r1", x: 38, y: 26, hits: 100, hitsMax: 50000 },
        { type: "creep", name: "r0", body: REPAIRER, x: 35, y: 26, energy: 2 }
      ])
    );
    ret.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: `haul:src:s1->spawn:${ROOM}`, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, arrived: true },
      r0: { job: `repair:${ROOM}`, arrived: true, d: true }
    };

    keepBaseFed(ret, ["m1", "h1", "f1", "r0"]);
    ret.tick();
    const rr = findCreep(ret, "r0")!;
    assert.equal(ret.roomObjects.r1.hits, 300, "r0 should spend its final 2e repairing 200 hits");
    assert.equal(rr.store?.energy, 0, "r0 should be empty after last-drop repair");
    assert.isBelow(
      rangeTo(rr, { x: 25, y: 26 }),
      rangeTo({ x: 35, y: 26 }, { x: 25, y: 26 }),
      `r0 did not step back toward storage on last-drop repair tick, stayed at (${rr.x},${rr.y})`
    );
    assert.equal(ret.errors.length, 0, ret.errors[0]);
  });
});
