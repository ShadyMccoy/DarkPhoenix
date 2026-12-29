import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/no-explicit-any */
const C = require("@screeps/common/lib/constants");
const { colonyNetGcl } = require("../sim/profit");
const { FastSim } = require("../sim/fastSim");
const { add3x3v2, CORNER, HOME, QUAD, GRID } = require("../sim/world3x3v2");
const { summarizeGclRun, applyColonyJitter, buildMultiHighExpandSim } = require("../../scripts/audit-gcl");
const { ROOM_CP, totalCp, readRooms, lastingRates, planSkip, applySkip } = require("../sim/fastForward");
const { race, buildWorld, sprintTicks, sprintRate, sprintWindow, judge } = require("../../scripts/race-rcl8");

const NOOP = "module.exports.loop = () => {};";

const base = {
  bench: "cell",
  version: "v",
  date: "2026-12-28",
  ticks: 1000,
  gclLevelStart: 30,
  maxHarvestEt: 140,
  gclDelta: 40000,
  intentCpu: 0,
  harvestedTotal: 0,
  builtTotal: 0,
  rotTotal: 0
};

describe("colony board score", () => {
  it("control points bought from savings are not profit in a short window", () => {
    assert.equal(colonyNetGcl({ gclDelta: 40000, bankDelta: -40000 }), 0);
    assert.equal(summarizeGclRun({ ...base, bankStart: 50000, bankEnd: 10000 }).netGcl, 0);
  });

  it("hoarding earns nothing", () => {
    assert.equal(summarizeGclRun({ ...base, bankStart: 0, bankEnd: 90000 }).netGcl, 40000);
  });

  it("each draw starts from a different world, even with no creeps alive", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-draws-"));
    const botPath = path.join(dir, "noop.js");
    fs.writeFileSync(botPath, NOOP);
    try {
      const starts = [0, 1, 2].map(draw => {
        const { sim } = buildMultiHighExpandSim({ botPath, gclLevel: 30 });
        applyColonyJitter(sim, draw);
        const extensions = (Object.values(sim.roomObjects) as any[]).filter(o => o.type === "extension");
        return extensions.map(o => o.store.energy).join();
      });
      assert.equal(new Set(starts).size, 3);
    } finally {
      fs.unlinkSync(botPath);
      fs.rmdirSync(dir);
    }
  });
});

describe("fast-forward between level-ups", () => {
  const room = (name: string, level: number, progress: number, bank = 0) => ({ room: name, level, progress, bank, bankFree: 1000000 - bank });

  it("one room needs every level's points to reach level 8", () => {
    assert.equal(totalCp(1, 0), 0);
    assert.equal(totalCp(8, 0), ROOM_CP);
    assert.equal(totalCp(3, 10), C.CONTROLLER_LEVELS[1] + C.CONTROLLER_LEVELS[2] + 10);
  });

  it("stops just short of the first room to level", () => {
    const rooms = [room("a", 7, 0), room("b", 6, C.CONTROLLER_LEVELS[6] - 10100)];
    const skip = planSkip(rooms, { a: { cp: 50, bank: 0 }, b: { cp: 10, bank: 0 } }, 100);
    assert.deepEqual(skip, { ticks: 1000, room: "b", why: "level" });
  });

  it("stops when a bank runs dry or full, since the rates end there", () => {
    const dry = planSkip([room("a", 7, 0, 5000)], { a: { cp: 10, bank: -5 } }, 100);
    assert.deepEqual(dry, { ticks: 1000, room: "a", why: "bank empty" });
    const full = planSkip([room("a", 7, 0, 990000)], { a: { cp: 10, bank: 5 } }, 100);
    assert.deepEqual(full, { ticks: 2000, room: "a", why: "bank full" });
  });

  it("a room living off a nearly empty bank goes on at what it earns", () => {
    const rooms = [room("a", 7, 0, 300), room("b", 7, 0, 90000)];
    const rates = lastingRates(rooms, { a: { cp: 20, bank: -2 }, b: { cp: 20, bank: -2 } }, 500);
    assert.deepEqual(rates, { a: { cp: 18, bank: 0 }, b: { cp: 20, bank: -2 } });
  });

  it("a bank about to be full stays full", () => {
    assert.deepEqual(lastingRates([room("a", 7, 0, 999900)], { a: { cp: 20, bank: 3 } }, 500), { a: { cp: 20, bank: 0 } });
  });

  it("a leg's rate leaves out what came from the bank, however full the bank is", () => {
    const rates = lastingRates([room("a", 7, 0, 500000)], { a: { cp: 90, bank: -40 } }, Infinity);
    assert.deepEqual(rates, { a: { cp: 50, bank: 0 } });
  });

  it("offers no skip while nothing can change", () => {
    assert.isNull(planSkip([room("a", 8, 0), room("b", 5, 0)], { a: { cp: 15, bank: 0 }, b: { cp: 0, bank: 0 } }, 100));
  });

  it("moves control points and banks by rate times ticks, and no room past its level", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false });
    add3x3v2(sim, { home: CORNER });
    const gcl = sim.user.gcl;
    applySkip(sim, { [CORNER]: { cp: 0.1, bank: 0 } }, 0.1, 1000);
    const home = readRooms(sim).find((r: any) => r.room === CORNER);
    assert.equal(home.progress, 100);
    assert.equal(home.level, 1);
    assert.equal(sim.user.gcl, gcl + 100);
  });
});

describe("race to level 8 in every room", () => {
  it("starts from a corner room with two sources", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false });
    add3x3v2(sim, { home: CORNER });
    const objects = Object.values(sim.roomObjects) as any[];
    const spawns = objects.filter(o => o.type === "spawn");
    assert.deepEqual(spawns.map(o => o.room), [CORNER]);
    assert.deepEqual(sim.user.rooms, [CORNER]);
    assert.equal(objects.filter(o => o.type === "source" && o.room === CORNER).length, 2);
    const terrain = sim.staticTerrainData[CORNER];
    for (let y = spawns[0].y - 2; y <= spawns[0].y + 2; y++) {
      for (let x = spawns[0].x - 2; x <= spawns[0].x + 2; x++) assert.equal(terrain[y * 50 + x] & 1, 0, `wall at ${x},${y}`);
    }
  });

  it("the 2x2 is a sealed corner of the same map: four rooms, seven sources, one room with a single source", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false });
    add3x3v2(sim, { rooms: QUAD });
    const objects = Object.values(sim.roomObjects) as any[];
    assert.sameMembers(Object.keys(sim.rooms), QUAD);
    assert.deepEqual(sim.user.rooms, [HOME]);
    const sources = QUAD.map((name: string) => objects.filter(o => o.type === "source" && o.room === name).length);
    assert.deepEqual(sources.slice().sort(), [1, 2, 2, 2]);
    const open = (name: string, at: (i: number) => number) =>
      Array.from({ length: 50 }, (_, i) => sim.staticTerrainData[name][at(i)] & 1).some(wall => !wall);
    const sides: Record<string, (i: number) => number> = { north: i => i, south: i => 2450 + i, west: i => i * 50, east: i => i * 50 + 49 };
    const exits = Object.fromEntries(QUAD.map((name: string) => [name, Object.keys(sides).filter(s => open(name, sides[s]))]));
    assert.deepEqual(exits, { W1N1: ["south", "east"], W0N1: ["south", "west"], W1N0: ["north", "east"], W0N0: ["north", "west"] });
  });

  it("the grid: our four rooms start built and staffed at level 5, the corners and the centre can only be mined", () => {
    const { sim, goal } = buildWorld("grid", { botCode: NOOP, logConsole: false });
    assert.sameMembers(goal, ["W1N2", "W2N1", "W0N1", "W1N0"]);
    const objects = Object.values(sim.roomObjects) as any[];
    const controllers = objects.filter(o => o.type === "controller");
    assert.lengthOf(controllers, 9);
    assert.sameMembers(controllers.filter(o => o.user === "bot").map(o => o.room), GRID);
    for (const room of GRID) {
      const count = (type: string) => objects.filter(o => o.room === room && o.type === type).length;
      const { level, progress } = controllers.find(o => o.room === room);
      assert.deepEqual([level, progress], [5, 0], room);
      assert.deepEqual([count("spawn"), count("storage"), count("tower"), count("extension")], [1, 1, 2, 30], room);
      assert.isAbove(count("creep"), 3, room);
    }
    const sourcesIn = (own: boolean) => objects.filter(o => o.type === "source" && GRID.includes(o.room) === own).length;
    assert.deepEqual([sourcesIn(true), sourcesIn(false)], [7, 7]);
    assert.isFalse(sim.memoryData.claimRooms);
  });

  it("the grid is finished when our four rooms are level 8", () => {
    const { sim, goal } = buildWorld("grid", { botCode: NOOP, logConsole: false, audit: true });
    for (const o of Object.values(sim.roomObjects) as any[]) {
      if (o.type === "controller" && GRID.includes(o.room)) Object.assign(o, { level: 8, progress: 0, downgradeTime: sim.gameTime + 200000 });
    }
    const result = race(sim, { goal, maxSimTicks: 50 });
    assert.isTrue(result.finished);
    assert.equal(result.donePct, 100);
    assert.lengthOf(result.rooms, 4);
  });

  it("no skip is longer than fifty times the ticks it was measured over", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER });
    const controller = (Object.values(sim.roomObjects) as any[]).find(o => o.type === "controller" && o.room === CORNER);
    controller.level = 7;
    controller.progress = 0;
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      controller.progress += 10;
      tick();
    };
    const result = race(sim, { maxSimTicks: 400, settle: 50, measure: 50, waitForSpawns: 0 });
    assert.isAtLeast(result.skips.length, 2);
    for (const s of result.skips) assert.equal(s.ticks, 2500);
    assert.approximately(controller.progress, 10 * result.ticks, 20);
  });

  it("a bot that does nothing never finishes, and the race says so", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER });
    const result = race(sim, { maxSimTicks: 300, settle: 50, measure: 50, waitForSpawns: 0 });
    assert.isFalse(result.finished);
    assert.isNull(result.score);
    assert.equal(result.simTicks, 300);
    assert.equal(result.rooms.length, 9);
  });
});

describe("sprint: the short version of the race", () => {
  it("a leg's rate leaves out what finished rooms take from their banks for others", () => {
    const rooms = [
      { room: "a", level: 7, progress: 0, spawns: 1, bank: 0, bankFree: 1e6 },
      { room: "b", level: 8, progress: 0, spawns: 1, bank: 20000, bankFree: 980000 },
      { room: "c", level: 8, progress: 0, spawns: 1, bank: 4000, bankFree: 996000 }
    ];
    const at = (b: number, c: number) => sprintRate(rooms, { a: { cp: 8, bank: 0 }, b: { cp: 0, bank: b }, c: { cp: 0, bank: c } });
    assert.approximately(at(-2, 0.5), 6.5, 1e-9);
    assert.equal(at(3, 0), 8);
  });

  it("measures a leg longer the longer the leg lasts, up to a limit", () => {
    assert.equal(sprintWindow(1000000, 50), 3000);
    assert.equal(sprintWindow(9000000, 6), 15000);
    assert.equal(sprintWindow(9000000, 0), 20000);
  });

  it("stage worlds are saved from a settled world, not at the level-up", () => {
    const sim = new FastSim({ botCode: NOOP, gclLevel: 30, logConsole: false, audit: true });
    add3x3v2(sim, { home: CORNER });
    const controller = (Object.values(sim.roomObjects) as any[]).find(o => o.type === "controller" && o.room === CORNER);
    controller.level = 7;
    controller.progress = 0;
    const start = sim.gameTime;
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      controller.progress += 10;
      tick();
    };
    const saved: number[] = [];
    race(sim, { maxSimTicks: 400, settle: 50, measure: 50, waitForSpawns: 0, saveStage: (world: any) => saved.push(world.gameTime - start) });
    assert.lengthOf(saved, 1);
    assert.isAtLeast(saved[0], 100);
  });

  it("adds up each leg's points over the rate measured at its start", () => {
    const rates: Record<string, number> = { "stage-1.json": 50, "stage-50.json": 100 };
    const all = 4 * ROOM_CP;
    const ticks = sprintTicks(Object.keys(rates), (stage: string) => rates[stage], all);
    assert.approximately(ticks, (0.5 * all) / 50 + (0.5 * all) / 100, 1);
  });

  it("calls a change faster only when every draw agrees and the gain beats the spread", () => {
    assert.equal(judge([100, 100, 100], [90, 91, 89]).verdict, "faster");
    assert.equal(judge([100, 100, 100], [110, 111, 109]).verdict, "slower");
    assert.equal(judge([100, 100, 100], [99.9, 100.1, 99.8]).verdict, "tie");
    assert.equal(judge([100, 100, 100], [70, 99, 99]).verdict, "tie");
    assert.equal(judge([100], [50]).verdict, "tie");
  });
});

describe("champion record of the race", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-race-"));
  const file = path.join(dir, "race.json");
  const run = { bench: "rcl8-2x2", version: "abc1234", date: "2026-12-28", finished: true, score: 2000000, floor: 1000000,
    firstTop: 900000, spawns: { a: 1, b: 15000 }, intentCpuPerTick: 12, simTicks: 90000, errors: 0, donePct: 100 };

  const load = () => {
    process.env.CHAMPIONS_DATA = path.join(dir, "champions.jsonl");
    process.env.CHAMPIONS_DOC = path.join(dir, "CHAMPIONS.md");
    delete require.cache[require.resolve("../../scripts/profit-graph")];
    return require("../../scripts/profit-graph");
  };

  after(() => {
    delete process.env.CHAMPIONS_DATA;
    delete process.env.CHAMPIONS_DOC;
    delete require.cache[require.resolve("../../scripts/profit-graph")];
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  });

  it("shows the ticks and how many times the floor they are", () => {
    fs.writeFileSync(file, JSON.stringify(run));
    const pg = load();
    const md = pg.renderMarkdownText(pg.recordFromRace(file, "first"));
    assert.include(md, "**2000k**");
    assert.include(md, "| 2.00 |");
  });

  it("refuses a race that did not finish", () => {
    fs.writeFileSync(file, JSON.stringify({ ...run, finished: false, score: null }));
    assert.throws(() => load().recordFromRace(file, "no"), /did not finish/);
  });
});
