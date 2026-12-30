/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const OUTPOST = "W10N1";
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps?.[c.name]?.job ?? "");
const crew = (sim: any, kind: string): any[] =>
  objects(sim).filter(o => o.type === "creep" && jobOf(sim, o).startsWith(`${kind}:`));

const LOOP_ERRORS = (sim: any): string[] => sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));

/** Keeps spawns, extensions, storages, and towers stocked so construction and hiring are never energy-starved. */
const stock = (sim: any): void => {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = o.storeCapacityResource?.energy ?? 200;
    if (o.type === "storage") o.store.energy = Math.max(o.store.energy ?? 0, 50000);
    if (o.type === "tower") o.store.energy = 1000;
  }
};

const wild = (id: string): object[] => [
  { type: "controller", x: 25, y: 10 },
  { type: "source", _id: id, x: 35, y: 25 }
];

const outpost = (spawnName = "SpawnOut"): object[] => [
  { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
  { type: "source", _id: "out_src", x: 15, y: 25 },
  { type: "spawn", name: spawnName, x: 25, y: 25, energy: 300 }
];

function rcl8Home(
  botFile: string,
  others: Record<string, object[]>,
  opts: { withObserver?: boolean; fog?: boolean } = {}
) {
  const sim = new FastSim({ botFile, logConsole: false, fog: opts.fog ?? true });
  // Complete RCL8 infrastructure with 2 sources (20 e/t > 15 e/t upgrade cap) so the planner
  // has surplus energy to place and build STRUCTURE_OBSERVER immediately.
  const homeObjects: object[] = [
    { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
    { type: "source", _id: "home1", x: 15, y: 25 },
    { type: "source", _id: "home2", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "spawn", name: "Spawn2", x: 27, y: 25, energy: 300 },
    { type: "spawn", name: "Spawn3", x: 25, y: 27, energy: 300 },
    { type: "storage", x: 23, y: 25, energy: 50000 },
    { type: "terminal", x: 23, y: 27, energy: 10000 },
    { type: "container", x: 16, y: 24, energy: 2000, freezeDecay: true },
    { type: "container", x: 34, y: 24, energy: 2000, freezeDecay: true },
    { type: "container", x: 25, y: 12, energy: 2000, freezeDecay: true },
    { type: "link", x: 17, y: 24, energy: 0 },
    { type: "link", x: 33, y: 24, energy: 0 },
    { type: "link", x: 23, y: 12, energy: 0 },
    { type: "link", x: 23, y: 24, energy: 0 },
    ...Array.from({ length: 6 }, (_, i) => ({ type: "tower", x: 20 + i, y: 20, energy: 1000 })),
    ...extensions(60, { energy: 200, level: 8 })
  ];
  if (opts.withObserver) {
    homeObjects.push({ type: "observer", _id: "obs1", x: 40, y: 25 });
  }
  sim.addRoom(HOME, OPEN, homeObjects);
  for (const [name, things] of Object.entries(others)) sim.addRoom(name, OPEN, things);
  return sim;
}

describe("ops observer", function () {
  this.timeout(120000);
  const bot = opsBot("ops-observer");

  it("RCL8 room with 60 extensions places and builds STRUCTURE_OBSERVER and observes unseen rooms within range 10", () => {
    const sim = rcl8Home(
      bot.file,
      { W2N1: wild("obs_near") },
      { withObserver: false, fog: true }
    );

    let builtObserver: any;
    assert.isTrue(
      runUntil(sim, 2000, () => {
        stock(sim);
        builtObserver = objects(sim).find(o => o.type === "observer" && o.room === HOME);
        return Boolean(builtObserver);
      }),
      `observer was never built; sites=${JSON.stringify(
        objects(sim)
          .filter(o => o.type === "constructionSite")
          .map(o => ({ type: o.structureType, x: o.x, y: o.y, p: o.progress, t: o.progressTotal }))
      )}`
    );
    assert.equal(builtObserver.hits, 500);
    assert.equal(builtObserver.hitsMax, 500);

    // Add an owned outpost at W10N1 whose unseen neighbor W11N1 is linear distance 10 from W1N1.
    // The freshly built observer should cover W11N1 via 1-tick vision with zero scouts spawned.
    sim.addRoom(OUTPOST, OPEN, outpost());
    sim.addRoom("W11N1", OPEN, wild("obs_edge"));
    const scoutsBefore = new Set(crew(sim, "scout").map(c => c.name));
    const newScouts = new Set<string>();
    const creepsInEdge = new Set<string>();
    assert.isTrue(
      runUntil(sim, 100, () => {
        stock(sim);
        for (const c of crew(sim, "scout")) if (!scoutsBefore.has(c.name)) newScouts.add(c.name);
        for (const o of objects(sim)) if (o.type === "creep" && o.room === "W11N1") creepsInEdge.add(o.name);
        return (sim.memoryData.opsRooms?.W11N1?.seen ?? 0) > 0 && Boolean(sim.memoryData.opsWorld?.["src:obs_edge"]);
      }),
      `W11N1 never recorded via observer: ${JSON.stringify({
        W11N1: sim.memoryData.opsRooms?.W11N1,
        worldKeys: Object.keys(sim.memoryData.opsWorld ?? {})
      })}`
    );
    assert.isEmpty([...creepsInEdge], "expected W11N1 to be observed, not entered by a creep");
    assert.isEmpty([...newScouts], "expected no new scout to be spawned after observer was built");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("built observer observes unseen rooms up to linear distance 10 without spawning any scout", () => {
    // MAX_ROOMS_APART is 3, so W2N1..W4N1 are watched by W1N1 (dist 1..3) and W11N1 (dist 10) is watched by W10N1.
    const sim = rcl8Home(
      bot.file,
      {
        W2N1: wild("s2"),
        W3N1: [],
        W4N1: wild("s4"),
        [OUTPOST]: outpost(),
        W11N1: wild("s11")
      },
      { withObserver: true, fog: true }
    );
    const hiredScouts = new Set<string>();
    const entered = new Set<string>();
    const targetRooms = ["W2N1", "W3N1", "W4N1", "W11N1"];

    assert.isTrue(
      runUntil(sim, 100, () => {
        stock(sim);
        for (const c of crew(sim, "scout")) hiredScouts.add(c.name);
        for (const o of objects(sim)) {
          if (o.type === "creep" && targetRooms.includes(o.room)) entered.add(`${o.name}@${o.room}`);
        }
        return (
          targetRooms.every(r => (sim.memoryData.opsRooms?.[r]?.seen ?? 0) > 0) &&
          Boolean(sim.memoryData.opsWorld?.["src:s2"]) &&
          Boolean(sim.memoryData.opsWorld?.["src:s4"]) &&
          Boolean(sim.memoryData.opsWorld?.["src:s11"])
        );
      }),
      `not all <=10 rooms observed: ${JSON.stringify(
        Object.fromEntries(targetRooms.map(r => [r, sim.memoryData.opsRooms?.[r]?.seen]))
      )}`
    );
    assert.equal(hiredScouts.size, 0, `expected zero scouts, got: ${[...hiredScouts].join(",")}`);
    assert.isEmpty([...entered], `expected zero creeps entering observed rooms, got: ${[...entered].join(",")}`);
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("room at linear distance 11 is NOT observed (ERR_NOT_IN_RANGE) and remains in unseen for scouting", () => {
    // Part A: direct Screeps-spec validation of observeRoom return codes.
    const probeCode = `
      module.exports.loop = function () {
        const obs = Game.getObjectById("obs1");
        const obs7 = Game.getObjectById("obs7");
        const obsFoe = Game.getObjectById("obsFoe");
        Memory.probe = {
          tick: Game.time,
          visible: Object.keys(Game.rooms).sort(),
          dist10: obs ? obs.observeRoom("W11N1") : null,
          dist11: obs ? obs.observeRoom("W12N1") : null,
          invalid: obs ? obs.observeRoom("bad_room") : null,
          rcl7: obs7 ? obs7.observeRoom("W2N1") : null,
          foe: obsFoe ? obsFoe.observeRoom("W2N1") : null
        };
      };
    `;
    const probe = new FastSim({ botCode: probeCode, fog: true });
    probe.users.foe = { _id: "foe", username: "foe" };
    probe.addRoom(HOME, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 8 },
      { type: "observer", _id: "obs1", x: 40, y: 25 }
    ]);
    probe.addRoom("W2N1", OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7 },
      { type: "observer", _id: "obs7", x: 40, y: 25 }
    ]);
    probe.addRoom("W3N1", OPEN, [
      { type: "controller", x: 25, y: 10, user: "foe", level: 8 },
      { type: "observer", _id: "obsFoe", x: 40, y: 25, user: "foe" },
      { type: "creep", name: "watcher", x: 10, y: 10, body: ["move"] }
    ]);
    probe.addRoom("W11N1", OPEN, wild("d10"));
    probe.addRoom("W12N1", OPEN, wild("d11"));
    probe.tick();
    assert.equal(probe.memoryData.probe.dist10, 0, "OK for linear distance 10");
    assert.equal(probe.memoryData.probe.dist11, -9, "ERR_NOT_IN_RANGE for linear distance 11");
    assert.equal(probe.memoryData.probe.invalid, -10, "ERR_INVALID_ARGS for invalid room name");
    assert.equal(probe.memoryData.probe.rcl7, -14, "ERR_RCL_NOT_ENOUGH for RCL 7");
    assert.equal(probe.memoryData.probe.foe, -1, "ERR_NOT_OWNER for foe observer");
    assert.deepEqual(probe.errors, []);

    // Part B: end-to-end bot under fog: W11N1 (dist 10) is observed, W12N1 (dist 11) stays unseen for a scout.
    const sim = rcl8Home(
      bot.file,
      {
        [OUTPOST]: outpost(),
        W11N1: wild("d10"),
        W12N1: wild("d11")
      },
      { withObserver: true, fog: true }
    );
    const scoutLooks = new Set<string>();
    assert.isTrue(
      runUntil(sim, 100, () => {
        stock(sim);
        for (const c of crew(sim, "scout")) {
          const look = sim.memoryData.creeps?.[c.name]?.look;
          if (look) scoutLooks.add(look);
        }
        return (sim.memoryData.opsRooms?.W11N1?.seen ?? 0) > 0 && scoutLooks.has("W12N1");
      }),
      `expected W11N1 seen and W12N1 assigned to a scout; opsRooms=${JSON.stringify({
        W11N1: sim.memoryData.opsRooms?.W11N1,
        W12N1: sim.memoryData.opsRooms?.W12N1
      })}, scoutLooks=${JSON.stringify([...scoutLooks])}`
    );
    assert.isDefined(sim.memoryData.opsWorld?.["src:d10"], "W11N1 source should be recorded via observer");
    assert.isUndefined(sim.memoryData.opsRooms?.W12N1?.seen, "W12N1 must not be observed from W1N1");
    assert.isUndefined(sim.memoryData.opsWorld?.["src:d11"], "W12N1 source must not be recorded without a scout");
    assert.notInclude([...scoutLooks], "W11N1", "W11N1 should be observed, not scouted");
    assert.deepEqual(LOOP_ERRORS(sim), []);
  });

  it("fog: true exposes observed room with 1-tick lag, last valid call wins, clears after 1 tick, and persists across snapshots", () => {
    const code = `
      module.exports.loop = function () {
        const obs = Game.getObjectById("obs1");
        const visible = Object.keys(Game.rooms).sort();
        Memory.log = Memory.log || [];
        Memory.log.push({ tick: Game.time, visible });
        const step = Memory.actions && Memory.actions[Game.time];
        if (obs && Array.isArray(step)) {
          Memory.results = step.map(r => obs.observeRoom(r));
        }
      };
    `;
    const sim = new FastSim({ botCode: code, fog: true });
    sim.addRoom(HOME, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 8 },
      { type: "observer", _id: "obs1", x: 40, y: 25 }
    ]);
    sim.addRoom("W10N1", OPEN, wild("r10"));
    sim.addRoom("W11N1", OPEN, wild("r11"));
    sim.addRoom("W12N1", OPEN, wild("r12"));
    sim.memoryData.actions = {
      1: ["W10N1", "W11N1", "W12N1"], // W11N1 wins (last valid), W12N1 fails with ERR_NOT_IN_RANGE
      3: ["W11N1"]
    };

    sim.tick(); // tick 1
    assert.deepEqual(sim.memoryData.log[0].visible, ["W1N1"]);
    assert.deepEqual(sim.memoryData.results, [0, 0, -9]);

    sim.tick(); // tick 2: sees W11N1 only (1-tick lag, W10N1 overwritten, W12N1 rejected)
    assert.deepEqual(sim.memoryData.log[1].visible, ["W11N1", "W1N1"]);

    sim.tick(); // tick 3: W11N1 cleared after 1 tick; queues W11N1 again for snapshot test
    assert.deepEqual(sim.memoryData.log[2].visible, ["W1N1"]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "obs-snap-"));
    const snapPath = path.join(tmpDir, "snap.json");
    try {
      sim.saveSnapshot(snapPath);
      const restored = FastSim.loadSnapshot(snapPath, { botCode: code, fog: true });
      restored.tick(); // tick 4: restored observedRooms still exposes W11N1
      assert.deepEqual(restored.memoryData.log[3].visible, ["W11N1", "W1N1"]);
      restored.tick(); // tick 5: clears again
      assert.deepEqual(restored.memoryData.log[4].visible, ["W1N1"]);

      // Backward compatibility: snapshot without observedRooms defaults cleanly.
      const legacy = JSON.parse(fs.readFileSync(snapPath, "utf8"));
      delete legacy.observedRooms;
      const legacyPath = path.join(tmpDir, "legacy.json");
      fs.writeFileSync(legacyPath, JSON.stringify(legacy));
      const fromLegacy = FastSim.loadSnapshot(legacyPath, { botCode: code, fog: true });
      fromLegacy.tick();
      assert.deepEqual(fromLegacy.memoryData.log[3].visible, ["W1N1"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Default fog: false remains unchanged and exposes all rooms immediately.
    const openSim = new FastSim({ botCode: code });
    openSim.addRoom(HOME, OPEN, [{ type: "controller", x: 25, y: 10, owned: true, level: 8 }]);
    openSim.addRoom("W11N1", OPEN, wild("r11"));
    runFor(openSim, 1);
    assert.deepEqual(openSim.memoryData.log[0].visible, ["W11N1", "W1N1"]);
    assert.deepEqual(openSim.errors, []);
  });
});
