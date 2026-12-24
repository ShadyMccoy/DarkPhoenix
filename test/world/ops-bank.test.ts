import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const SPAWN = { x: 25, y: 25 };

const extensions = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    type: "extension",
    x: 14 + (i % 10) * 2,
    y: 33 + Math.floor(i / 10) * 2,
    energy: 0
  }));

function world(botFile: string, level: number, exts: number, extra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(exts),
    ...extra
  ]);
  return sim;
}

interface Obj {
  type: string;
  structureType?: string;
  x: number;
  y: number;
}

function find(sim: any, type: string): Obj | undefined {
  return (Object.values(sim.roomObjects) as Obj[]).find(
    o => o.type === type || (o.type === "constructionSite" && o.structureType === type)
  );
}

function runUntil(sim: any, ticks: number, done: () => unknown): boolean {
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    if (done()) return true;
  }
  return false;
}

const fromSpawn = (o: Obj) => Math.max(Math.abs(o.x - SPAWN.x), Math.abs(o.y - SPAWN.y));

describe("ops core bank", function () {
  this.timeout(120000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-bank-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({
      entryPoints: ["src/ops/main.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: botFile
    });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("the first container is the bank beside the spawn", () => {
    const sim = world(botFile, 2, 5);
    assert.isTrue(runUntil(sim, 1500, () => find(sim, "container")));
    assert.equal(fromSpawn(find(sim, "container")!), 2);
  });

  it("storage takes over the bank container's tile", () => {
    const early = world(botFile, 2, 5);
    assert.isTrue(runUntil(early, 1500, () => find(early, "container")));
    const bank = find(early, "container")!;

    const later = world(botFile, 4, 20, [{ type: "container", x: bank.x, y: bank.y, energy: 500 }]);
    assert.isTrue(runUntil(later, 6000, () => find(later, "storage")));
    const storage = find(later, "storage")!;
    assert.deepEqual([storage.x, storage.y], [bank.x, bank.y]);
  });

  it("before the container exists, surplus piles up on the bank tile", () => {
    const early = world(botFile, 2, 5);
    assert.isTrue(runUntil(early, 1500, () => find(early, "container")));
    const bank = find(early, "container")!;

    const sim = world(botFile, 1, 0);
    const held: Record<string, number> = {};
    runUntil(sim, 2000, () => {
      for (const o of Object.values(sim.roomObjects) as (Obj & { energy?: number })[]) {
        if (o.type !== "energy" || fromSpawn(o) > 4) continue;
        held[`${o.x},${o.y}`] = (held[`${o.x},${o.y}`] ?? 0) + (o.energy ?? 0);
      }
      return false;
    });
    const total = Object.values(held).reduce((a, b) => a + b, 0);
    assert.isAbove(total, 0, "no surplus ever reached the spawn");
    assert.isAbove((held[`${bank.x},${bank.y}`] ?? 0) / total, 0.8, JSON.stringify(held));
  });

  it("haulers keep delivering while storage is being built on the bank tile", () => {
    const early = world(botFile, 2, 5);
    assert.isTrue(runUntil(early, 1500, () => find(early, "container")));
    const bank = find(early, "container")!;

    const sim = world(botFile, 4, 20, [{ type: "container", x: bank.x, y: bank.y, energy: 500 }]);
    assert.isTrue(runUntil(sim, 6000, () => find(sim, "storage")));
    runUntil(sim, 2000, () => false);
    const left = (Object.values(sim.roomObjects) as (Obj & { energy?: number })[])
      .filter(o => o.type === "energy")
      .reduce((sum, o) => sum + (o.energy ?? 0), 0);
    assert.isBelow(left, 2000, "energy left lying around");
  });
});
