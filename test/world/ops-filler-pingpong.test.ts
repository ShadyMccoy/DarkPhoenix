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

interface Tile {
  x: number;
  y: number;
}

const cheb = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const at = (t: Tile) => `${t.x},${t.y}`;

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "pingpong-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "pingpong-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

const bodyOf = (parts: Record<string, number>): string[] => {
  const out: string[] = [];
  for (const [k, n] of Object.entries(parts)) for (let i = 0; i < n; i++) out.push(k);
  return out;
};

describe("ops filler ping-pong guard", function () {
  this.timeout(60000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-filler-pingpong-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("breaks non-monotonic sac path[1]/path[2] spawn election instead of ping-ponging", () => {
    const plan = layout();
    const sac0 = plan.sacs[0];
    const p1 = sac0.path[1];
    const p2 = sac0.path[2];
    assert.isAbove(
      cheb(p1, SPAWN),
      cheb(p2, SPAWN),
      `expected non-monotonic Sac 0 geometry: path[1]=(${at(p1)}) farther from spawn than path[2]=(${at(p2)})`
    );

    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const sim = new FastSim({ botFile, logConsole: false });
    const src0Id = "src0_pingpong";
    sim.addRoom(ROOM, TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: src0Id, type: "source", ...SOURCES[0] },
      ...SOURCES.slice(1).map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 4 },
      { type: "storage", x: bank.x, y: bank.y, energy: 5000 },
      // Inner 6 extensions (adjacent to path[1..2]) full -> e=304/1300; outer 14 empty.
      ...exts.map((t, i) => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: i < 6 ? 50 : 0 })),
      // Keep src0 staffed so pickSpawn waits for a full RCL4 body (>304e) rather than spawning a cheap fallback.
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
        x: 20,
        y: 20,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 0
      },
      // Two loaded fillers placed right on the non-monotonic pair path[2] and path[1].
      {
        type: "creep",
        name: "fill_100_Spawn1",
        x: p2.x,
        y: p2.y,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 150
      },
      {
        type: "creep",
        name: "fill_200_Spawn1",
        x: p1.x,
        y: p1.y,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 100
      }
    ]);

    sim.memoryData.creeps = {
      mine_1_Spawn1: { job: `mine:src:${src0Id}`, opRoom: ROOM, arrived: true },
      haul_1_Spawn1: { job: `haul:src:${src0Id}->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      fill_100_Spawn1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      fill_200_Spawn1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false }
    };

    const getObjs = (type: string): any[] =>
      (Object.values(sim.roomObjects) as any[]).filter(o => o && o.room === ROOM && o.type === type);

    let spawnRefilledAt = -1;
    let maxEnergy = 304;
    let consecSwaps = 0;
    let maxConsecSwaps = 0;
    let prevPair = `${at(p2)}|${at(p1)}`;
    const pairA = `${at(p1)}|${at(p2)}`;
    const pairB = `${at(p2)}|${at(p1)}`;

    for (let t = 1; t <= 40; t++) {
      sim.tick();
      const sp = getObjs("spawn")[0];
      const spE = sp.store?.energy ?? 0;
      const totE = spE + getObjs("extension").reduce((s, e) => s + (e.store?.energy ?? 0), 0);
      if (totE > maxEnergy) maxEnergy = totE;
      if (spawnRefilledAt < 0 && (spE > 4 || sp.spawning)) spawnRefilledAt = t;

      const f1 = getObjs("creep").find(c => c.name === "fill_100_Spawn1");
      const f2 = getObjs("creep").find(c => c.name === "fill_200_Spawn1");
      if (f1 && f2) {
        const curPair = `${at(f1)}|${at(f2)}`;
        const isReverseSwap = (prevPair === pairA && curPair === pairB) || (prevPair === pairB && curPair === pairA);
        if (isReverseSwap) {
          consecSwaps++;
          if (consecSwaps > maxConsecSwaps) maxConsecSwaps = consecSwaps;
        } else {
          consecSwaps = 0;
        }
        prevPair = curPair;
      }
    }

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(
      spawnRefilledAt,
      0,
      `Spawn1 stayed stuck at 4/300 (maxConsecSwaps=${maxConsecSwaps}, maxEnergy=${maxEnergy})`
    );
    assert.isAtMost(spawnRefilledAt, 15, `Spawn1 took too long to refill: ${spawnRefilledAt}t`);
    assert.isAtMost(maxConsecSwaps, 1, `fillers ping-ponged on path[1]/path[2] for ${maxConsecSwaps} consecutive ticks`);
    assert.isAtLeast(maxEnergy, 500, `extensions failed to advance past 304 (maxEnergy=${maxEnergy})`);
  });

  it("breaks ties deterministically when two fillers sit at equal path distance on symmetric sacs", () => {
    const plan = layout();
    const sac0 = plan.sacs[0];
    const sac1 = plan.sacs[1];
    const q0 = sac0.path[1];
    const q1 = sac1.path[1];
    const bank = plan.storage!;
    const exts = [...sac0.extensions.slice(0, 10), ...sac1.extensions.slice(0, 10)];

    const sim = new FastSim({ botFile, logConsole: false });
    const src0Id = "src0_tie";
    sim.addRoom(ROOM, TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: src0Id, type: "source", ...SOURCES[0] },
      ...SOURCES.slice(1).map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 4 },
      { type: "storage", x: bank.x, y: bank.y, energy: 5000 },
      ...exts.map(t => ({
        type: "extension",
        x: t.x,
        y: t.y,
        level: 4,
        energy: cheb(t, q0) <= 1 || cheb(t, q1) <= 1 ? 50 : 0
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
        x: 20,
        y: 20,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 0
      },
      {
        type: "creep",
        name: "fill_100_Spawn1",
        x: q0.x,
        y: q0.y,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 200
      },
      {
        type: "creep",
        name: "fill_200_Spawn1",
        x: q1.x,
        y: q1.y,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 200
      }
    ]);

    sim.memoryData.creeps = {
      mine_1_Spawn1: { job: `mine:src:${src0Id}`, opRoom: ROOM, arrived: true },
      haul_1_Spawn1: { job: `haul:src:${src0Id}->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      fill_100_Spawn1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      fill_200_Spawn1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false }
    };

    const getObjs = (type: string): any[] =>
      (Object.values(sim.roomObjects) as any[]).filter(o => o && o.room === ROOM && o.type === type);

    sim.tick();
    const f1 = getObjs("creep").find(c => c.name === "fill_100_Spawn1");
    const f2 = getObjs("creep").find(c => c.name === "fill_200_Spawn1");
    // Exactly one retreats to path[0] (toward spawn) while the other advances to path[2] (toward extensions).
    const f1Retreated = at(f1) === at(sac0.path[0]);
    const f2Retreated = at(f2) === at(sac1.path[0]);
    assert.notEqual(
      f1Retreated,
      f2Retreated,
      `expected exactly one filler to head for spawn on tie (f1@${at(f1)}, f2@${at(f2)})`
    );

    let spawnRefilled = false;
    for (let t = 2; t <= 20; t++) {
      sim.tick();
      const sp = getObjs("spawn")[0];
      if ((sp.store?.energy ?? 0) > 4 || sp.spawning) spawnRefilled = true;
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(spawnRefilled, "Spawn1 was not refilled within 20 ticks");
  });
});
