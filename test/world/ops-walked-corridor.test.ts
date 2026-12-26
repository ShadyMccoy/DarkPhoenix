/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { walkedCorridor } from "../../src/ops/sites";
import { extensions, opsBot, plan, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const REMOTE = "W1N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];

const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (y === 0 || y === 49 ? "#" : ".")).join("")
);

interface Tile {
  room: string;
  x: number;
  y: number;
}

const SPAWN = { x: 4, y: 25 };
const STORAGE = { x: 4, y: 27 };
const SOURCE = { x: 10, y: 40 };

function world(botFile: string, roads: Tile[]) {
  const sim = new FastSim({ botFile, logConsole: false });
  const at = (room: string) => roads.filter(t => t.room === room).map(t => ({ type: "road", x: t.x, y: t.y }));
  sim.addRoom(HOME, TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "storage", ...STORAGE, energy: 5000 },
    { type: "container", x: 39, y: 25, energy: 500 },
    { type: "container", x: 25, y: 12, energy: 500 },
    ...at(HOME),
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "h1", body: HAULER, x: 32, y: 25 },
    { type: "creep", name: "f1", body: FILLER, x: SPAWN.x + 1, y: SPAWN.y + 1 }
  ]);
  sim.addRoom(REMOTE, TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
    { type: "source", _id: "rs1", ...SOURCE },
    { type: "container", x: SOURCE.x + 1, y: SOURCE.y, energy: 1000 },
    ...at(REMOTE),
    { type: "creep", name: "rm1", body: MINER, x: SOURCE.x + 1, y: SOURCE.y },
    { type: "creep", name: "rh1", body: HAULER, x: SOURCE.x + 2, y: SOURCE.y }
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", opRoom: HOME, arrived: true },
    f1: { job: "fill:spawn:W0N0", opRoom: HOME, arrived: true },
    rm1: { job: "mine:src:rs1", opRoom: HOME, arrived: true },
    rh1: { job: "haul:src:rs1->spawn:W0N0", opRoom: HOME, arrived: true }
  };
  return sim;
}

const withTerrain = <T>(fn: () => T): T => {
  const g = global as any;
  const saved = g.Game;
  g.Game = { map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0) }) } };
  try {
    return fn();
  } finally {
    g.Game = saved;
  }
};

const remoteHauls = (sim: any): any[] =>
  (plan(sim, HOME)?.ops ?? []).filter(
    (op: any) => (op.kind === "haul" || op.kind === "roadHaul") && op.inputs?.supply?.at?.includes("rs1")
  );

describe("ops walked cross-room corridor (L2)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-walked-corridor");

  it("does not call a remote corridor roaded because the stretch near the exits is paved", () => {
    const nearExits: Tile[] = [];
    for (let x = 12; x < 49; x++) nearExits.push({ room: REMOTE, x, y: SOURCE.y });
    const sim = world(bot.file, nearExits);
    runUntil(sim, 150, () => false);
    const ops = remoteHauls(sim);
    assert.isAbove(ops.length, 0, "no haul planned for the remote source");
    assert.isFalse(
      ops.some(op => op.kind === "roadHaul"),
      `unpaved walk planned as roadHaul: ${ops.map(op => op.id).join(", ")}`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("promotes the remote haul to roadHaul once the walked path itself is paved on both legs", () => {
    const walked = withTerrain(() => walkedCorridor({ room: REMOTE, ...SOURCE }, { room: HOME, ...STORAGE }))!;
    const tiles = walked.filter(t => !(t.room === REMOTE && t.x === SOURCE.x + 1 && t.y === SOURCE.y));
    assert.isTrue(tiles.some(t => t.room === REMOTE) && tiles.some(t => t.room === HOME));
    const sim = world(bot.file, tiles);
    const promoted = runUntil(sim, 60, () => remoteHauls(sim).some(op => op.kind === "roadHaul"));
    assert.isTrue(
      promoted,
      `paved walked path never counted as roaded: ${remoteHauls(sim)
        .map(op => op.id)
        .join(", ")}`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
