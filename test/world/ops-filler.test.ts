import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { fillerBody } from "../../src/sizing";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCES = [{ x: 40, y: 25 }, { x: 10, y: 25 }];

interface Tile {
  x: number;
  y: number;
}

const cheb = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const at = (t: Tile) => `${t.x},${t.y}`;

/** The layout the bot itself will compute for this room. */
function layout(roomName = "layout-only", built: { storage?: Tile; link?: Tile } = {}): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = { cpu: { getUsed: () => 0 }, map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (TERRAIN[y][x] === "#" ? 1 : 0) }) } };
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: {
        id: "spawn",
        ...SPAWN,
        stores: built.storage ? [{ structureType: "storage", pos: built.storage }] : [],
        link: built.link ? { pos: built.link } : undefined
      },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: roomName, ...s })),
      occupiedPositions: new Set<number>([built.storage, built.link].filter(Boolean).map(t => t!.x * 50 + t!.y)),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

function world(botFile: string, extensions: Tile[], bank: Tile, opts: { level?: number; bankObject?: object } = {}) {
  const level = opts.level ?? 3;
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", ...CTRL, owned: true, level, progress: 0 },
    ...SOURCES.map(s => ({ type: "source", ...s })),
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    opts.bankObject ?? { type: "container", x: bank.x, y: bank.y, energy: 2000, freezeDecay: true },
    ...extensions.map(t => ({ type: "extension", x: t.x, y: t.y, level, energy: 0 }))
  ]);
  return sim;
}

const objects = (sim: any, type: string): any[] => (Object.values(sim.roomObjects) as any[]).filter(o => o.type === type);
const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
const fillers = (sim: any) => objects(sim, "creep").filter(c => jobOf(sim, c.name).startsWith("fill:"));
const extensionsFull = (sim: any) => objects(sim, "extension").every(e => e.store.energy === 50);

describe("ops extension filler", function () {
  this.timeout(120000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-filler-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("the layout does not move once the bank storage and core link stand", () => {
    const g = global as any;
    g.STRUCTURE_STORAGE = "storage";
    const first = layout("fresh");
    const later = layout("rebuilt", { storage: first.storage!, link: first.spawnLink! });
    assert.deepEqual(later.sacs, first.sacs);
  });

  it("starts its paths at a storage that already stands somewhere else", () => {
    const storage = { x: SPAWN.x, y: SPAWN.y + 2 };
    const plan = layout("legacy", { storage });
    assert.deepEqual([plan.storage!.x, plan.storage!.y], [storage.x, storage.y]);
    for (const sac of plan.sacs) assert.equal(cheb(sac.path[0], storage), 1);
  });

  it("a filler is hired and walks the sac's fixed path to fill it", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 10);
    const bank = plan.storage!;
    const sim = world(botFile, exts, bank);
    const lanes = new Set<string>();
    for (const sac of plan.sacs) for (const t of sac.path) lanes.add(at(t));

    let hired = false;
    let delivered = 0;
    const held = new Map<string, number>();
    let onLane = false;
    const strays: string[] = [];
    for (let i = 0; i < 2000; i++) {
      sim.tick();
      for (const f of fillers(sim)) {
        if (f.spawning) continue;
        if (!hired) {
          hired = true;
          const body = fillerBody(800, 800)!;
          assert.isAtMost(f.body.length, body.carry + body.move, "no bigger than the sizing module derives");
        }
        const spent = (held.get(f.name) ?? 0) - f.store.energy;
        if (spent > 0 && objects(sim, "extension").some(e => cheb(e, f) === 1)) delivered += spent;
        held.set(f.name, f.store.energy);
        if (lanes.has(at(f))) onLane = true;
        else if (onLane && cheb(f, bank) > 2 && cheb(f, SPAWN) > 1) strays.push(at(f));
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(hired, "no filler was ever hired");
    assert.isTrue(onLane, "the filler never used the sac path");
    assert.isAbove(delivered, 1000, "energy the filler itself put into extensions");
    assert.deepEqual(strays, [], "the filler wandered off its path and the core");
  });

  it("extensions laid out some other way still get filled", () => {
    const bank = layout().storage!;
    const exts = Array.from({ length: 10 }, (_, i) => ({ x: 16 + i * 2, y: 35 }));
    const sim = world(botFile, exts, bank);
    let visited = false;
    let filled = false;
    for (let i = 0; i < 1500; i++) {
      sim.tick();
      if (fillers(sim).some(f => exts.some(e => cheb(e, f) === 1))) visited = true;
      if (visited && extensionsFull(sim)) filled = true;
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(visited, "the filler never went to them");
    assert.isTrue(filled);
  });

  it("haulers leave the extensions to a live filler, and take them back when it dies", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 10);
    const bank = plan.storage!;
    const sim = world(botFile, exts, bank);
    const held = new Map<string, number>();
    const prevPos = new Map<string, { x: number; y: number }>();
    const stored = () => objects(sim, "extension").reduce((sum, e) => sum + e.store.energy, 0);

    let fillerSeen = false;
    let haulerDeliveries = 0;
    for (let i = 0; i < 2500; i++) {
      const alive = fillers(sim).some(f => !f.spawning);
      for (const c of objects(sim, "creep")) prevPos.set(c.name, { x: c.x, y: c.y });
      sim.tick();
      fillerSeen = fillerSeen || alive;
      for (const c of objects(sim, "creep")) {
        const spent = (held.get(c.name) ?? 0) - c.store.energy;
        const haul = /^(haul|roadHaul):/.test(jobOf(sim, c.name));
        const pos = prevPos.get(c.name) ?? c;
        if (alive && haul && spent > 0 && cheb(pos, bank) > 1 && exts.some(e => cheb(e, pos) === 1)) haulerDeliveries++;
        held.set(c.name, c.store.energy);
      }
    }
    assert.isTrue(fillerSeen, "no filler was ever hired");
    assert.equal(haulerDeliveries, 0, "a hauler wandered into the extensions");

    // Kill every filler for good: the extensions must still fill.
    for (const e of objects(sim, "extension")) e.store.energy = 0;
    let refilled = 0;
    for (let i = 0; i < 600; i++) {
      for (const f of fillers(sim)) delete sim.roomObjects[f._id];
      sim.tick();
      refilled = Math.max(refilled, stored());
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(refilled, 200, "nothing filled the extensions without a filler");
  });

  for (const phase of ["storage", "constructionSite"]) {
    it(`keeps the extensions filled from a ${phase} on the bank tile`, () => {
      const plan = layout();
      const exts = plan.extensions.slice(0, 20);
      const bank = plan.storage!;
      const tile =
        phase === "storage"
          ? { type: "storage", x: bank.x, y: bank.y, energy: 5000 }
          : { type: "constructionSite", x: bank.x, y: bank.y, structureType: "storage" };
      const sim = world(botFile, exts, bank, { level: 4, bankObject: tile });
      let full = 0;
      let fillerTicks = 0;
      for (let i = 0; i < 3000; i++) {
        sim.tick();
        if (i < 2000) continue;
        if (fillers(sim).some(f => !f.spawning)) fillerTicks++;
        if (extensionsFull(sim)) full++;
      }
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      assert.isAbove(fillerTicks, 800, "a filler serves them");
      assert.isAbove(full, 300, "ticks with every extension full");
    });
  }
});
