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
const SOURCE_ID = "src0_nopath";
const EXTENSIONS_AT_RCL5 = 30;

interface Tile {
  x: number;
  y: number;
}

const cheb = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const keyOf = (t: Tile) => `${t.x},${t.y}`;

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "nopath-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "nopath-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

const bodyOf = (parts: Record<string, number>): string[] =>
  Object.entries(parts).reduce<string[]>((out, [part, n]) => out.concat(Array(n).fill(part)), []);

function ringAround(center: Tile): Tile[] {
  const tiles: Tile[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      tiles.push({ x: center.x + dx, y: center.y + dy });
    }
  }
  return tiles;
}

describe("ops filler skips unreachable needy extensions", function () {
  this.timeout(60000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-filler-nopath-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  const objects = (sim: any, type: string): any[] =>
    (Object.values(sim.roomObjects) as any[]).filter(o => o && o.room === ROOM && o.type === type);

  function baseSim(plan: RoomPlacement, exts: Tile[], fillerPos: Tile): any {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom(ROOM, TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
      { _id: SOURCE_ID, type: "source", ...SOURCES[0] },
      ...SOURCES.slice(1).map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: plan.storage!.x, y: plan.storage!.y, energy: 5000 },
      ...exts.map(t => ({
        type: "extension",
        x: t.x,
        y: t.y,
        level: 5,
        energy: 50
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
        x: fillerPos.x,
        y: fillerPos.y,
        body: bodyOf({ carry: 8, move: 8 }),
        energy: 400
      }
    ]);
    sim.memoryData.creeps = {
      mine_1_Spawn1: { job: `mine:src:${SOURCE_ID}`, opRoom: ROOM, arrived: true },
      haul_1_Spawn1: { job: `haul:src:${SOURCE_ID}->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      fill_1_Spawn1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false }
    };
    return sim;
  }

  function wallOff(sim: any, target: Tile): void {
    const wallTiles = ringAround(target);
    for (const e of objects(sim, "extension").filter(o => cheb(o, target) === 1)) {
      delete sim.roomObjects[e._id];
    }
    sim.addRoomObjects(
      ROOM,
      wallTiles.map(t => ({ type: "constructedWall", x: t.x, y: t.y, hits: 10000, hitsMax: 10000 }))
    );
  }

  function keepOnlyTargetsNeedy(sim: any, blocked: Tile, reachable: Tile): void {
    const sp = objects(sim, "spawn")[0];
    if (sp) {
      sp.store.energy = 300;
      sp.spawning = { name: "hold", needTime: 999, remainingTime: 999 };
    }
    const targets = new Set([keyOf(blocked), keyOf(reachable)]);
    for (const e of objects(sim, "extension")) {
      if (!targets.has(`${e.x},${e.y}`)) e.store.energy = 50;
    }
  }

  function fullExtSet(plan: RoomPlacement, required: Tile[]): Tile[] {
    const chosen: Tile[] = [...required];
    const seen = new Set(chosen.map(keyOf));
    const pool = plan.sacs.reduce<Tile[]>((all, s) => all.concat(s.extensions), []);
    for (const t of pool) {
      if (chosen.length >= EXTENSIONS_AT_RCL5) break;
      const k = keyOf(t);
      if (seen.has(k)) continue;
      seen.add(k);
      chosen.push(t);
    }
    return chosen;
  }

  function runScenario(plan: RoomPlacement, blocked: Tile, reachable: Tile, fillerStart: Tile, maxTicks: number): number {
    const sim = baseSim(plan, fullExtSet(plan, [blocked, reachable]), fillerStart);
    sim.tick();
    assert.equal(sim.memoryData.creeps.fill_1_Spawn1.job, `fill:spawn:${ROOM}`);
    wallOff(sim, blocked);
    for (const e of objects(sim, "extension")) {
      if ((e.x === blocked.x && e.y === blocked.y) || (e.x === reachable.x && e.y === reachable.y)) {
        e.store.energy = 0;
      }
    }
    keepOnlyTargetsNeedy(sim, blocked, reachable);

    let filledAt = -1;
    for (let t = 1; t <= maxTicks && filledAt < 0; t++) {
      sim.tick();
      assert.equal(sim.memoryData.creeps.fill_1_Spawn1.job, `fill:spawn:${ROOM}`);
      const target = objects(sim, "extension").find(e => e.x === reachable.x && e.y === reachable.y);
      if (target && target.store.energy === 50) filledAt = t;
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    return filledAt;
  }

  it("skips a walled-off needy sac extension and fills a reachable sac extension", () => {
    const plan = layout();
    const sac0 = plan.sacs[0];
    const blockedExt = sac0.extensions[0];
    const reachExt =
      plan.sacs
        .slice(1)
        .reduce<Tile[]>((all, s) => all.concat(s.extensions), [])
        .find(t => cheb(t, blockedExt) >= 4) ?? sac0.extensions.find(t => cheb(t, blockedExt) >= 4)!;
    assert.isOk(reachExt, "expected a reachable extension far from blockedExt");

    const fillerStart = { x: plan.storage!.x, y: plan.storage!.y };
    assert.isAtLeast(cheb(fillerStart, blockedExt), 2);
    assert.isAtLeast(cheb(fillerStart, reachExt), 2);

    const filledAt = runScenario(plan, blockedExt, reachExt, fillerStart, 40);
    assert.isAbove(filledAt, 0, "filler froze on walled-off sac extension instead of filling reachable extension");
  });

  it("falls back via findClosestByPath when the nearest stray needy extension is walled off", () => {
    const plan = layout();
    const taken = new Set<string>();
    for (const s of plan.sacs) {
      for (const t of s.path) taken.add(keyOf(t));
      for (const t of s.extensions) taken.add(keyOf(t));
    }
    const blockedStray = { x: 25, y: 38 };
    const reachStray = { x: 25, y: 44 };
    const fillerStart = { x: 25, y: 35 };
    assert.isFalse(taken.has(keyOf(blockedStray)), "blockedStray should be off sacs");
    assert.isFalse(taken.has(keyOf(reachStray)), "reachStray should be off sacs");
    assert.isBelow(cheb(fillerStart, blockedStray), cheb(fillerStart, reachStray));

    const filledAt = runScenario(plan, blockedStray, reachStray, fillerStart, 40);
    assert.isAbove(filledAt, 0, "filler froze on walled-off stray extension instead of falling back by path");
  });

  it("skips a walled-off closer sac extension and falls back to a reachable stray extension", () => {
    const plan = layout();
    const sac0 = plan.sacs[0];
    const blockedExt = sac0.extensions[0];
    const reachStray = { x: 25, y: 44 };
    const startCandidate = [
      { x: blockedExt.x + 2, y: blockedExt.y },
      { x: blockedExt.x - 2, y: blockedExt.y },
      { x: blockedExt.x, y: blockedExt.y + 2 },
      { x: blockedExt.x, y: blockedExt.y - 2 }
    ].find(t => cheb(t, SPAWN) >= 1 && cheb(t, blockedExt) === 2 && cheb(t, reachStray) > 2)!;
    assert.isOk(startCandidate);
    assert.isBelow(cheb(startCandidate, blockedExt), cheb(startCandidate, reachStray));

    const filledAt = runScenario(plan, blockedExt, reachStray, startCandidate, 50);
    assert.isAbove(filledAt, 0, "filler froze on closer walled-off sac extension instead of reaching stray extension");
  });
});
