/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { addGrid, setGcl } = require("../sim/gridWorld");

const WEST = "W1N1";
const EAST = "W0N1";

const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

/** Two neighbours, both owned, both with a spawn. */
function twoHomes(botFile: string, eastExtra: object[] = [], westExtra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  for (const [room, spawn, extra] of [
    [WEST, "SpawnW", westExtra],
    [EAST, "SpawnE", eastExtra]
  ] as [string, string, object[]][]) {
    sim.addRoom(room, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", _id: `${room}a`, x: 15, y: 25 },
      { type: "source", _id: `${room}b`, x: 35, y: 25 },
      { type: "spawn", name: spawn, x: 25, y: 25, energy: 300 },
      ...extra
    ]);
  }
  return sim;
}

describe("ops: many owned rooms", function () {
  this.timeout(120000);
  const bot = opsBot("ops-many-rooms");

  it("a creep standing in another owned room keeps its own room's job", () => {
    const hauler = { type: "creep", name: "h", body: ["carry", "carry", "move", "move"], x: 5, y: 25 };
    const miner = { type: "creep", name: "m", body: ["work", "work", "move"], x: 14, y: 25 };
    const sim = twoHomes(bot.file, [hauler], [miner]);
    const job = `haul:src:${WEST}a->spawn:${WEST}`;
    sim.memoryData.creeps = {
      h: { job, opRoom: WEST },
      m: { job: `mine:src:${WEST}a`, opRoom: WEST, arrived: true }
    };
    runFor(sim, 5, () => assert.equal(sim.memoryData.creeps.h.job, job));
  });

  it("an owned room with a spawn builds its own sites, and no other room does", () => {
    const site = { type: "constructionSite", structureType: "extension", x: 30, y: 30 };
    const sim = twoHomes(bot.file, [site]);
    const builtFrom = new Set<string>();
    runFor(sim, 700, () => {
      for (const room of [WEST, EAST]) {
        for (const op of sim.memoryData.opsPlans?.[room]?.ops ?? []) {
          if (op.kind === "build" && op.inputs.site.room === EAST) builtFrom.add(room);
        }
      }
    });
    assert.deepEqual([...builtFrom], [EAST]);
  });

  it("a colony nearer to a young neighbour is still mined and built by the room settling it, with one crew", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const room = (name: string, extra: object[], level: number) =>
      sim.addRoom(name, OPEN, [
        { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
        { type: "source", _id: `${name}a`, x: 15, y: 25 },
        { type: "source", _id: `${name}b`, x: 35, y: 25 },
        ...extra
      ]);
    room(
      "W2N1",
      [{ type: "spawn", name: "Old", x: 25, y: 25, energy: 300 }, ...extensions(20, { energy: 50, level: 4 })],
      4
    );
    room("W1N1", [{ type: "spawn", name: "Young", x: 25, y: 25, energy: 300 }], 2);
    room("W0N1", [], 1);
    const settlers = new Set<string>();
    runFor(sim, 1200, () => {
      for (const o of objects(sim)) {
        // Endless energy: the only limit on hiring is the headcount.
        if (o.room === "W2N1" && (o.type === "spawn" || o.type === "extension"))
          o.store.energy = o.type === "spawn" ? 300 : 50;
        const job: string = (o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job) || "";
        if (job.startsWith("mine:src:W0N1") && o.name.endsWith("Old")) settlers.add(o.name);
      }
    });
    assert.isAtLeast(settlers.size, 1, "nobody mines for the new spawn");
    assert.isAtMost(settlers.size, 2 * 2, `miners hired for two sources in 1200 ticks: ${settlers.size}`);
  });

  it("when a nearer room takes over a colony, both rooms replan at once and nobody hires a second miner", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const room = (name: string, extra: object[], level: number, sources: object[]) =>
      sim.addRoom(name, OPEN, [
        { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
        ...sources,
        ...extra
      ]);
    const two = (name: string) => [
      { type: "source", _id: `${name}a`, x: 15, y: 25 },
      { type: "source", _id: `${name}b`, x: 35, y: 25 }
    ];
    const grown = extensions(7, { energy: 50, level: 3 });
    room(
      "W2N1",
      [
        { type: "spawn", name: "Old", x: 25, y: 25, energy: 300 },
        ...extensions(10, { energy: 50, level: 3 }),
        ...towers(3)
      ],
      3,
      two("W2N1")
    );
    room("W1N1", [{ type: "spawn", name: "Young", x: 25, y: 25, energy: 300 }, ...grown.slice(0, 5)], 2, two("W1N1"));
    room("W0N1", [], 1, [{ type: "source", _id: "W0N1a", x: 15, y: 25 }]);
    const mine = "mine:src:W0N1a";
    const miners = (): any[] =>
      objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === mine);
    const settles = (home: string): boolean => plan(sim, home).ops.some((op: any) => op.id === mine);
    const step = (): void => {
      sim.tick();
      // Endless energy: the only limit on hiring is the headcount.
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
    };
    const settled = (): boolean => miners().some(c => c.room === "W0N1" && sim.memoryData.creeps[c.name].arrived);
    // Its own crew complete, its spawn idle and its plan fresh: a stale order would be filled at once.
    let idle = 0;
    const ready = (): boolean => settled() && idle > 10 && plan(sim, "W2N1").tick === sim.gameTime - 1;
    for (let t = 0; t < 1200 && !ready(); t++) {
      step();
      idle = objects(sim).some(o => o.name === "Old" && o.spawning) ? 0 : idle + 1;
    }
    assert.isTrue(ready(), "the far room never has its colony mined and its spawn idle");
    assert.isTrue(settles("W2N1"), "the far room is not the one settling");
    const before = miners().map(c => c.name);

    objects(sim).find(o => o.type === "controller" && o.room === "W1N1")!.level = 3;
    sim.addRoomObjects("W1N1", grown.slice(5));
    step();
    const planned = { near: settles("W1N1"), far: settles("W2N1") };
    for (let t = 0; t < 40; t++) step();
    assert.deepEqual(
      miners().map(c => c.name),
      before,
      "a second miner was hired for a mined source"
    );
    assert.deepEqual(planned, { near: true, far: false }, "the plans lag the handover");
    assert.isBelow(plan(sim, "W1N1").tick, sim.gameTime - 1, "replans every tick");
    assert.equal(sim.errors.length, 0);
  });

  const claimersOf = (gcl: number, setup: (sim: any) => void, claim: boolean): string[] => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    addGrid(sim, 2, 1, { home: "W1N0", gcl, claim, level: 4, extra: extensions(20, { energy: 50, level: 4 }) });
    setup(sim);
    const claimers = new Set<string>();
    runFor(sim, 1000, () => {
      for (const c of objects(sim)) {
        if (c.type === "creep" && String(sim.memoryData.creeps?.[c.name]?.job).startsWith("claim:"))
          claimers.add(c.name);
      }
    });
    assert.equal(sim.errors.length, 0);
    return [...claimers];
  };

  for (const [when, spoil] of [
    ["plans", (sim: any, room: string) => [sim.memoryData.opsPlans[room], "tick"]],
    ["works", (sim: any, room: string) => [sim.memoryData.opsLedger, room]]
  ] as [string, (sim: any, room: string) => [any, string]][]) {
    it(`a room that throws while it ${when} stops nobody else, and says which room it was`, () => {
      const rooms = ["W0N1", "W2N1", "W4N1"];
      const sim = new FastSim({ botFile: bot.file, logConsole: false });
      for (const room of rooms) {
        sim.addRoom(room, BORDERED_TERRAIN, [
          { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
          { type: "source", _id: `${room}a`, x: 15, y: 25 },
          { type: "spawn", name: `Spawn${room}`, x: 25, y: 25, energy: 300 }
        ]);
      }
      runFor(sim, 100);
      const booked = (room: string): number => {
        const { start, ticks } = sim.memoryData.opsLedger[room];
        return start + ticks;
      };
      for (const bad of rooms) {
        const others = rooms.filter(r => r !== bad);
        const before = others.map(booked);
        const [holder, key] = spoil(sim, bad);
        const value = holder[key];
        const boom = () => {
          throw new Error("spoiled");
        };
        Object.defineProperty(holder, key, { configurable: true, enumerable: false, get: boom, set: boom });
        sim.consoleLines.length = 0;
        runFor(sim, 5);
        Object.defineProperty(holder, key, { configurable: true, enumerable: true, writable: true, value });
        assert.deepEqual(
          others.map(booked),
          before.map(t => t + 5),
          `${bad} stopped another room`
        );
        const errors = sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
        assert.lengthOf(errors, 5);
        assert.isTrue(
          errors.every((l: string) => l.includes(bad)),
          errors[0]
        );
      }
    });
  }

  it("a room at its GCL hires no claimer", () => {
    assert.isEmpty(claimersOf(1, () => undefined, true));
  });

  it("with GCL to spare a claimer is hired, unless claiming is switched off", () => {
    assert.isNotEmpty(
      claimersOf(2, sim => delete sim.memoryData.claimRooms, false),
      "claims nothing by itself"
    );
    assert.isEmpty(
      claimersOf(2, () => undefined, false),
      "claims although switched off"
    );
  });

  describe("a foe among us", () => {
    const beside = (extra: object[]): any => {
      const sim = new FastSim({ botFile: bot.file, logConsole: false });
      sim.addRoom(WEST, OPEN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
        { type: "source", _id: "west", x: 15, y: 25 },
        { type: "spawn", name: "SpawnW", x: 25, y: 25, energy: 300 },
        ...extensions(20, { energy: 50, level: 4 })
      ]);
      sim.addRoom(EAST, OPEN, [
        { type: "controller", _id: "eastCtrl", x: 25, y: 10, owned: true, level: 4, progress: 0 },
        { type: "source", _id: "east", x: 15, y: 25 },
        ...extra
      ]);
      setGcl(sim, 2);
      sim.users.foe = { _id: "foe", username: "foe" };
      sim.memoryData.opsFoes = { foe: 1 };
      sim.addRoomObjects(EAST, [
        { type: "creep", name: "raider", x: 40, y: 40, body: ["ranged_attack", "move"], user: "foe" }
      ]);
      return sim;
    };
    const holds = (sim: any): boolean => objects(sim).some(o => o._id === "eastCtrl" && o.user === sim.user._id);

    it("a room without a spawn is given up, left alone for long, and tried again when the attack is long past", () => {
      const sim = beside([]);
      runFor(sim, 3);
      assert.isFalse(holds(sim), "still held");
      sim.roomObjects = Object.fromEntries(Object.entries(sim.roomObjects).filter(([, o]: any) => o.name !== "raider"));
      let back = false;
      runFor(sim, 3000, () => (back = back || holds(sim)));
      assert.isFalse(back, "claimed again");
      sim.memoryData.opsRooms[EAST].foeAt -= 1000000;
      runFor(sim, 1000, () => (back = back || holds(sim)));
      assert.isTrue(back, "never tried again");
    });

    it("a room whose spawn stands is held", () => {
      const sim = beside([{ type: "spawn", name: "SpawnE", x: 25, y: 25, energy: 300 }]);
      runFor(sim, 20);
      assert.isTrue(holds(sim));
    });

    it("a room with a storage is held, spawn or no spawn", () => {
      const sim = beside([{ type: "storage", x: 28, y: 25, store: { energy: 5000 } }]);
      runFor(sim, 20);
      assert.isTrue(holds(sim));
    });
  });

  it("a room with GCL to spare claims its neighbour, builds it a spawn, and the new room levels itself", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    addGrid(sim, 2, 1, {
      home: "W1N0",
      gcl: 2,
      claim: true,
      level: 4,
      extra: extensions(20, { energy: 50, level: 4 })
    });
    const at: Record<string, number> = {};
    const mark = (what: string, done: boolean): void => {
      if (done && at[what] === undefined) at[what] = sim.gameTime;
    };
    for (let t = 0; t < 5000 && at.levelled === undefined; t++) {
      sim.tick();
      const child = objects(sim).filter(o => o.room === "W0N0");
      const ctrl = child.find(o => o.type === "controller")!;
      mark("claimed", Boolean(ctrl.user));
      mark(
        "spawn",
        child.some(o => o.type === "spawn")
      );
      mark("levelled", ctrl.level >= 2);
    }
    const first = objects(sim).find(o => o.room === "W0N0" && o.type === "spawn");
    assert.notMatch(String(first?.name), /^W0N0-spawn/, "the first spawn is named as an extra one");
    const seen = JSON.stringify(at);
    assert.isBelow(at.claimed ?? Infinity, 1500, `claimed late: ${seen}`);
    assert.isBelow(at.spawn ?? Infinity, 4000, `spawn late: ${seen}`);
    assert.isBelow(at.levelled ?? Infinity, 4500, `child stalls: ${seen}`);
    const loopErrors = sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
    assert.deepEqual(loopErrors.slice(0, 1), []);
  });
});
