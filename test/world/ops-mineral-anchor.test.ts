import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

const BOT = `
  import { runFilling, runHauling } from "./ops";
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();

  const recorded: { moves: number[]; moveTos: { x: number; y: number }[]; drops: number } = {
    moves: [],
    moveTos: [],
    drops: 0
  };
  const origMove = Creep.prototype.move;
  (Creep.prototype as any).move = function (this: Creep, dir: any) {
    if (this.name === "actor") recorded.moves.push(dir);
    return origMove.call(this, dir);
  };
  const origMoveTo = Creep.prototype.moveTo;
  (Creep.prototype as any).moveTo = function (this: Creep, a: any, b: any, c: any) {
    if (this.name === "actor") {
      const pos = typeof a === "number" ? { x: a, y: b } : (a?.pos ?? a);
      if (pos) recorded.moveTos.push({ x: pos.x, y: pos.y });
    }
    return origMoveTo.call(this, a, b, c);
  };
  const origDrop = Creep.prototype.drop;
  (Creep.prototype as any).drop = function (this: Creep, resource: any, amount?: any) {
    if (this.name === "actor") recorded.drops++;
    return origDrop.call(this, resource, amount);
  };

  export const loop = (): void => {
    beginTraffic();
    recorded.moves = [];
    recorded.moveTos = [];
    recorded.drops = 0;

    const room = Game.rooms["W0N0"];
    const actor = Game.creeps["actor"];
    const miner = Game.creeps["miner"];
    if (miner) {
      miner.memory.job = Memory.minerJob ?? "mineMineral:min1";
      miner.memory.arrived = Boolean(Memory.minerArrived);
    }

    const spawn = room.find(FIND_MY_SPAWNS)[0];
    const exts = room.find(FIND_MY_STRUCTURES, {
      filter: s => s.structureType === STRUCTURE_EXTENSION
    }) as StructureExtension[];
    const refills = [spawn, ...exts].filter(s => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    const bank = { x: 25, y: 25, room: "W0N0" };

    if (Memory.mode === "haulDeliver" || Memory.mode === "haulMoveToDelivery") {
      const fromNode = {
        id: "src:s0",
        kind: "source",
        room: "W0N0",
        x: 40,
        y: 25,
        bufferedEnergy: 0,
        flowEt: 10
      } as any;
      const toNode = {
        id: "spawn:W0N0",
        kind: "spawn",
        room: "W0N0",
        x: spawn.pos.x,
        y: spawn.pos.y,
        bank,
        refills: Memory.mode === "haulDeliver" ? [] : refills,
        stores: [],
        piles: [],
        filler: false,
        bufferedEnergy: 0,
        flowEt: 0
      } as any;
      actor.memory.job = "haul:src:s0->spawn:W0N0";
      actor.memory.d = true;
      runHauling(fromNode, toNode, actor);
    } else if (Memory.mode === "fillTileBlocked") {
      const ext = exts[0];
      const hub = {
        id: "spawn:W0N0",
        kind: "spawn",
        room: "W0N0",
        x: spawn.pos.x,
        y: spawn.pos.y,
        bank,
        refills,
        stores: [],
        piles: [],
        bufferedEnergy: 0,
        flowEt: 0
      } as any;
      const sac = {
        path: [
          { x: 26, y: 25 },
          { x: 27, y: 25 },
          { x: 28, y: 25 }
        ],
        extensions: [{ x: ext.pos.x, y: ext.pos.y }]
      } as any;
      actor.memory.job = "fill:spawn:W0N0";
      actor.memory.d = true;
      runFilling(hub, [sac], new Set<number>(), actor);
    }

    Memory.recorded = { ...recorded };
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

function openTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : "."))
  ).map(r => r.join(""));
}

function heavyMineralBody(): string[] {
  return [...Array(40).fill("work"), ...Array(10).fill("move")];
}

function pileEnergyAt(sim: any, x: number, y: number): number {
  return (Object.values(sim.roomObjects) as any[])
    .filter(o => o && o.room === ROOM && o.type === "energy" && o.x === x && o.y === y)
    .reduce((sum, o) => sum + (o.energy ?? 0), 0);
}

describe("ops mineral anchor", function () {
  this.timeout(30000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-mineral-anchor-"));
    botFile = compileInline(dir, "ops-mineral-anchor", BOT);
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("drops energy at range 1 when an arrived mineMineral creep anchors the bare bank (runHauling delivery)", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { mode: "haulDeliver", minerJob: "mineMineral:min1", minerArrived: true, creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 25, y: 23, energy: 300 },
      { type: "creep", name: "miner", x: 25, y: 25, body: heavyMineralBody() },
      { type: "creep", name: "actor", x: 26, y: 25, body: ["carry", "carry", "move", "move"], energy: 100 }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(sim.memoryData.recorded.drops, 1, "hauler should drop at range 1 when mineMineral anchors bank");
    assert.deepEqual(
      sim.memoryData.recorded.moveTos,
      [{ x: 40, y: 25 }],
      "hauler should return toward fromNode after dropping instead of moving toward anchored bank"
    );
    assert.equal(pileEnergyAt(sim, 26, 25), 100, "energy should be dropped at hauler tile");
  });

  it("does not drop early when an un-arrived mineMineral creep stands on the bare bank (runHauling delivery)", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { mode: "haulDeliver", minerJob: "mineMineral:min1", minerArrived: false, creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 25, y: 23, energy: 300 },
      { type: "creep", name: "miner", x: 25, y: 25, body: heavyMineralBody() },
      { type: "creep", name: "actor", x: 26, y: 25, body: ["carry", "carry", "move", "move"], energy: 100 }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(sim.memoryData.recorded.drops, 0, "un-arrived mineMineral should not block bank delivery");
    assert.isAbove(sim.memoryData.recorded.moveTos.length, 0, "hauler should try to moveToward bank");
  });

  it("treats an arrived mineMineral creep on the bare bank as blocked in moveToDelivery after partial refill", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { mode: "haulMoveToDelivery", minerJob: "mineMineral:min1", minerArrived: true, creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 26, y: 24, energy: 250 },
      { type: "creep", name: "miner", x: 25, y: 25, body: heavyMineralBody() },
      { type: "creep", name: "actor", x: 26, y: 25, body: ["carry", "carry", "move", "move"], energy: 100 }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(
      sim.memoryData.recorded.moveTos.length,
      0,
      "moveToDelivery should not moveToward bare bank anchored by arrived mineMineral"
    );
  });

  it("still moves toward the bare bank in moveToDelivery when the mineMineral creep is un-arrived", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { mode: "haulMoveToDelivery", minerJob: "mineMineral:min1", minerArrived: false, creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 26, y: 24, energy: 250 },
      { type: "creep", name: "miner", x: 25, y: 25, body: heavyMineralBody() },
      { type: "creep", name: "actor", x: 26, y: 25, body: ["carry", "carry", "move", "move"], energy: 100 }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual(sim.memoryData.recorded.moveTos, [{ x: 25, y: 25 }]);
  });

  it("routes filler via moveTo around an arrived mineMineral creep blocking a sac path tile", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { mode: "fillTileBlocked", minerJob: "mineMineral:min1", minerArrived: true, creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 24, y: 25, energy: 300 },
      { type: "extension", x: 28, y: 24, level: 8, energy: 0 },
      { type: "creep", name: "miner", x: 27, y: 25, body: heavyMineralBody() },
      { type: "creep", name: "actor", x: 26, y: 25, body: ["carry", "move"], energy: 50 }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual(
      sim.memoryData.recorded.moveTos,
      [{ x: 28, y: 24 }],
      "filler should route via moveTo(ext) around arrived mineMineral on sac path"
    );
  });

  it("keeps filler on followPath when an un-arrived mineMineral creep stands on a sac path tile", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { mode: "fillTileBlocked", minerJob: "mineMineral:min1", minerArrived: false, creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 24, y: 25, energy: 300 },
      { type: "extension", x: 28, y: 24, level: 8, energy: 0 },
      { type: "creep", name: "miner", x: 27, y: 25, body: heavyMineralBody() },
      { type: "creep", name: "actor", x: 26, y: 25, body: ["carry", "move"], energy: 50 }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(sim.memoryData.recorded.moveTos.length, 0, "un-arrived mineMineral should not force moveTo reroute");
    assert.deepEqual(sim.memoryData.recorded.moves, [3], "filler should step RIGHT via followPath");
  });
});
