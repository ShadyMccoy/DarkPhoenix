import { assert } from "chai";
import { extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const REMOTE = "W1N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const REPAIRER = ["work", "work", "carry", "carry", "move", "move", "move", "move"];

function openTerrain(swamps: Array<{ x: number; y: number }> = []): string[] {
  const rows = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
  );
  for (const { x, y } of swamps) {
    rows[y] = rows[y].slice(0, x) + "~" + rows[y].slice(x + 1);
  }
  return rows;
}

const HOME_ROADS = [
  [39, 24], [38, 23], [37, 24], [36, 24], [35, 25], [34, 24], [33, 23],
  [32, 24], [31, 25], [30, 24], [29, 24], [28, 25], [27, 26], [26, 27],
  [31, 24], [30, 23], [29, 23], [28, 24], [27, 25], [26, 26],
  [28, 23], [28, 22], [27, 21], [27, 20], [27, 19], [26, 18],
  [25, 17], [25, 16], [25, 15], [25, 14], [25, 13], [24, 11]
];

const REMOTE_SWAMP_ROAD = [
  { x: 45, y: 25 },
  { x: 44, y: 25 },
  { x: 43, y: 25 },
  { x: 42, y: 25 },
  { x: 41, y: 25 }
];

function remoteWorld(
  botFile: string,
  wear: number,
  extraRemote: object[] = [],
  extraMem: Record<string, object> = {},
  remoteRoadTiles = REMOTE_SWAMP_ROAD
) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(HOME, openTerrain(), [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "tower", x: 22, y: 27, energy: 1000 },
    { type: "storage", x: 25, y: 27, energy: 5000 },
    { type: "container", x: 39, y: 25, energy: 500 },
    { type: "container", x: 25, y: 12, energy: 500 },
    ...HOME_ROADS.map(([x, y]) => ({ type: "road", x, y })),
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "h1", body: HAULER, x: 32, y: 25 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 }
  ]);
  sim.addRoom(REMOTE, openTerrain(remoteRoadTiles), [
    { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
    { type: "source", _id: "rs1", x: 40, y: 25 },
    ...remoteRoadTiles.map(t => ({ type: "road", ...t })),
    { type: "creep", name: "rm1", body: MINER, x: 41, y: 25 },
    { type: "creep", name: "rh1", body: HAULER, x: 46, y: 25 },
    ...extraRemote
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", opRoom: HOME, arrived: true },
    f1: { job: "fill:spawn:W0N0", opRoom: HOME, arrived: true },
    rm1: { job: "mine:src:rs1", opRoom: HOME, arrived: true },
    rh1: { job: "haul:src:rs1->spawn:W0N0", opRoom: HOME, arrived: true },
    ...extraMem
  };
  for (const r of objects(sim).filter(o => o.type === "road" && o.room === REMOTE)) {
    r.hits = Math.round(r.hitsMax * wear);
  }
  return sim;
}

const remoteRoads = (sim: any) => objects(sim).filter(o => o.type === "road" && o.room === REMOTE);
const worstRemote = (sim: any): number => Math.min(...remoteRoads(sim).map(r => r.hits / r.hitsMax));

describe("ops remote road repair (W6-9)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-remote-repair");

  it("hires a repairer, enters W1N0, and lifts worn 20% remote swamp roads above 50% and up to 90%+", () => {
    const sim = remoteWorld(bot.file, 0.2);
    assert.equal(remoteRoads(sim)[0].hitsMax, 25000, "remote swamp road hitsMax should be 25,000");
    assert.equal(remoteRoads(sim)[0].hits, 5000, "remote swamp road should start at 20% (5,000 hits)");

    let enteredRemote = false;
    const repaired = runUntil(sim, 2500, () => {
      if (
        objects(sim).some(
          c => c.type === "creep" && c.room === REMOTE && (sim.memoryData.creeps?.[c.name]?.job ?? "").startsWith("repair:")
        )
      ) {
        enteredRemote = true;
      }
      return enteredRemote && worstRemote(sim) >= 0.9;
    });

    assert.isTrue(enteredRemote, "repairer never entered W1N0 to repair remote swamp roads");
    assert.isTrue(repaired, `remote swamp roads stopped at ${(worstRemote(sim) * 100).toFixed(1)}% (expected >=90%)`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("moves across rooms when a worn remote road shares (x,y) with the home spawn", () => {
    const sim = remoteWorld(bot.file, 0.2, [], {}, [{ x: 25, y: 25 }]);
    assert.equal(remoteRoads(sim)[0].hits, 5000, "remote swamp road should start at 20% (5,000 hits)");

    const lifted = runUntil(sim, 2500, () => worstRemote(sim) >= 0.9);
    assert.isTrue(
      lifted,
      `remote road at W1N0(25,25) stayed at ${(worstRemote(sim) * 100).toFixed(1)}% (expected >=90%)`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("returns home across rooms to refill when empty near the same (x,y) as home storage", () => {
    const sim = remoteWorld(
      bot.file,
      0.2,
      [{ type: "creep", name: "r1", body: REPAIRER, x: 25, y: 26, energy: 0 }],
      { r1: { job: "repair:W0N0", opRoom: HOME, arrived: true, d: false } },
      [{ x: 41, y: 25 }]
    );

    const lifted = runUntil(sim, 2500, () => worstRemote(sim) >= 0.9);
    assert.isTrue(
      lifted,
      `empty repairer at W1N0(25,26) failed to refill and lift remote road (stuck at ${(worstRemote(sim) * 100).toFixed(1)}%)`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("sends no repairer into a raided room", () => {
    const body = [...Array(30).fill("tough"), ...Array(10).fill("move"), ...Array(10).fill("ranged_attack")];
    const sim = remoteWorld(bot.file, 0.2);
    for (let t = 0; t < 3; t++) sim.tick();
    sim.addRoomObjects(REMOTE, [{ type: "creep", name: "invader_1", body, x: 30, y: 25, user: "2" }]);
    const entered = runUntil(sim, 600, () =>
      objects(sim).some(
        c => c.type === "creep" && c.room === REMOTE && (sim.memoryData.creeps?.[c.name]?.job ?? "").startsWith("repair:")
      )
    );
    assert.isFalse(Boolean(entered), "a repairer walked into the raid");
    const raiderNow = objects(sim).find(c => c.name === "invader_1");
    assert.equal(raiderNow?.room, REMOTE, "the raid ended early");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("remote roads starting at 70% with no repairer do not trigger a repairer", () => {
    const sim = remoteWorld(bot.file, 0.7);
    let hired = false;
    for (let t = 0; t < 300; t++) {
      sim.tick();
      if ((plan(sim, HOME)?.ops ?? []).some((o: any) => o.kind === "repair")) hired = true;
      if (objects(sim).some(c => c.type === "creep" && c.name.startsWith("repair_"))) hired = true;
    }
    assert.isFalse(hired, "hired a repairer for remote roads already at 70%");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
