/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runFilling, runTeller } from "../../src/ops/ops";
import { computeRoomPlacement } from "../../src/ops/placement";
import { BORDERED_TERRAIN, objects, opsBot, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const POST = { x: 26, y: 26 };
const at = (x: number, y: number) => ({ x, y, roomName: ROOM });

function store(energy: number, capacity: number) {
  return { energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity };
}

function structure(structureType: string, x: number, y: number, energy: number, capacity: number) {
  return { structureType, pos: at(x, y), store: store(energy, capacity) };
}

function tellerTick(opts: {
  ttl: number;
  carried?: number;
  carryCap?: number;
  spawn?: number;
  link?: number;
  ctrlLink?: number;
  bank?: number;
}): { intents: string[]; retired: boolean } {
  const g = global as any;
  const saved = g.Game;
  g.Game = { cpu: { getUsed: () => 0 } };
  const spawn = structure("spawn", 25, 25, opts.spawn ?? 300, 300);
  const link = structure("link", 27, 25, opts.link ?? 0, 800);
  const bank = structure("storage", 25, 27, opts.bank ?? 5000, 1000000);
  const names = new Map<object, string>([
    [spawn, "spawn"],
    [link, "link"],
    [bank, "bank"]
  ]);
  const intents: string[] = [];
  const memory: any = {};
  const creep = {
    pos: at(POST.x, POST.y),
    room: { name: ROOM },
    memory,
    store: store(opts.carried ?? 0, opts.carryCap ?? 800),
    ticksToLive: opts.ttl,
    transfer: (t: object) => (intents.push(`transfer ${names.get(t)!}`), 0),
    withdraw: (t: object) => (intents.push(`withdraw ${names.get(t)!}`), 0),
    moveTo: () => (intents.push("move"), 0),
    move: () => (intents.push("move"), 0)
  };
  const hub = { room: ROOM, link, stores: [bank], refills: (opts.spawn ?? 300) < 300 ? [spawn] : [] };
  const ctrl = { link: structure("link", 25, 10, opts.ctrlLink ?? 800, 800) };
  try {
    runTeller(hub as any, ctrl as any, creep as any);
    return { intents, retired: Boolean(memory.retired) };
  } finally {
    g.Game = saved;
  }
}

function fillerTick(opts: {
  ttl: number;
  carried?: number;
  carryCap?: number;
  pos?: { x: number; y: number };
  needy?: any[];
  bankEnergy?: number;
  pileEnergy?: number;
  d?: boolean;
}): { intents: string[]; retired: boolean } {
  const g = global as any;
  const saved = g.Game;
  const savedPos = g.RoomPosition;
  g.Game = { cpu: { getUsed: () => 0 } };
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  const bank = structure("storage", 25, 25, opts.bankEnergy ?? 50000, 1000000);
  const pile =
    (opts.pileEnergy ?? 0) > 0
      ? { pos: at(25, 24), amount: opts.pileEnergy!, resourceType: "energy" }
      : undefined;
  const pos = opts.pos ?? { x: 25, y: 26 };
  const intents: string[] = [];
  const memory: any = { d: opts.d ?? false };
  const creep = {
    name: "f0",
    pos: {
      ...at(pos.x, pos.y),
      getRangeTo: (p: { x: number; y: number }) => Math.max(Math.abs(pos.x - p.x), Math.abs(pos.y - p.y))
    },
    room: {
      name: ROOM,
      getTerrain: () => ({ get: () => 0 }),
      lookForAt: () => []
    },
    memory,
    store: store(opts.carried ?? 0, opts.carryCap ?? 400),
    ticksToLive: opts.ttl,
    fatigue: 0,
    transfer: (t: any) => (intents.push(`transfer ${t.structureType}`), 0),
    withdraw: (t: any) => (intents.push(`withdraw ${t.structureType}`), 0),
    pickup: () => (intents.push("pickup pile"), 0),
    moveTo: (t: any) => (intents.push(`moveTo ${t.x ?? t.pos?.x},${t.y ?? t.pos?.y}`), 0),
    move: () => (intents.push("move"), 0)
  };
  const hub = {
    id: `spawn:${ROOM}`,
    room: ROOM,
    x: 24,
    y: 25,
    bank: { x: 25, y: 25 },
    stores: [bank],
    piles: pile ? [pile] : [],
    refills: opts.needy ?? []
  };
  try {
    runFilling(hub as any, [], new Set(), creep as any);
    return { intents, retired: Boolean(memory.retired) };
  } finally {
    g.Game = saved;
    g.RoomPosition = savedPos;
  }
}

describe("ops fill and teller TTL retirement guard", function () {
  this.timeout(120000);
  const bot = opsBot("ops-fill-teller-ttl");

  it("stops a dying teller (ttl<=2) from withdrawing from spawnLink or storage", () => {
    assert.deepEqual(tellerTick({ ttl: 1, link: 776 }), { intents: [], retired: true });
    assert.deepEqual(tellerTick({ ttl: 2, link: 776 }), { intents: [], retired: true });
    assert.deepEqual(tellerTick({ ttl: 1, ctrlLink: 0, bank: 50000 }), { intents: [], retired: true });
    assert.deepEqual(tellerTick({ ttl: 2, spawn: 100, bank: 50000 }), { intents: [], retired: true });
    assert.deepEqual(tellerTick({ ttl: 3, link: 776 }), { intents: ["withdraw link"], retired: false });
  });

  it("flushes a dying teller's held energy into storage when the preferred target cannot take it all", () => {
    // ttl=1, ctrlLink low, spawnLink already full -> must flush to bank instead of stalling.
    assert.deepEqual(tellerTick({ ttl: 1, carried: 776, ctrlLink: 0, link: 800 }), {
      intents: ["transfer bank"],
      retired: false
    });
    // ttl=1, ctrlLink low, spawnLink only has 200 free -> must flush all 776 to bank instead of burying 576.
    assert.deepEqual(tellerTick({ ttl: 1, carried: 776, ctrlLink: 0, link: 600 }), {
      intents: ["transfer bank"],
      retired: false
    });
    // ttl=2, ctrlLink low, spawnLink completely full -> flush to bank immediately.
    assert.deepEqual(tellerTick({ ttl: 2, carried: 776, ctrlLink: 0, link: 800 }), {
      intents: ["transfer bank"],
      retired: false
    });
    // ttl=2, spawn needs 100 and teller holds 776 -> still feeds spawn first (ttl=1 can flush remainder).
    assert.deepEqual(tellerTick({ ttl: 2, carried: 776, spawn: 200, ctrlLink: 0, link: 0 }), {
      intents: ["transfer spawn"],
      retired: false
    });
  });

  it("prevents a dying idle filler from topping up and flushes held energy back to storage", () => {
    // Idle at storage with ttl<=10 and empty -> must not withdraw or pick up.
    assert.deepEqual(fillerTick({ ttl: 5, carried: 0, needy: [] }), { intents: [], retired: true });
    assert.deepEqual(fillerTick({ ttl: 1, carried: 0, needy: [], pileEnergy: 300, pos: { x: 25, y: 24 } }), {
      intents: [],
      retired: true
    });
    // Idle at storage with ttl=8 holding 400e -> must deposit back into storage.
    assert.deepEqual(fillerTick({ ttl: 8, carried: 400, needy: [], d: true }), {
      intents: ["transfer storage"],
      retired: false
    });
    // Idle range 2 from storage with ttl=8 holding 400e -> must walk toward storage.
    const moved = fillerTick({ ttl: 8, carried: 400, needy: [], pos: { x: 25, y: 27 }, d: true });
    assert.isFalse(moved.retired);
    assert.match(moved.intents[0] ?? "", /^move(To)?/, `expected move toward storage, got ${JSON.stringify(moved)}`);
    // Idle part-loaded filler must not top up from storage either.
    assert.deepEqual(fillerTick({ ttl: 6, carried: 200, needy: [], d: false }), {
      intents: ["transfer storage"],
      retired: false
    });
  });

  it("never refills a filler at ttl<=2 but does not starve adjacent spawns/extensions at ttl=15", () => {
    const adjExt = structure("extension", 25, 27, 0, 50);
    const farExt = structure("extension", 30, 30, 0, 50);

    // ttl=1/2 empty with needy -> never withdraw.
    assert.deepEqual(fillerTick({ ttl: 1, carried: 0, needy: [adjExt] }), { intents: [], retired: true });
    assert.deepEqual(fillerTick({ ttl: 2, carried: 0, needy: [adjExt] }), { intents: [], retired: true });

    // ttl=15 holding energy with an adjacent extension -> still fills it!
    assert.deepEqual(fillerTick({ ttl: 15, carried: 200, needy: [adjExt], d: true }), {
      intents: ["transfer extension"],
      retired: false
    });
    // ttl=15 empty with needy -> still withdraws!
    assert.deepEqual(fillerTick({ ttl: 15, carried: 0, needy: [adjExt] }), {
      intents: ["withdraw storage"],
      retired: false
    });

    // ttl=1 holding 400e next to storage with ext only needing 50e -> flush all 400e to storage.
    assert.deepEqual(fillerTick({ ttl: 1, carried: 400, needy: [adjExt], d: true }), {
      intents: ["transfer storage"],
      retired: false
    });
    // ttl=1 holding 50e next to storage with ext needing 50e -> still fills ext (0 buried).
    assert.deepEqual(fillerTick({ ttl: 1, carried: 50, needy: [adjExt], d: true }), {
      intents: ["transfer extension"],
      retired: false
    });
    // ttl=2 holding 400e next to storage with only unreachable far ext -> flush all 400e to storage.
    assert.deepEqual(fillerTick({ ttl: 2, carried: 400, needy: [farExt], d: true }), {
      intents: ["transfer storage"],
      retired: false
    });
  });

  it("in FastSim: ttl=1 teller and dying idle filler expire empty without burying energy", () => {
    const g = global as any;
    const saved = g.Game;
    g.Game = {
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (BORDERED_TERRAIN[y][x] === "#" ? 1 : 0) }) }
    };
    const pl = computeRoomPlacement({
      roomName: "ttl-retire-layout",
      spawnNode: { id: "spawn", x: 25, y: 25, stores: [] },
      controllerNode: { id: "ctrl", x: 25, y: 10 },
      sourceNodes: [{ id: "s0", room: "ttl-retire-layout", x: 40, y: 25 }],
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
    g.Game = saved;

    const bank = pl.storage!;
    const spawnLink = pl.spawnLink!;
    const ctrlLink = { x: 25, y: 12 };
    const post = pl.tellerPost!;
    const sac0 = pl.sacs[0];
    const exts = pl.extensions.slice(0, 60).filter(
      e => !(e.x === spawnLink.x && e.y === spawnLink.y) && !(e.x === bank.x && e.y === bank.y) && !(e.x === post.x && e.y === post.y)
    );

    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
      { _id: "s0", type: "source", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: bank.x, y: bank.y, energy: 50000 },
      { type: "link", x: spawnLink.x, y: spawnLink.y, energy: 776 },
      { type: "link", x: ctrlLink.x, y: ctrlLink.y, energy: 800 },
      ...exts.map(e => ({ type: "extension", x: e.x, y: e.y, level: 8, energy: 200 })),
      { type: "creep", name: "t1", x: post.x, y: post.y, body: Array(16).fill("carry"), ttl: 1, energy: 0 },
      {
        type: "creep",
        name: "f1",
        x: sac0.path[sac0.mouth].x,
        y: sac0.path[sac0.mouth].y,
        body: [...Array(8).fill("carry"), ...Array(8).fill("move")],
        ttl: 5,
        energy: 0
      },
      {
        type: "creep",
        name: "f2",
        x: bank.x + 1,
        y: bank.y,
        body: [...Array(8).fill("carry"), ...Array(8).fill("move")],
        ttl: 6,
        energy: 400
      }
    ]);
    const sp = objects(sim).find(o => o.type === "spawn")!;
    sp.spawning = { name: "busy", needTime: 100, remainingTime: 100 };
    sim.memoryData.creeps = {
      t1: { job: `haul:spawn:${ROOM}->spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false },
      f2: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true }
    };

    const lastEnergy = new Map<string, number>([
      ["t1", 0],
      ["f1", 0],
      ["f2", 400]
    ]);
    const buried: Record<string, number> = {};
    runUntil(sim, 10, () => {
      for (const name of ["t1", "f1", "f2"]) {
        const c = objects(sim).find(o => o.type === "creep" && o.name === name);
        if (c) lastEnergy.set(name, c.store.energy);
        else if (!(name in buried)) buried[name] = lastEnergy.get(name)!;
      }
      return Object.keys(buried).length === 3;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(buried.t1, 0, "ttl=1 teller withdrew from spawnLink and died carrying energy");
    assert.equal(buried.f1, 0, "dying idle filler topped up from storage and died carrying energy");
    assert.equal(buried.f2, 0, "dying idle full filler failed to flush energy back to storage");
    const sl = objects(sim).find(o => o.type === "link" && o.x === spawnLink.x && o.y === spawnLink.y)!;
    assert.equal(sl.store.energy, 776, "spawnLink energy disappeared into tombstone");
  });
});
