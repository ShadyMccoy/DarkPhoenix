/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot, plan, runFor } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const SPAWN = { x: 4, y: 25 };
const STORAGE = { x: 4, y: 23 };
const CTRL = { x: 10, y: 10 };
const SRC = { x: 46, y: 25 };
const CONTAINER = { x: 45, y: 25 };

function snakeTerrain(): string[] {
  const grid = Array.from({ length: 50 }, () => Array(50).fill("."));
  for (let i = 0; i < 50; i++) {
    grid[0][i] = "#";
    grid[49][i] = "#";
    grid[i][0] = "#";
    grid[i][49] = "#";
  }
  return grid.map(r => r.join(""));
}

function makeRoadLine(x0: number, x1: number, y: number): object[] {
  const out: object[] = [];
  for (let x = x0; x <= x1; x++) out.push({ type: "road", x, y });
  return out;
}

describe("ops ROADHAUL-MULTI-SPAWN: no duplicate roadHaul during miner gap / budget drop", function () {
  this.timeout(120000);
  const bot = opsBot("ops-roadhaul-multi-spawn");

  it("does not spawn extra roadHaul creeps while a healthy 22C:11M hauler is alive during a miner turnover gap at avail=300", () => {
    const haulBody = [...Array(22).fill("carry"), ...Array(11).fill("move")];
    const fillBody = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(HOME, snakeTerrain(), [
      { type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
      { type: "source", _id: "s0", ...SRC, energy: 3000, energyCapacity: 3000 },
      { type: "container", ...CONTAINER, energy: 1500 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", ...STORAGE, energy: 20000 },
      ...extensions(30, { level: 5, energy: 0 }),
      ...makeRoadLine(SPAWN.x + 1, CONTAINER.x - 1, SPAWN.y),
      { type: "creep", name: "h0", body: haulBody, x: 20, y: 25, ttl: 1350 },
      { type: "creep", name: "f0", body: fillBody, x: 4, y: 24, ttl: 1400 }
    ]);
    sim.memoryData.creeps = {
      h0: { job: `roadHaul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true }
    };

    let sawDownscaled = false;
    let maxHaulCount = 0;

    runFor(sim, 120, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 0;
        if (o.type === "container" && o.x === CONTAINER.x && o.y === CONTAINER.y) o.store.energy = 1500;
      }
      const p = plan(sim, HOME);
      const rh = p?.ops?.find((o: any) => o.id === `roadHaul:src:s0->spawn:${HOME}`);
      if (rh && rh.target > 1) sawDownscaled = true;
      const haulers = objects(sim).filter(
        o => o.type === "creep" && (sim.memoryData.creeps?.[o.name]?.job ?? "").startsWith("roadHaul:src:s0->")
      );
      if (haulers.length > maxHaulCount) maxHaulCount = haulers.length;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(sawDownscaled, "expected downscaled multi-hauler roadHaul op when avail=300 and no live miner");
    assert.equal(
      maxHaulCount,
      1,
      `expected only the healthy 22C:11M hauler alive, but saw ${maxHaulCount} roadHaul creeps`
    );
  });
});
