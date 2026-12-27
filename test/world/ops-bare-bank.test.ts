import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { fillerBody } from "../../src/sizing";
import { BORDERED_TERRAIN, opsBot } from "../sim/opsWorld";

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

const cheb = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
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
      roomName: "bare-bank-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "bare-bank-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

const roomObjs = (sim: any, type: string): any[] =>
  (Object.values(sim.roomObjects) as any[]).filter(o => o && o.room === ROOM && o.type === type);

const findCreep = (sim: any, name: string): any => roomObjs(sim, "creep").find(c => c.name === name);

const pileEnergyAt = (sim: any, pos: Tile, maxRange = 2): number =>
  roomObjs(sim, "energy")
    .filter(p => cheb(p, pos) <= maxRange)
    .reduce((sum, p) => sum + (p.energy ?? 0), 0);

describe("ops bare-bank builder raid, scrap-load filler, and wait classification", function () {
  this.timeout(120000);
  const bot = opsBot("ops-bare-bank");
  const fillerSpec = fillerBody(1300, 1300)!;
  const fillerParts = bodyOf({ carry: fillerSpec.carry, move: fillerSpec.move });
  const fillerCap = fillerSpec.carry * 50;

  it("prevents 3 waiting builders from stripping a 300e bare-bank drop below refillNeed on the same tick", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const site = { x: 28, y: 28, structureType: "extension" };
    const siteId = `${ROOM}:${site.x},${site.y}:${site.structureType}`;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      // 2 empty extensions => refillNeed = 100e. Bare 300e pile at bank leaves 200e surplus.
      ...exts.map((t, i) => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: i < 2 ? 0 : 50 })),
      { type: "constructionSite", ...site },
      { type: "energy", x: bank.x, y: bank.y, energy: 300 },
      { type: "creep", name: "b0", x: bank.x - 1, y: bank.y, body: bodyOf({ work: 3, carry: 3, move: 3 }), energy: 0 },
      { type: "creep", name: "b1", x: bank.x + 1, y: bank.y, body: bodyOf({ work: 3, carry: 3, move: 3 }), energy: 0 },
      { type: "creep", name: "b2", x: bank.x, y: bank.y - 1, body: bodyOf({ work: 3, carry: 3, move: 3 }), energy: 0 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: 35, y: 25, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      b0: { job: `build:${siteId}`, opRoom: ROOM, arrived: true, d: false },
      b1: { job: `build:${siteId}`, opRoom: ROOM, arrived: true, d: false },
      b2: { job: `build:${siteId}`, opRoom: ROOM, arrived: true, d: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    sim.tick();

    const remaining = pileEnergyAt(sim, bank, 1);
    const taken = ["b0", "b1", "b2"].reduce((s, n) => s + (findCreep(sim, n)?.store.energy ?? 0), 0);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(
      remaining,
      100,
      `3 builders stripped the 300e bare-bank drop to ${remaining}e (took ${taken}e) despite refillNeed=100e`
    );
  });

  it("holds a single builder back when a bare-bank pickup would dip below refillNeed", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const site = { x: 28, y: 28, structureType: "extension" };
    const siteId = `${ROOM}:${site.x},${site.y}:${site.structureType}`;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 100 },
      ...exts.map(t => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: 50 })),
      { type: "constructionSite", ...site },
      // refillNeed = 200e, bare pile = 300e, builder free = 150e => pickup would leave only 150e < 200e.
      { type: "energy", x: bank.x, y: bank.y, energy: 300 },
      { type: "creep", name: "b0", x: bank.x - 1, y: bank.y, body: bodyOf({ work: 3, carry: 3, move: 3 }), energy: 0 },
      { type: "creep", name: "b1", x: bank.x + 1, y: bank.y, body: bodyOf({ work: 3, carry: 3, move: 3 }), energy: 0 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: 35, y: 25, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      b0: { job: `build:${siteId}`, opRoom: ROOM, arrived: true, d: false },
      b1: { job: `build:${siteId}`, opRoom: ROOM, arrived: true, d: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    sim.tick();

    const remaining = pileEnergyAt(sim, bank, 1);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(remaining, 200, `builders stripped 300e bare-bank drop to ${remaining}e below refillNeed=200e`);
  });

  for (const scrap of [38, 82]) {
    it(`keeps a ${fillerCap}e-cap filler waiting at the bare bank instead of walking a sac with a ${scrap}e scrap`, () => {
      const plan = layout();
      const exts = plan.extensions.slice(0, 20);
      const bank = plan.storage!;
      const sim = new FastSim({ botFile: bot.file, logConsole: false });
      sim.addRoom(ROOM, BORDERED_TERRAIN, [
        { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
        { _id: "s0", type: "source", ...SOURCES[0] },
        { _id: "s1", type: "source", ...SOURCES[1] },
        { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
        ...exts.map((t, i) => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: i < 4 ? 50 : 0 })),
        { type: "energy", x: bank.x, y: bank.y, energy: scrap },
        { type: "creep", name: "f0", x: bank.x - 1, y: bank.y, body: fillerParts, energy: 0 },
        { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
        { type: "creep", name: "h0", x: 35, y: 25, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
      ]);
      sim.memoryData.creeps = {
        f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
        m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
        h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
      };

      let maxRangeFromBank = 0;
      let sawDepart = false;
      for (let t = 1; t <= 8; t++) {
        sim.tick();
        const f = findCreep(sim, "f0");
        assert.exists(f);
        if (sim.memoryData.creeps.f0.d) sawDepart = true;
        maxRangeFromBank = Math.max(maxRangeFromBank, cheb(f, bank));
      }
      const f = findCreep(sim, "f0");
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      assert.isAtMost(
        maxRangeFromBank,
        1,
        `${fillerCap}e-cap filler departed bare bank with ${scrap}e scrap (maxRange=${maxRangeFromBank}, sawDepart=${sawDepart}, d=${sim.memoryData.creeps.f0.d}, energy=${f.store.energy})`
      );
      assert.isFalse(
        sawDepart,
        `${fillerCap}e-cap filler flipped d=true with only ${scrap}e scrap while 16 extensions need 800e`
      );
    });
  }

  it("still departs early with a partial load when carried energy covers the entire remaining refillNeed", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      ...exts.map((t, i) => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: i === exts.length - 1 ? 0 : 50 })),
      { type: "energy", x: bank.x, y: bank.y, energy: 82 },
      { type: "creep", name: "f0", x: bank.x - 1, y: bank.y, body: fillerParts, energy: 0 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: SOURCES[0].x - 3, y: SOURCES[0].y, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    const busySpawn = roomObjs(sim, "spawn")[0];
    busySpawn.spawning = { name: "busy", needTime: 50, spawnTime: sim.gameTime + 50 };
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    const lastExt = exts[exts.length - 1];
    let sawDepart = false;
    let filled = false;
    for (let t = 1; t <= 25; t++) {
      sim.tick();
      if (sim.memoryData.creeps.f0?.d) sawDepart = true;
      const extObj = roomObjs(sim, "extension").find(e => e.x === lastExt.x && e.y === lastExt.y);
      if (extObj && extObj.store.energy === 50) {
        filled = true;
        break;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(sawDepart, "filler never flipped d=true with 82e when the last empty extension only needed 50e");
    assert.isTrue(filled, "filler failed to fill the last empty extension with 82e");
  });

  it("still delivers a partial bare-bank load when spawn urgently needs >= 50e", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 100 },
      ...exts.map((t, i) => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: i < 4 ? 50 : 0 })),
      { type: "energy", x: bank.x, y: bank.y, energy: 82 },
      { type: "creep", name: "f0", x: bank.x - 1, y: bank.y, body: fillerParts, energy: 0 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: SOURCES[0].x - 3, y: SOURCES[0].y, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    let spawnFed = false;
    for (let t = 1; t <= 10; t++) {
      sim.tick();
      const sp = roomObjs(sim, "spawn")[0];
      if ((sp.store?.energy ?? 0) >= 182 || sp.spawning) {
        spawnFed = true;
        break;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(spawnFed, "filler held 82e at bare bank while Spawn1 sat urgently at 100/300");
  });

  it("does not detour off an extension sac for a 2e spawn top-up while extensions sit empty", () => {
    const plan = layout();
    const sac0 = plan.sacs[0];
    const startIdx = Math.min(3, sac0.path.length - 2);
    const startTile = sac0.path[startIdx];
    const startSpawnDist = cheb(startTile, SPAWN);
    const bank = plan.storage!;
    const exts = plan.extensions.slice(0, 20);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 298 },
      ...exts.map(t => ({
        type: "extension",
        x: t.x,
        y: t.y,
        level: 4,
        energy: cheb(t, SPAWN) <= startSpawnDist ? 50 : 0
      })),
      { type: "creep", name: "f0", x: startTile.x, y: startTile.y, body: fillerParts, energy: 250 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: SOURCES[0].x - 3, y: SOURCES[0].y, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    let retreatedToSpawn = false;
    let filledExtension = false;
    for (let t = 1; t <= 4; t++) {
      sim.tick();
      const f = findCreep(sim, "f0");
      if (sim.memoryData.creeps.f0.toSpawn || (f && cheb(f, sac0.path[0]) < cheb(startTile, sac0.path[0]) && cheb(f, SPAWN) < startSpawnDist)) {
        retreatedToSpawn = true;
      }
      if (f && f.store.energy < 250 && roomObjs(sim, "extension").some(e => cheb(e, f) <= 1 && e.store.energy > 0)) {
        filledExtension = true;
      }
    }
    const f = findCreep(sim, "f0");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isFalse(
      retreatedToSpawn,
      `filler detoured off sac toward Spawn1 (298/300) for a 2e top-up while extensions sat empty (pos=${f.x},${f.y}, bank=${bank.x},${bank.y})`
    );
    assert.isTrue(filledExtension, `filler never filled an empty extension in 4t (pos=${f.x},${f.y}, energy=${f.store.energy})`);
  });

  it("still tops up a 2e spawn deficit when no extensions need energy", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 298 },
      ...exts.map(t => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: 50 })),
      { type: "creep", name: "f0", x: bank.x, y: bank.y - 1, body: fillerParts, energy: 50 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: SOURCES[0].x - 3, y: SOURCES[0].y, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true, toSpawn: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    let toppedUp = false;
    for (let t = 1; t <= 10; t++) {
      sim.tick();
      const sp = roomObjs(sim, "spawn")[0];
      if ((sp.store?.energy ?? 0) === 300 || sp.spawning) {
        toppedUp = true;
        break;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(toppedUp, "filler failed to top up Spawn1 (298/300) when all extensions were already full");
  });

  it("classifies empty-bank fill waiting ticks as wait instead of jam", () => {
    const plan = layout();
    const exts = plan.extensions.slice(0, 20);
    const bank = plan.storage!;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { _id: "s1", type: "source", ...SOURCES[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      ...exts.map((t, i) => ({ type: "extension", x: t.x, y: t.y, level: 4, energy: i < 10 ? 50 : 0 })),
      { type: "creep", name: "f0", x: bank.x - 1, y: bank.y, body: fillerParts, energy: 0 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 5, move: 3 }), energy: 0 },
      { type: "creep", name: "h0", x: SOURCES[0].x - 3, y: SOURCES[0].y, body: bodyOf({ carry: 8, move: 8 }), energy: 0 }
    ]);
    sim.memoryData.creeps = {
      f0: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    for (let t = 0; t < 20; t++) sim.tick();

    const row = sim.memoryData.opsLedger?.[ROOM]?.rows?.[`fill:spawn:${ROOM}`];
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.exists(row, "no ledger row recorded for fill op");
    assert.equal(row.jamTicks, 0, `empty-bank fill ticks were classified as jam (jam=${row.jamTicks}, wait=${row.waitTicks})`);
    assert.isAtLeast(row.waitTicks, 15, `expected waiting fill ticks to count as wait (wait=${row.waitTicks}, jam=${row.jamTicks})`);
  });

  it("a hauler unloads beside the bank tile when another player's creep stands on it", () => {
    const bank = layout().storage!;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 2, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 2, move: 1 }) },
      { type: "creep", name: "h0", x: bank.x, y: bank.y - 1, body: bodyOf({ carry: 4, move: 4 }), energy: 200 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true }
    };
    sim.users.foe = { _id: "foe", username: "foe" };
    sim.addRoomObjects(ROOM, [{ type: "creep", name: "stranger", ...bank, body: ["move"], user: "foe" }]);

    for (let t = 0; t < 5; t++) sim.tick();

    assert.deepEqual(
      sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")),
      []
    );
    assert.isBelow(findCreep(sim, "h0")?.store.energy ?? 0, 200, "the hauler waits for the stranger");
  });

  it("a hauler that feeds the spawn first still unloads when another player's creep stands on the bank tile", () => {
    const bank = layout().storage!;
    const between = [-1, 0, 1]
      .flatMap(dx => [-1, 0, 1].map(dy => ({ x: SPAWN.x + dx, y: SPAWN.y + dy })))
      .find(t => cheb(t, SPAWN) === 1 && cheb(t, bank) === 1)!;
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: 2, progress: 0 },
      { _id: "s0", type: "source", ...SOURCES[0] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 250 },
      { type: "creep", name: "m0", x: SOURCES[0].x - 1, y: SOURCES[0].y, body: bodyOf({ work: 2, move: 1 }) },
      { type: "creep", name: "h0", ...between, body: bodyOf({ carry: 4, move: 4 }), energy: 200 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true }
    };
    sim.users.foe = { _id: "foe", username: "foe" };
    sim.addRoomObjects(ROOM, [{ type: "creep", name: "stranger", ...bank, body: ["move"], user: "foe" }]);

    for (let t = 0; t < 5; t++) sim.tick();

    assert.deepEqual(
      sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")),
      []
    );
    assert.isBelow(findCreep(sim, "h0")?.store.energy ?? 0, 150, "the hauler waits for the stranger");
  });
});
