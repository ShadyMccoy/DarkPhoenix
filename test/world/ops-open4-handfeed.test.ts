/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { loadRoom, rank } = require("../../scripts/spawn-spots");

const body = (spec: string): string[] => {
  const out: string[] = [];
  const map: Record<string, string> = { W: "work", C: "carry", M: "move" };
  for (const [, n, t] of Array.from(spec.matchAll(/(\d+)([WCM])/g))) {
    for (let i = 0; i < Number(n); i++) out.push(map[t]);
  }
  return out;
};

function setupRoom(botFile: string, name: string, extra: any[]): { sim: any; spawn: { x: number; y: number } } {
  const { terrain, points } = loadRoom(name);
  const spawn = rank(terrain, points).best;
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(name, terrain, [
    ...points.map((p: any) => (p.type === "controller" ? { ...p, owned: true, level: 2, progress: 1000 } : { ...p })),
    { type: "spawn", name: "Spawn1", x: spawn.x, y: spawn.y, energy: 300 },
    ...extra
  ]);
  return { sim, spawn };
}

function energyAvailable(sim: any): number {
  return objects(sim)
    .filter(o => o.type === "spawn" || o.type === "extension")
    .reduce((sum, o) => sum + (o.store?.energy ?? o.energy ?? 0), 0);
}

describe("OPEN-4: hand-feeding post vs filler/bank/sac interactions", function () {
  this.timeout(60000);
  const bot = opsBot("ops-open4-handfeed");

  it("Defect A (pile): filler draws a full pile on post (30,21) when bank (29,20) is empty (W43N24)", () => {
    // Mirrors W43N24 nocap t=7555: empty bank container (29,20), 5 empty extensions,
    // 2000e pile dropped by a 0-MOVE post miner at (30,21) (1 tile from Spawn1 & bank).
    const { sim } = setupRoom(bot.file, "W43N24", [
      { type: "extension", x: 25, y: 20, energy: 0 },
      { type: "extension", x: 26, y: 19, energy: 0 },
      { type: "extension", x: 26, y: 21, energy: 0 },
      { type: "extension", x: 27, y: 19, energy: 0 },
      { type: "extension", x: 28, y: 19, energy: 0 },
      { type: "container", x: 29, y: 20, energy: 0 },
      { type: "energy", x: 30, y: 21, energy: 2000 },
      {
        type: "creep",
        name: "fill_repro",
        x: 29,
        y: 21,
        body: body("5C5M"),
        energy: 0,
        memory: { job: "fill:spawn:W43N24", opRoom: "W43N24", arrived: true, d: false }
      }
    ]);
    runFor(sim, 80);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const avail = energyAvailable(sim);
    const filler = objects(sim).find(o => o.type === "creep" && o.name === "fill_repro");
    assert.isAbove(
      avail,
      300,
      `extensions stayed empty (${avail}/550); filler stuck at (${filler?.x},${filler?.y}) e=${filler?.store?.energy ??
        0}`
    );
  });

  it("Defect A (store): filler draws a full post container (35,4) when bank (33,7) is empty (W12N42)", () => {
    // Mirrors W12N42 nocap t=6800..7300: empty bank container (33,7), 5 empty extensions,
    // 2000e sitting in src0's container on post (35,4).
    const { sim } = setupRoom(bot.file, "W12N42", [
      { type: "extension", x: 30, y: 6, energy: 0 },
      { type: "extension", x: 31, y: 6, energy: 0 },
      { type: "extension", x: 31, y: 8, energy: 0 },
      { type: "extension", x: 32, y: 6, energy: 0 },
      { type: "extension", x: 32, y: 8, energy: 0 },
      { type: "container", x: 33, y: 7, energy: 0 },
      { type: "container", x: 35, y: 4, energy: 2000 },
      {
        type: "creep",
        name: "fill_repro",
        x: 34,
        y: 7,
        body: body("5C5M"),
        energy: 0,
        memory: { job: "fill:spawn:W12N42", opRoom: "W12N42", arrived: true, d: false }
      }
    ]);
    runFor(sim, 80);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const avail = energyAvailable(sim);
    const filler = objects(sim).find(o => o.type === "creep" && o.name === "fill_repro");
    assert.isAbove(
      avail,
      300,
      `extensions stayed empty (${avail}/550); filler stuck at (${filler?.x},${filler?.y}) e=${filler?.store?.energy ??
        0}`
    );
  });

  it("Defect B (sac path): filler on (30,22) routes around anchored 0-MOVE miner on post (30,21) (W43N24)", () => {
    // Mirrors W43N24 nocap-fp t=4618..6147: sacs[2].path starts at post (30,21),
    // so followPath bumps into the 0-MOVE miner forever while bank (29,20) holds 300e.
    const { sim } = setupRoom(bot.file, "W43N24", [
      { type: "extension", x: 25, y: 20, energy: 0 },
      { type: "extension", x: 26, y: 19, energy: 0 },
      { type: "extension", x: 26, y: 21, energy: 0 },
      { type: "extension", x: 27, y: 19, energy: 0 },
      { type: "extension", x: 28, y: 19, energy: 0 },
      { type: "container", x: 29, y: 20, energy: 1000 },
      {
        type: "creep",
        name: "mine_post",
        x: 30,
        y: 21,
        body: body("5W1C"),
        energy: 40,
        memory: { job: "mine:src:000000000000000000000002", opRoom: "W43N24", arrived: true }
      },
      {
        type: "creep",
        name: "fill_repro",
        x: 30,
        y: 22,
        body: body("5C5M"),
        energy: 0,
        memory: { job: "fill:spawn:W43N24", opRoom: "W43N24", arrived: true, d: false }
      }
    ]);
    runFor(sim, 30);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const avail = energyAvailable(sim);
    const filler = objects(sim).find(o => o.type === "creep" && o.name === "fill_repro");
    assert.isAbove(
      avail,
      300,
      `extensions stayed empty (${avail}/550); filler job=${sim.memoryData.creeps.fill_repro?.job} frozen at (${
        filler?.x
      },${filler?.y}) against 0-MOVE miner at (30,21)`
    );
  });
});
