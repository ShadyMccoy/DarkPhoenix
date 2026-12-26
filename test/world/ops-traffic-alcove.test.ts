import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";
import { extensions, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

const DOORWAY_BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    const ctrl = Game.rooms["W0N0"].controller!;
    const cont = Game.rooms["W0N0"].find(FIND_STRUCTURES).find(s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer | undefined;
    const up = Game.creeps["up"];
    if (up) {
      up.memory.job = "upgrade:ctrl";
      up.memory.arrived = true;
      if (up.pos.inRangeTo(ctrl, 3)) {
        up.upgradeController(ctrl);
        if (cont && up.pos.isNearTo(cont)) up.withdraw(cont, RESOURCE_ENERGY);
      } else {
        up.moveTo(ctrl, { range: 3 });
      }
    }
    const hauler = Game.creeps["hauler"];
    if (hauler) {
      hauler.memory.job = "haul:bank->ctrl:ctrl";
      hauler.memory.arrived = true;
      if (cont && hauler.store.energy > 0) {
        if (hauler.pos.isNearTo(cont)) hauler.transfer(cont, RESOURCE_ENERGY);
        else hauler.moveTo(cont, { range: 1 });
      }
    }
    resolveTraffic();
  };
`;

const OPEN_HEAVY_BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    const ctrl = Game.rooms["W0N0"].controller!;
    const cont = Game.rooms["W0N0"].find(FIND_STRUCTURES).find(s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer | undefined;
    for (const name of ["up1", "up2", "up3"]) {
      const up = Game.creeps[name];
      if (!up) continue;
      up.memory.job = "upgrade:ctrl";
      up.memory.arrived = true;
      up.upgradeController(ctrl);
      if (cont && up.pos.isNearTo(cont)) up.withdraw(cont, RESOURCE_ENERGY);
    }
    const hauler = Game.creeps["hauler"];
    if (hauler) {
      hauler.memory.job = "haul:bank->ctrl:ctrl";
      if (hauler.pos.x !== 36 || hauler.pos.y !== 25) hauler.moveTo(36, 25);
    }
    resolveTraffic();
  };
`;

const MINER_BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    const miner = Game.creeps["miner"];
    if (miner) {
      miner.memory.job = "mine:src";
    }
    const hauler = Game.creeps["hauler"];
    if (hauler) {
      hauler.memory.job = "haul:src->bank";
      if (hauler.pos.x !== 10) hauler.moveTo(10, 25);
    }
    resolveTraffic();
  };
`;

const FILLER_BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    const filler = Game.creeps["filler"];
    if (filler) {
      filler.memory.job = "fill:bank";
      filler.memory.arrived = true;
    }
    const hauler = Game.creeps["hauler"];
    if (hauler) {
      hauler.memory.job = "haul:bank->ctrl:ctrl";
      if (hauler.memory.forceRight) hauler.move(RIGHT);
      else if (hauler.pos.x !== 10) hauler.moveTo(10, 25);
    }
    resolveTraffic();
  };
`;

function compileInline(dir: string, name: string, contents: string): string {
  const out = path.join(dir, `${name}.js`);
  buildSync({
    stdin: { contents, resolveDir: "src/ops", loader: "ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: out
  });
  return out;
}

function creepOf(sim: any, name: string): any {
  return Object.values<any>(sim.roomObjects).find(o => o?.name === name);
}

function alcoveTerrain(): string[] {
  const g = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : "."))
  );
  for (let x = 35; x <= 41; x++) for (let y = 22; y <= 28; y++) g[y][x] = "#";
  for (let x = 34; x <= 38; x++) g[25][x] = ".";
  return g.map(r => r.join(""));
}

function openTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : "."))
  ).map(r => r.join(""));
}

describe("ops traffic alcove and choke", function () {
  this.timeout(60000);
  let dir: string;
  let doorwayBot: string;
  let openHeavyBot: string;
  let minerBot: string;
  let fillerBot: string;
  const fullBot = opsBot("ops-traffic-alcove");

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-traffic-alcove-"));
    doorwayBot = compileInline(dir, "doorway", DOORWAY_BOT);
    openHeavyBot = compileInline(dir, "open-heavy", OPEN_HEAVY_BOT);
    minerBot = compileInline(dir, "miner", MINER_BOT);
    fillerBot = compileInline(dir, "filler", FILLER_BOT);
  });

  after(() => {
    for (const f of [doorwayBot, openHeavyBot, minerBot, fillerBot]) unlinkSync(f);
    rmdirSync(dir);
  });

  it("a loaded hauler swaps past an upgrading creep blocking a 1-tile controller alcove doorway", () => {
    const sim = new FastSim({ botFile: doorwayBot, logConsole: false });
    sim.addRoom(ROOM, alcoveTerrain(), [
      { type: "controller", x: 38, y: 25, owned: true, level: 4, progress: 0 },
      { type: "container", x: 36, y: 25, energy: 200, freezeDecay: true },
      { type: "creep", name: "up", x: 35, y: 25, body: ["work", "work", "carry", "move"], energy: 50 },
      { type: "creep", name: "hauler", x: 34, y: 25, body: ["carry", "carry", "move", "move"], energy: 100 }
    ]);
    let enteredDoorway = false;
    for (let t = 0; t < 6; t++) {
      sim.tick();
      if (creepOf(sim, "hauler").x >= 35) enteredDoorway = true;
    }
    const cont = Object.values<any>(sim.roomObjects).find(o => o?.type === "container");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(enteredDoorway, "hauler never swapped through the doorway upgrader");
    assert.isAbove(cont.store.energy, 200, "hauler never refilled the alcove container");
  });

  it("a hauler can pass an un-arrived miner inside a 1-tile corridor", () => {
    const terrain = Array.from({ length: 50 }, (_, y) => (y === 25 ? "." : "#").repeat(50));
    const sim = new FastSim({ botFile: minerBot, logConsole: false });
    sim.memoryData.creeps = { miner: { job: "mine:src", arrived: false } };
    sim.addRoom(ROOM, terrain, [
      { type: "controller", x: 1, y: 25, owned: true, level: 2, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: ["work", "work", "move"] }
    ]);
    sim.run(10);
    const hauler = creepOf(sim, "hauler");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(hauler.x, 10, "hauler was blocked by an un-arrived miner");
  });

  it("a hauler still respects an arrived miner as anchored", () => {
    const terrain = Array.from({ length: 50 }, (_, y) => (y === 25 ? "." : "#").repeat(50));
    const sim = new FastSim({ botFile: minerBot, logConsole: false });
    sim.memoryData.creeps = { miner: { job: "mine:src", arrived: true } };
    sim.addRoom(ROOM, terrain, [
      { type: "controller", x: 1, y: 25, owned: true, level: 2, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: ["work", "work", "move"] }
    ]);
    sim.run(8);
    const miner = creepOf(sim, "miner");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(miner.x, 6, "arrived miner was pushed off its station");
  });

  it("a passing hauler on plain terrain detours around a filler instead of bumping it off its lane", () => {
    const sim = new FastSim({ botFile: fillerBot, logConsole: false });
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 1, owned: true, level: 3, progress: 0 },
      { type: "creep", name: "filler", x: 6, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] }
    ]);
    sim.run(10);
    const filler = creepOf(sim, "filler");
    const hauler = creepOf(sim, "hauler");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual([filler.x, filler.y], [6, 25], "hauler bumped the filler off its lane");
    assert.equal(hauler.x, 10, "hauler failed to detour past the filler");
  });

  it("a loaded hauler can swap onto a tile occupied by a stationary empty filler", () => {
    const sim = new FastSim({ botFile: fillerBot, logConsole: false });
    sim.memoryData.creeps = { hauler: { forceRight: true } };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 1, owned: true, level: 3, progress: 0 },
      { type: "creep", name: "filler", x: 6, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "hauler", x: 5, y: 25, body: ["carry", "move"], energy: 50 }
    ]);
    sim.tick();
    const hauler = creepOf(sim, "hauler");
    const filler = creepOf(sim, "filler");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual([hauler.x, hauler.y], [6, 25], "hauler deadlocked behind stationary filler");
    assert.deepEqual([filler.x, filler.y], [5, 25], "filler did not yield the tile to the hauler");
  });

  it("a hauler detours around parked 12W1C1M upgraders in open space with zero displacements", () => {
    const heavy = [...Array(12).fill("work"), "carry", "move"];
    const sim = new FastSim({ botFile: openHeavyBot, logConsole: false });
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 38, y: 25, owned: true, level: 4, progress: 0 },
      { type: "container", x: 36, y: 25, energy: 1000, freezeDecay: true },
      { type: "creep", name: "up1", x: 35, y: 24, body: heavy, energy: 50 },
      { type: "creep", name: "up2", x: 35, y: 25, body: heavy, energy: 50 },
      { type: "creep", name: "up3", x: 35, y: 26, body: heavy, energy: 50 },
      { type: "creep", name: "hauler", x: 34, y: 25, body: ["carry", "carry", "move", "move"], energy: 100 }
    ]);
    const home: Record<string, [number, number]> = { up1: [35, 24], up2: [35, 25], up3: [35, 26] };
    for (let t = 0; t < 10; t++) {
      sim.tick();
      for (const [name, pos] of Object.entries(home)) {
        const up = creepOf(sim, name);
        assert.deepEqual([up.x, up.y], pos, `${name} was displaced out of WORK_RANGE despite open detour at t=${t + 1}`);
      }
    }
    const hauler = creepOf(sim, "hauler");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual([hauler.x, hauler.y], [36, 25], "hauler failed to detour around heavy upgraders");
  });

  it("cramped controller alcove stays fed without trapping the bridge hauler at the doorway", () => {
    const map = alcoveTerrain();
    const sim = new FastSim({ botFile: fullBot.file, logConsole: false, audit: true });
    sim.memoryData.creeps = {};
    sim.addRoom(ROOM, map, [
      { type: "controller", x: 38, y: 25, owned: true, level: 4, progress: 0 },
      { type: "spawn", x: 25, y: 25, name: "Sp0", energy: 300 },
      { type: "storage", x: 26, y: 24, energy: 60000 },
      { type: "tower", x: 20, y: 35, energy: 1000 },
      { type: "container", x: 36, y: 25, energy: 0, freezeDecay: true },
      { type: "source", x: 10, y: 20, energy: 3000, energyCapacity: 3000 },
      { type: "source", x: 10, y: 30, energy: 3000, energyCapacity: 3000 },
      ...extensions(20, { energy: 50, level: 4 }).filter((e: any) => map[e.y][e.x] !== "#")
    ]);
    let cp = 0;
    let blocked = 0;
    sim.onCreepAction = (_c: any, action: string, delta: number) => {
      if (action === "upgradeController") cp -= delta;
    };
    for (let t = 1; t <= 1000; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
      const cont = Object.values<any>(sim.roomObjects).find(o => o && o.type === "container");
      const cs = Object.values<any>(sim.roomObjects).filter(o => o && o.type === "creep" && !o.spawning && o.x >= 33);
      const haulerAtDoor = cs.find(
        (c: any) => (sim.memoryData.creeps?.[c.name]?.job ?? "").includes("->ctrl:") && c.x <= 35 && (c.store?.energy ?? 0) > 0
      );
      const upAtDoor = cs.find(
        (c: any) => (sim.memoryData.creeps?.[c.name]?.job ?? "").startsWith("upgrade:") && c.x === 35 && c.y === 25
      );
      if (haulerAtDoor && upAtDoor && (cont?.store?.energy ?? 0) < 2000) blocked++;
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isBelow(blocked, 150, `bridge hauler trapped behind doorway upgrader for ${blocked} ticks (cp/t=${(cp / 1000).toFixed(2)})`);
    assert.isAbove(cp / 1000, 5.4, `cramped alcove CP/t too low: ${(cp / 1000).toFixed(2)}`);
  });
});
