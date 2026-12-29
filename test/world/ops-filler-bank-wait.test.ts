import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W1N1";
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCES = [
  { x: 10, y: 10 },
  { x: 40, y: 10 },
  { x: 10, y: 40 },
  { x: 40, y: 40 }
];
const SOURCE_ID = "src0_wait";

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "bank-wait-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "bank-wait-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

const cheb = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

const bodyOf = (parts: Record<string, number>): string[] =>
  Object.entries(parts).reduce<string[]>((out, [part, n]) => out.concat(Array(n).fill(part)), []);

describe("two fillers at a storage with little in it", function () {
  this.timeout(60000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-filler-wait-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  /** One filler waits beside the storage, the other one step behind it on the lane. */
  function waiting(load = 0, nearby = 0): any {
    const plan = layout();
    const sac = plan.sacs[0];
    const sim = new FastSim({ botFile, logConsole: false });
    const worker = (name: string, x: number, y: number, body: Record<string, number>) => ({
      type: "creep",
      name,
      x,
      y,
      body: bodyOf(body),
      energy: name.startsWith("fill") ? load : 0
    });
    sim.addRoom(ROOM, TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
      { _id: SOURCE_ID, type: "source", ...SOURCES[0] },
      ...SOURCES.slice(1).map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: load > 0 ? 300 : 4 },
      { type: "storage", x: plan.storage!.x, y: plan.storage!.y, energy: 0 },
      ...sac.extensions.map(t => ({ type: "extension", x: t.x, y: t.y, level: 5, energy: load > 0 ? 50 : 0 })),
      ...(nearby > 0 ? [{ type: "container", x: SPAWN.x + 3, y: SPAWN.y + 3, energy: nearby }] : []),
      worker("mine_1_Spawn1", SOURCES[0].x + 1, SOURCES[0].y + 1, { work: 5, move: 3 }),
      worker("haul_1_Spawn1", 12, 12, { carry: 8, move: 8 }),
      worker("fill_1_Spawn1", sac.path[0].x, sac.path[0].y, { carry: 8, move: 8 }),
      worker("fill_2_Spawn1", sac.path[1].x, sac.path[1].y, { carry: 8, move: 8 })
    ]);
    const fill = { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false, toSpawn: false };
    sim.memoryData.creeps = {
      mine_1_Spawn1: { job: `mine:src:${SOURCE_ID}`, opRoom: ROOM, arrived: true },
      haul_1_Spawn1: { job: `haul:src:${SOURCE_ID}->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      fill_1_Spawn1: { ...fill },
      fill_2_Spawn1: { ...fill }
    };
    return sim;
  }

  const named = (sim: any, name: string): any =>
    (Object.values(sim.roomObjects) as any[]).find(o => o && o.type === "creep" && o.name === name);

  const storageOf = (sim: any): any => (Object.values(sim.roomObjects) as any[]).find(o => o && o.type === "storage");

  function trades(sim: any): number {
    const spots = (): string[] => ["fill_1_Spawn1", "fill_2_Spawn1"].map(n => `${named(sim, n).x},${named(sim, n).y}`);
    let count = 0;
    for (let t = 0; t < 12; t++) {
      const [a, b] = spots();
      sim.tick();
      const [c, d] = spots();
      if (a === d && b === c) count++;
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    return count;
  }

  it("wait without trading places while it is empty", () => {
    assert.equal(trades(waiting()), 0);
  });

  it("wait without trading places when only a container out of reach holds energy", () => {
    assert.equal(trades(waiting(200, 30)), 0);
  });

  it("both load once energy arrives", () => {
    const sim = waiting();
    for (let t = 0; t < 5; t++) sim.tick();
    storageOf(sim).store.energy = 5000;
    const loaded = new Set<string>();
    for (let t = 0; t < 15; t++) {
      sim.tick();
      for (const n of ["fill_1_Spawn1", "fill_2_Spawn1"]) if (named(sim, n).store.energy > 0) loaded.add(n);
    }
    assert.equal(loaded.size, 2, "a filler never got to load");
  });
});
