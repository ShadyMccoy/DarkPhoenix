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
const SOURCE_ID = "src0_lane";

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "blocked-lane-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "blocked-lane-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

const cheb = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const EXTENSIONS_AT_RCL5 = 30;

const bodyOf = (parts: Record<string, number>): string[] =>
  Object.entries(parts).reduce<string[]>((out, [part, n]) => out.concat(Array(n).fill(part)), []);

describe("a filler behind an extension that stands on its lane", function () {
  this.timeout(60000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-filler-lane-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  /** The filler stands behind the blocked tile; the only way out is one step further down its lane. */
  function trapped(load: number, extensionEnergy: number): any {
    const plan = layout();
    const sac = plan.sacs[0];
    const [wall, start, further] = sac.path.slice(sac.mouth + 1);
    const gap = sac.extensions
      .filter(e => cheb(e, further) === 1 && cheb(e, start) > 1)
      .sort((a, b) => cheb(a, SPAWN) - cheb(b, SPAWN))[0];
    assert.isOk(gap, "the lane has no tile to leave open");
    const others = plan.sacs.slice(1).reduce<{ x: number; y: number }[]>((all, o) => all.concat(o.extensions), []);
    const standing = [wall, ...sac.extensions.filter(e => e !== gap), ...others].slice(0, EXTENSIONS_AT_RCL5);
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom(ROOM, TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
      { _id: SOURCE_ID, type: "source", ...SOURCES[0] },
      ...SOURCES.slice(1).map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 4 },
      { type: "storage", x: plan.storage!.x, y: plan.storage!.y, energy: 5000 },
      ...standing.map(t => ({
        type: "extension",
        x: t.x,
        y: t.y,
        level: 5,
        energy: extensionEnergy
      })),
      {
        type: "creep",
        name: "mine_1_Spawn1",
        x: SOURCES[0].x + 1,
        y: SOURCES[0].y + 1,
        body: bodyOf({ work: 5, move: 3 }),
        energy: 0
      },
      {
        type: "creep",
        name: "haul_1_Spawn1",
        x: 12,
        y: 12,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 0
      },
      {
        type: "creep",
        name: "fill_1_Spawn1",
        x: start.x,
        y: start.y,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: load
      }
    ]);
    sim.memoryData.creeps = {
      mine_1_Spawn1: { job: `mine:src:${SOURCE_ID}`, opRoom: ROOM, arrived: true },
      haul_1_Spawn1: { job: `haul:src:${SOURCE_ID}->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      fill_1_Spawn1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: load > 0, toSpawn: false }
    };
    return sim;
  }

  const objects = (sim: any, type: string): any[] =>
    (Object.values(sim.roomObjects) as any[]).filter(o => o && o.room === ROOM && o.type === type);
  const stored = (sim: any): number =>
    [...objects(sim, "spawn"), ...objects(sim, "extension")].reduce((sum, o) => sum + (o.store?.energy ?? 0), 0);

  it("gets home empty and brings a load back", () => {
    const sim = trapped(0, 0);
    const before = stored(sim);
    let best = before;
    for (let t = 0; t < 60; t++) {
      sim.tick();
      best = Math.max(best, stored(sim));
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(best - before, 400, "the filler never came back with a load");
  });

  it("carries its load to an empty spawn", () => {
    const sim = trapped(400, 50);
    let arrivedAt = -1;
    for (let t = 1; t <= 40 && arrivedAt < 0; t++) {
      sim.tick();
      const filler = objects(sim, "creep").find(c => c.name === "fill_1_Spawn1");
      if (cheb(filler, SPAWN) <= 1) arrivedAt = t;
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(arrivedAt, 0, "the filler never reached the spawn");
  });
});
