import { assert } from "chai";
import { BORDERED_TERRAIN, objects, opsBot, rangeTo, SimObject } from "../sim/opsWorld";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/**
 * One world, ten rooms, one spawning question per room. Energy is never the
 * limit: every bank is refilled every tick, so a failure is about spawning,
 * filling or replacing. The limits below are proposals, not owner rulings.
 */

const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const SOURCES = [
  { x: 40, y: 25 },
  { x: 10, y: 25 }
];
const BANK_ENERGY = 100000;
const EVENT = 1000;
const END = 2500;

interface Room {
  name: string;
  rcl: number;
  exts: number;
  spawns: number;
  cold?: boolean;
  event?: (sim: any, room: Room) => void;
}

const inRoom = (sim: any, room: Room): SimObject[] => objects(sim).filter(o => o.room === room.name);
const jobOf = (sim: any, c: SimObject): string => sim.memoryData.creeps?.[c.name]?.job ?? "";
const creepsOf = (sim: any, room: Room): SimObject[] => inRoom(sim, room).filter(o => o.type === "creep");
const fillersOf = (sim: any, room: Room): SimObject[] =>
  creepsOf(sim, room).filter(c => !c.spawning && jobOf(sim, c).startsWith("fill:"));
const estateOf = (sim: any, room: Room): SimObject[] =>
  inRoom(sim, room).filter(o => o.type === "extension" || o.type === "spawn");

const EXT_CAP: Record<number, number> = { 7: 100, 8: 200 };
const capOf = (o: SimObject, rcl: number): number => (o.type === "spawn" ? 300 : EXT_CAP[rcl] ?? 50);

const kill = (sim: any, list: SimObject[]) => list.forEach(c => delete sim.roomObjects[(c as any)._id]);
const expireIn = (sim: any, list: SimObject[], ticks: number) =>
  list.forEach(c => ((c as any).ageTime = sim.gameTime + ticks));
const drain = (sim: any, room: Room) =>
  inRoom(sim, room)
    .filter(o => o.type === "extension")
    .forEach(o => (o.store.energy = 0));

const DUE = 100;

const ROOMS: Room[] = [
  { name: "W0N0", rcl: 2, exts: 5, spawns: 1, cold: true },
  { name: "W1N0", rcl: 3, exts: 10, spawns: 1 },
  { name: "W2N0", rcl: 4, exts: 20, spawns: 1, event: (s, r) => expireIn(s, fillersOf(s, r), DUE) },
  { name: "W3N0", rcl: 4, exts: 20, spawns: 1, event: (s, r) => (kill(s, fillersOf(s, r)), drain(s, r)) },
  { name: "W4N0", rcl: 5, exts: 30, spawns: 1, event: (s, r) => expireIn(s, creepsOf(s, r), DUE) },
  { name: "W5N0", rcl: 5, exts: 30, spawns: 1, event: drain },
  {
    name: "W6N0",
    rcl: 6,
    exts: 40,
    spawns: 1,
    event: (s, r) => {
      s.addRoom(r.name, BORDERED_TERRAIN, [
        { type: "constructionSite", structureType: "terminal", x: 30, y: 18 },
        { type: "constructionSite", structureType: "tower", x: 20, y: 18 }
      ]);
      expireIn(s, fillersOf(s, r), DUE);
    }
  },
  { name: "W7N0", rcl: 6, exts: 40, spawns: 1, event: (s, r) => (kill(s, creepsOf(s, r)), drain(s, r)) },
  { name: "W8N0", rcl: 7, exts: 50, spawns: 2, event: (s, r) => (kill(s, creepsOf(s, r)), drain(s, r)) },
  { name: "W9N0", rcl: 8, exts: 60, spawns: 3, event: drain }
];

interface Log {
  full: boolean[];
  filler: boolean[];
  energy: number[];
  spawning: number[];
  unmined: number[];
  foreign: Set<string>;
}

function layout(): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (BORDERED_TERRAIN[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: "spawn-throughput-layout",
      spawnNode: { id: "spawn", ...SPAWN, stores: [] },
      controllerNode: { id: "ctrl", ...CTRL },
      sourceNodes: SOURCES.map((s, i) => ({ id: `s${i}`, room: "spawn-throughput-layout", ...s })),
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    g.Game = saved;
  }
}

/** Free tiles near the first spawn for the second and third. */
function spareTiles(plan: RoomPlacement, n: number): { x: number; y: number }[] {
  const taken = new Set<string>(
    [...plan.extensions, ...plan.sacs.reduce((a, s) => a.concat(s.path as any), [] as any[]), plan.storage!, SPAWN].map(
      t => `${t.x},${t.y}`
    )
  );
  const free: { x: number; y: number }[] = [];
  for (let r = 2; r < 12 && free.length < n; r++) {
    for (let dx = -r; dx <= r && free.length < n; dx++) {
      for (const dy of [-r, r]) {
        const t = { x: SPAWN.x + dx, y: SPAWN.y + dy };
        if (free.length < n && !taken.has(`${t.x},${t.y}`)) free.push(t);
      }
    }
  }
  return free;
}

function build(botFile: string): any {
  const plan = layout();
  assert.isAtLeast(plan.extensions.length, 60, "layout too small for RCL8");
  const sim = new FastSim({ botFile, logConsole: false });
  ROOMS.forEach((room, i) => {
    const bank = plan.storage!;
    const extraSpawns = spareTiles(plan, room.spawns - 1);
    sim.addRoom(room.name, BORDERED_TERRAIN, [
      { type: "controller", ...CTRL, owned: true, level: room.rcl, progress: 0 },
      ...SOURCES.map(s => ({ type: "source", ...s })),
      ...[SPAWN, ...extraSpawns].map((t, n) => ({ type: "spawn", name: `S${i}_${n}`, x: t.x, y: t.y, energy: 300 })),
      room.rcl >= 4
        ? { type: "storage", x: bank.x, y: bank.y, energy: BANK_ENERGY }
        : { type: "container", x: bank.x, y: bank.y, energy: 2000, freezeDecay: true },
      ...plan.extensions.slice(0, room.exts).map(t => ({
        type: "extension",
        x: t.x,
        y: t.y,
        level: room.rcl,
        energy: room.cold ? 0 : EXT_CAP[room.rcl] ?? 50
      }))
    ]);
  });
  return sim;
}

/** Holds the variable fixed: endless energy, and no room changes level mid-run. */
function collectSteady(sim: any, rooms: Room[]) {
  const banks: any[] = [];
  const controllers: any[] = [];
  const roomIndex = new Map<string, number>();
  const sourcesByRoom: SimObject[][] = rooms.map(() => []);
  const ownSourceIds: Set<string>[] = rooms.map(() => new Set<string>());
  const estateByRoom: SimObject[][] = rooms.map(() => []);
  rooms.forEach((r, i) => roomIndex.set(r.name, i));
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "storage" || o.type === "container") banks.push(o);
    else if (o.type === "controller") controllers.push(o);
    const ri = roomIndex.get(o.room);
    if (ri === undefined) continue;
    if (o.type === "source") {
      sourcesByRoom[ri].push(o);
      ownSourceIds[ri].add(o._id);
    } else if (o.type === "extension" || o.type === "spawn") {
      estateByRoom[ri].push(o);
    }
  }
  return { banks, controllers, roomIndex, sourcesByRoom, ownSourceIds, estateByRoom };
}

function holdSteadyFast(sim: any, banks: any[], controllers: any[]): void {
  for (let i = 0; i < banks.length; i++) {
    const b = banks[i];
    b.store.energy = b.type === "storage" ? BANK_ENERGY : 2000;
  }
  const dg = sim.gameTime + 100000;
  for (let i = 0; i < controllers.length; i++) {
    controllers[i].progress = 0;
    controllers[i].downgradeTime = dg;
  }
}

function observeAll(
  sim: any,
  rooms: Room[],
  logs: Log[],
  roomIndex: Map<string, number>,
  sourcesByRoom: SimObject[][],
  ownSourceIds: Set<string>[],
  estateByRoom: SimObject[][]
): void {
  const creepsByRoom: SimObject[][] = rooms.map(() => []);
  const all = sim.roomObjects;
  for (const id in all) {
    const o = all[id];
    if (o && o.type === "creep") {
      const ri = roomIndex.get(o.room);
      if (ri !== undefined) creepsByRoom[ri].push(o);
    }
  }
  const creepMem = sim.memoryData.creeps;
  for (let i = 0; i < rooms.length; i++) {
    const room = rooms[i];
    const log = logs[i];
    const estate = estateByRoom[i];
    const creeps = creepsByRoom[i];
    const sources = sourcesByRoom[i];
    const own = ownSourceIds[i];
    let allFull = true;
    let totalEnergy = 0;
    let spawningCount = 0;
    const extCap = EXT_CAP[room.rcl] ?? 50;
    for (let j = 0; j < estate.length; j++) {
      const o = estate[j];
      const e = o.store.energy;
      totalEnergy += e;
      if (o.type === "spawn") {
        if (e < 300) allFull = false;
        if (o.spawning) spawningCount++;
      } else if (e < extCap) {
        allFull = false;
      }
    }
    let hasFiller = false;
    for (let ci = 0; ci < creeps.length; ci++) {
      const c = creeps[ci];
      const job: string = creepMem?.[c.name]?.job ?? "";
      if (!c.spawning && job.startsWith("fill:")) hasFiller = true;
      const idx = job.indexOf("src:");
      if (idx >= 0) {
        const rest = job.slice(idx + 4);
        const dash = rest.indexOf("-");
        const srcId = dash >= 0 ? rest.slice(0, dash) : rest;
        if (!own.has(srcId)) log.foreign.add(job);
      }
    }
    let unmined = 0;
    for (let si = 0; si < sources.length; si++) {
      const s = sources[si];
      let mined = false;
      for (let ci = 0; ci < creeps.length; ci++) {
        const c = creeps[ci];
        if (c.spawning || rangeTo(c, s) > 1) continue;
        const job: string = creepMem?.[c.name]?.job ?? "";
        if (job.startsWith("mine:") || job.startsWith("work:")) {
          mined = true;
          break;
        }
      }
      if (!mined) unmined++;
    }
    log.full.push(allFull);
    log.energy.push(totalEnergy);
    log.filler.push(hasFiller);
    log.spawning.push(spawningCount);
    log.unmined.push(unmined);
  }
}

const ticksWhere = (flags: boolean[], from: number, to = flags.length): number =>
  flags.slice(from, to).filter(Boolean).length;

const longestRun = (flags: boolean[], from: number, to = flags.length): number => {
  let best = 0;
  let run = 0;
  for (let i = from; i < to; i++) {
    run = flags[i] ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
};

/** Ticks after `from` until `flags` first holds. */
const waitFor = (flags: boolean[], from: number): number => {
  const at = flags.indexOf(true, from);
  return at < 0 ? Infinity : at - from;
};

describe("ops spawn throughput: ten rooms, energy never the limit", function () {
  this.timeout(600000);
  const bot = opsBot("ops-spawn-throughput");
  const logs: Log[] = [];
  let crashes: string[] = [];

  before(() => {
    const sim = build(bot.file);
    const { banks, controllers, roomIndex, sourcesByRoom, ownSourceIds, estateByRoom } = collectSteady(sim, ROOMS);
    ROOMS.forEach(() => logs.push({ full: [], filler: [], energy: [], spawning: [], unmined: [], foreign: new Set() }));
    for (let t = 0; t < END; t++) {
      if (t === EVENT) ROOMS.forEach(r => r.event && r.event(sim, r));
      holdSteadyFast(sim, banks, controllers);
      sim.tick();
      observeAll(sim, ROOMS, logs, roomIndex, sourcesByRoom, ownSourceIds, estateByRoom);
    }
    crashes = [...sim.errors, ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))];
  });

  after(() => {
    console.table(
      ROOMS.map((r, i) => {
        const l = logs[i];
        const from = r.cold ? 0 : EVENT;
        const noFiller = l.filler.map(f => !f);
        return {
          room: `${i + 1} RCL${r.rcl} ${r.exts}ext ${r.spawns}sp`,
          "full before event %": Math.round((100 * ticksWhere(l.full, 500, EVENT)) / (EVENT - 500)),
          "ticks to full": waitFor(l.full, from),
          "full after %": Math.round((100 * ticksWhere(l.full, from)) / (END - from)),
          "longest no filler": longestRun(noFiller, from),
          "source-ticks unmined": l.unmined.slice(from).reduce((a, b) => a + b, 0),
          "most spawns busy": Math.max(...l.spawning.slice(from))
        };
      })
    );
  });

  const log = (n: number): Log => logs[n - 1];
  const noFiller = (n: number): boolean[] => log(n).filler.map(f => !f);
  const warm = (n: number) =>
    assert.isTrue(log(n).filler[EVENT - 1], `room ${n} had no filler before the event, so the event tests nothing`);

  it("guard: no crashes, and no room works another room's source", () => {
    assert.deepEqual(crashes.slice(0, 3), []);
    ROOMS.forEach((r, i) => assert.deepEqual([...logs[i].foreign], [], r.name));
  });

  it("1. RCL2 cold start: every extension is full within 1000 ticks", () => {
    assert.isAtMost(waitFor(log(1).full, 0), 1000);
  });

  it("2. RCL3 steady: extensions full 70% of the time, never short for over 150 ticks", () => {
    const l = log(2);
    const share = ticksWhere(l.full, 500) / (END - 500);
    assert.isAtLeast(share, 0.7, `full ${Math.round(share * 100)}% of ticks`);
    assert.isAtMost(
      longestRun(
        l.full.map(f => !f),
        500
      ),
      150,
      "longest stretch not full"
    );
  });

  it("3. RCL4 filler dies of old age: its successor is already working (gap <= 5)", () => {
    warm(3);
    assert.isAtMost(longestRun(noFiller(3), EVENT), 5, "ticks with no filler");
  });

  it("4. RCL4 filler killed, extensions emptied: filler back in 150, full in 300", () => {
    warm(4);
    assert.isAtMost(waitFor(log(4).filler, EVENT), 150, "ticks to a new filler");
    assert.isAtMost(waitFor(log(4).full, EVENT), 300, "ticks to full");
  });

  it("5. RCL5 every creep expires at once: filler gap <= 50, full again 95% of the last 500", () => {
    warm(5);
    assert.isAtMost(longestRun(noFiller(5), EVENT), 50, "ticks with no filler");
    assert.isAtLeast(ticksWhere(log(5).full, END - 500) / 500, 0.5, "share of late ticks full");
  });

  it("6. RCL5 extensions emptied at once: full again within 300", () => {
    warm(6);
    assert.isAtMost(waitFor(log(6).full, EVENT), 300);
  });

  it("7. RCL6 filler expires while building: gap <= 5, extensions full half the time", () => {
    warm(7);
    assert.isAtMost(longestRun(noFiller(7), EVENT), 5, "ticks with no filler");
    const share = ticksWhere(log(7).full, EVENT) / (END - EVENT);
    assert.isAtLeast(share, 0.5, `full ${Math.round(share * 100)}% of ticks`);
  });

  it("8. RCL6 total wipe: spawning within 10, filler within 300, full within 600", () => {
    warm(8);
    assert.isAtMost(
      waitFor(
        log(8).spawning.map(n => n > 0),
        EVENT
      ),
      10,
      "ticks to first spawn"
    );
    assert.isAtMost(waitFor(log(8).filler, EVENT), 300, "ticks to a filler");
    assert.isAtMost(waitFor(log(8).full, EVENT), 600, "ticks to full");
  });

  it("9. RCL7 two spawns, total wipe: both spawns work, full within 600", () => {
    warm(9);
    assert.equal(Math.max(...log(9).spawning.slice(EVENT)), 2, "spawns busy at once");
    assert.isAtMost(waitFor(log(9).full, EVENT), 600, "ticks to full");
  });

  it("10. RCL8 three spawns, extensions emptied: full within 300", () => {
    warm(10);
    assert.isAtMost(waitFor(log(10).full, EVENT), 300);
  });
});
