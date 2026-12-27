import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { fillerBody, fillerCount } from "../../src/sizing";
import { BORDERED_TERRAIN, objects, opsBot, plan, rangeTo } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCES = [
  { x: 40, y: 25 },
  { x: 10, y: 25 }
];

interface Tile {
  x: number;
  y: number;
}

const bodyOf = (parts: Record<string, number>): string[] => {
  const out: string[] = [];
  for (const [k, n] of Object.entries(parts)) for (let i = 0; i < n; i++) out.push(k);
  return out;
};

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (BORDERED_TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "filler-idle-cap-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "filler-idle-cap-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

describe("ops filler idle park and 3-spawn headcount cap", function () {
  this.timeout(120000);
  const bot = opsBot("ops-filler-idle-cap");

  it("parks idle full fillers adjacent to an occupied sacs[0] mouth without jostling or spreading to other sacs", () => {
    const pl = layout();
    const sac0 = pl.sacs[0];
    const mouth = sac0.path[sac0.mouth];
    const adjIdx = sac0.mouth > 0 ? sac0.mouth - 1 : sac0.mouth + 1;
    const adj = sac0.path[adjIdx];
    const bank = pl.storage!;
    const exts = pl.extensions.slice(0, 60);
    const fBody = fillerBody(12900, 12900)!;
    const fParts = bodyOf({ carry: fBody.carry, move: fBody.move });
    const fullE = fBody.carry * 50;

    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
      ...SOURCES.map((s, i) => ({ _id: `s${i}`, type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: bank.x, y: bank.y, energy: 50000 },
      ...exts.map(t => ({ type: "extension", x: t.x, y: t.y, level: 8, energy: 200 })),
      { type: "creep", name: "f0", x: mouth.x, y: mouth.y, body: fParts, energy: fullE },
      { type: "creep", name: "f1", x: adj.x, y: adj.y, body: fParts, energy: fullE }
    ]);
    const spawnObj = objects(sim).find(o => o.type === "spawn" && o.name === "Spawn1")!;
    spawnObj.spawning = { name: "busy", needTime: 100, remainingTime: 100 };
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      f1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false }
    };

    const intent0 = sim.intentCpuTotal ?? 0;
    let swaps = 0;
    for (let t = 0; t < 20; t++) {
      sim.tick();
      const f0 = objects(sim).find(o => o.type === "creep" && o.name === "f0")!;
      const f1 = objects(sim).find(o => o.type === "creep" && o.name === "f1")!;
      if (f0.x !== mouth.x || f0.y !== mouth.y || f1.x !== adj.x || f1.y !== adj.y) swaps++;
      assert.isAtMost(
        rangeTo(f1 as Tile, mouth),
        1,
        `idle filler f1 left range 1 of sacs[0].mouth (${mouth.x},${mouth.y}) to (${f1.x},${f1.y})`
      );
    }
    const intentCpu = (sim.intentCpuTotal ?? 0) - intent0;
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(swaps, 0, `idle fillers jostled/swapped on sacs[0].mouth for ${swaps}/20 ticks`);
    assert.isBelow(intentCpu, 0.5, `idle fillers wasted ${intentCpu.toFixed(2)} intent CPU over 20 idle ticks`);
  });

  it("plans fillerCount (2) fillers for an RCL8 3-spawn room instead of 4", () => {
    const pl = layout();
    const bank = pl.storage!;
    const exts = pl.extensions.slice(0, 60);
    const extraSpawns = pl.spawns.filter(s => s.x !== SPAWN.x || s.y !== SPAWN.y).slice(0, 2);
    assert.equal(extraSpawns.length, 2, "expected 2 reserved extra spawn tiles");

    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
      ...SOURCES.map((s, i) => ({ _id: `s${i}`, type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      ...extraSpawns.map((s, i) => ({ type: "spawn", name: `Spawn${i + 2}`, x: s.x, y: s.y, energy: 300 })),
      { type: "storage", x: bank.x, y: bank.y, energy: 100000 },
      ...exts.map(t => ({ type: "extension", x: t.x, y: t.y, level: 8, energy: 200 }))
    ]);

    sim.tick();
    const p = plan(sim, ROOM);
    const fillOp = p.ops.find(o => o.kind === "fill");
    const expected = fillerCount(fillerBody(12900, 12900)!, 12900, 3, 200, 6);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.exists(fillOp, "expected a fill op");
    assert.equal(fillOp!.target, expected, `expected ${expected} fillers for RCL8 3 spawns, got ${fillOp!.target}`);
    assert.equal(fillOp!.target, 2);
  });
});
