/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** SHED-CREW, seen live in E1S29 (shard0) at tick 80072385: see test/backlog/README.md. */
import { assert } from "chai";
import { objects, opsBot, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");

const SHED = "W0N1";
const SETTLE = 5;
/** Two planning rounds, as in test/sim/orphanGym.js. */
const PATIENCE = 50;

const parts = (work: number, carry: number, move: number): string[] => [
  ...Array(work).fill("work"),
  ...Array(carry).fill("carry"),
  ...Array(move).fill("move")
];

const CREW = [
  { name: "miner", body: parts(5, 0, 3), x: 15, y: 22, job: "mine:src:shedA" },
  { name: "hauler", body: parts(0, 4, 4), x: 20, y: 24, job: `haul:src:shedA->spawn:${SHED}` },
  { name: "upgrader", body: parts(2, 1, 2), x: 25, y: 13, job: "upgrade:ctrl:shedC" }
];

const creepsOf = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && CREW.some(c => c.name === o.name));

/** The only other home stands `apart` rooms west, with empty rooms between. */
function world(botFile: string, apart: number): any {
  const sim = new FastSim({ botFile, gclLevel: 2, logConsole: false });
  const rooms = Array.from({ length: apart + 1 }, (_, i) => `W${i}N1`);
  for (const room of rooms.slice(1, -1)) sim.addRoom(room, makeClusterTerrain(room, rooms), []);
  const home = rooms[apart];
  sim.addRoom(home, makeClusterTerrain(home, rooms), makeOwnedRoomObjects(home, { rcl: 4, storageEnergy: 20000 }));
  const ids: Record<string, string> = { controller: "shedC", source: "shedA" };
  const shed = makeOwnedRoomObjects(SHED, { rcl: 2, sources: [[14, 21]] }).map((o: any) =>
    ids[o.type] ? { ...o, _id: ids[o.type] } : o
  );
  sim.addRoom(SHED, makeClusterTerrain(SHED, rooms), [
    ...shed,
    ...CREW.map(({ name, body, x, y }) => ({ type: "creep", name, body, x, y }))
  ]);
  sim.memoryData.creeps = {};
  for (const { name, job } of CREW) sim.memoryData.creeps[name] = { job, opRoom: SHED, arrived: true };
  return sim;
}

/** What the engine's unclaim intent leaves behind. */
function unclaim(sim: any): void {
  const ctrl = objects(sim).find(o => o.type === "controller" && o.room === SHED);
  Object.assign(ctrl, { user: null, level: 0, progress: 0, downgradeTime: null });
  sim._syncUserRooms();
}

/** Longest run of ticks each creep went without an op: `lastOpTick` tracks the last tick an op ran in heap. */
function longestIdle(sim: any): Record<string, number> {
  const now: Record<string, number> = {};
  const longest: Record<string, number> = {};
  runFor(sim, PATIENCE + 10, () => {
    const ranTick = sim.gameTime - 1;
    const lastOpTick = typeof sim.globals.lastOpTick === "function" ? sim.globals.lastOpTick : undefined;
    for (const { name } of creepsOf(sim)) {
      const ran = lastOpTick !== undefined && lastOpTick(name) === ranTick;
      now[name] = ran ? 0 : (now[name] ?? 0) + 1;
      longest[name] = Math.max(longest[name] ?? 0, now[name]);
    }
  });
  return longest;
}

describe("backlog: SHED-CREW", function () {
  this.timeout(30000);
  const bot = opsBot("ops-shed-crew");

  for (const [what, apart, shed] of [
    ["control: the crew of a room we keep has work", 4, false],
    ["unclaimed, the next home too far to mine it: the crew gets other work or is recycled", 4, true],
    ["unclaimed, the next home beside it: the crew gets other work or is recycled", 1, true]
  ] as [string, number, boolean][]) {
    it(what, () => {
      const sim = world(bot.file, apart);
      runFor(sim, SETTLE);
      assert.lengthOf(creepsOf(sim), CREW.length, "the crew is alive when the room goes");
      if (shed) unclaim(sim);
      const idle = longestIdle(sim);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      assert.isAtMost(Math.max(...Object.values(idle)), PATIENCE, `ticks without an op: ${JSON.stringify(idle)}`);
    });
  }
});
