import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

const BOT = `
  let capturedCostCallback: ((roomName: string, matrix: CostMatrix) => CostMatrix) | undefined;
  const origMoveTo = Creep.prototype.moveTo;
  (Creep.prototype as any).moveTo = function (this: Creep, a: any, b: any, c: any) {
    const opts = typeof a === "number" ? c : b;
    if (opts && typeof opts.costCallback === "function") capturedCostCallback = opts.costCallback;
    return origMoveTo.call(this, a, b, c);
  };

  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();

  export const loop = (): void => {
    beginTraffic();
    const hauler = Game.creeps["hauler"];
    const miner = Game.creeps["miner"];
    if (miner) {
      miner.memory.job = Memory.minerJob ?? "mineMineral:min1";
      miner.memory.arrived = Boolean(Memory.minerArrived);
    }
    if (hauler) {
      hauler.memory.job = "haulMineral:min1->bank";
      if (Memory.mode === "cost") {
        hauler.moveTo(10, 25);
        if (capturedCostCallback && miner) {
          const fakeCosts = new Map<string, number>();
          const matrix = {
            set(x: number, y: number, cost: number) { fakeCosts.set(x + "," + y, cost); },
            get(x: number, y: number) { return fakeCosts.get(x + "," + y) ?? 0; },
            clone() {
              const copy = new Map(fakeCosts);
              return {
                set(x: number, y: number, cost: number) { copy.set(x + "," + y, cost); },
                get(x: number, y: number) { return copy.get(x + "," + y) ?? 0; }
              };
            }
          } as unknown as CostMatrix;
          const out = capturedCostCallback("W0N0", matrix);
          Memory.minerCost = out.get(miner.pos.x, miner.pos.y);
        }
      } else if (Memory.mode === "force") {
        hauler.move(RIGHT);
      } else if (hauler.pos.x !== 10) {
        hauler.moveTo(10, 25);
      }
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

function heavyMineralBody(): string[] {
  return [...Array(40).fill("work"), ...Array(10).fill("move")];
}

function corridorTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) => (y === 25 ? "." : "#").repeat(50));
}

function openTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : "."))
  ).map(r => r.join(""));
}

function creepOf(sim: any, name: string): any {
  return Object.values<any>(sim.roomObjects).find(o => o?.name === name);
}

describe("ops traffic mineral anchor", function () {
  this.timeout(30000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-traffic-mineral-anchor-"));
    botFile = compileInline(dir, "mineral-anchor", BOT);
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("assigns cost 255 to an arrived mineMineral creep in costCallback", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { minerJob: "mineMineral:min1", minerArrived: true, mode: "cost", creeps: {} };
    sim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: heavyMineralBody() }
    ]);
    sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(sim.memoryData.minerCost, 255, "arrived mineMineral creep must have pathing cost 255");
  });

  it("keeps arrived mineMineral creep un-pushed when a hauler forces move into its tile", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { minerJob: "mineMineral:min1", minerArrived: true, mode: "force", creeps: {} };
    sim.addRoom(ROOM, corridorTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "creep", name: "hauler", x: 5, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: heavyMineralBody() }
    ]);
    sim.tick();
    const miner = creepOf(sim, "miner");
    const hauler = creepOf(sim, "hauler");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual([miner.x, miner.y], [6, 25], "arrived mineMineral creep was displaced by hauler");
    assert.deepEqual([hauler.x, hauler.y], [5, 25], "hauler moved onto arrived mineMineral creep tile");
  });

  it("keeps arrived mineMineral creep anchored in a 1-tile corridor under moveTo", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { minerJob: "mineMineral:min1", minerArrived: true, mode: "corridor", creeps: {} };
    sim.addRoom(ROOM, corridorTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: heavyMineralBody() }
    ]);
    sim.run(8);
    const miner = creepOf(sim, "miner");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual([miner.x, miner.y], [6, 25], "arrived mineMineral creep was pushed off its mineral");
  });

  it("still treats an un-arrived mineMineral creep as heavy worker cost and passable", () => {
    const costSim = new FastSim({ botFile, logConsole: false });
    costSim.memoryData = { minerJob: "mineMineral:min1", minerArrived: false, mode: "cost", creeps: {} };
    costSim.addRoom(ROOM, openTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: heavyMineralBody() }
    ]);
    costSim.tick();
    assert.equal(costSim.errors.length, 0, costSim.errors[0]);
    assert.equal(costSim.memoryData.minerCost, 24, "un-arrived heavy mineMineral creep should cost HEAVY_WORKER_COST (24)");

    const sim = new FastSim({ botFile, logConsole: false });
    sim.memoryData = { minerJob: "mineMineral:min1", minerArrived: false, mode: "corridor", creeps: {} };
    sim.addRoom(ROOM, corridorTerrain(), [
      { type: "controller", x: 1, y: 25, owned: true, level: 8, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "miner", x: 6, y: 25, body: heavyMineralBody() }
    ]);
    sim.run(10);
    const hauler = creepOf(sim, "hauler");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(hauler.x, 10, "hauler was blocked by an un-arrived mineMineral creep");
  });
});
