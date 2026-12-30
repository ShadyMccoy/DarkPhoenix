/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, rangeTo, runUntil } from "../sim/opsWorld";
import { assert } from "chai";
import { refundOf } from "../../src/ops/defs/recycle";
const { FastSim } = require("../sim/fastSim");

const ROOM = "W1N1";
const SPAWN = { x: 25, y: 25 };
const LEFT = "leftover";
/** Two planning rounds without work, and at most one more until the plan sees it. */
const NOTICED = 75;

const repeat = (type: string, n: number): string[] => Array.from({ length: n }, () => type);
const creepNamed = (sim: any, name: string): SimObject | undefined =>
  objects(sim).find(o => o.type === "creep" && o.name === name);

/** A settled level 4 home, and in it one creep whose job is gone. */
function world(botFile: string, body: string[], job: string, { ttl = 1000, x = 35, y = 32 } = {}): any {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(20, { level: 4 } as any)
  ]);
  for (let t = 0; t < 600; t++) sim.tick();
  sim.addRoomObjects(ROOM, [{ type: "creep", name: LEFT, body, x, y, energy: 0, ttl }]);
  sim.memoryData.creeps[LEFT] = { job, opRoom: ROOM };
  return sim;
}

describe("ops recycle: a creep nobody has work for goes back to the spawn", function () {
  this.timeout(120000);
  const bot = opsBot("ops-recycle");

  const MINER = [...repeat("work", 6), ...repeat("move", 3)];
  const CASES = [
    { name: "a miner without CARRY", body: MINER, job: "mineMineral:gone", ttl: 1000 },
    { name: "a claimer", body: ["claim", "move"], job: "claim:gone", ttl: 500 }
  ];

  for (const c of CASES) {
    it(`${c.name} is recycled beside the spawn, and the room uses what it gives back`, () => {
      const sim = world(bot.file, c.body, c.job, { ttl: c.ttl });
      const grave = (): SimObject | undefined => objects(sim).find(o => o.type === "tombstone" && o.creepName === LEFT);
      const start = sim.gameTime;
      assert.isTrue(
        runUntil(sim, NOTICED + 60, () => grave()),
        "it was never recycled"
      );
      const waited = sim.gameTime - start;
      const { x, y, store } = grave()!;
      assert.isAtLeast(waited, 50, "it had no time to be hired again");
      assert.equal(rangeTo({ x, y } as any, SPAWN), 1);
      assert.closeTo(
        store.energy,
        refundOf(
          c.body.map(type => ({ type } as any)),
          c.ttl - waited
        ),
        2
      );
      for (let t = 0; t < 5 * c.body.length + 60; t++) sim.tick();
      const left = objects(sim).filter(o => o.type === "energy" && o.x === x && o.y === y);
      assert.isBelow(
        left.reduce((n, o) => n + (o.energy ?? o.store?.energy ?? 0), 0),
        store.energy / 2,
        "nobody took it"
      );
      assert.equal(sim.errors.length, 0);
    });
  }

  it("one too old to give anything back is left where it is", () => {
    const sim = world(bot.file, MINER, "mineMineral:gone", { ttl: 90, x: 40, y: 40 });
    const at = new Set<string>();
    runUntil(sim, 88, () => {
      const c = creepNamed(sim, LEFT);
      if (c) at.add(`${c.x},${c.y}`);
      return false;
    });
    assert.equal(at.size, 1, `it walked: ${[...at].join(" ")}`);
  });

  const HAULER = [...repeat("carry", 10), ...repeat("move", 10)];
  const ASKED = [
    { name: "beside the spawn ends there", x: 32, ttl: 200, inPlace: false },
    { name: "too far for its last ticks ends where it stands", x: 45, ttl: 15, inPlace: true }
  ];

  for (const c of ASKED) {
    it(`a hauler that asks ${c.name}`, () => {
      const sim = world(bot.file, HAULER, "haul:gone->gone", { ttl: c.ttl, x: c.x, y: 25 });
      sim.memoryData.creeps[LEFT].recycle = true;
      const grave = (): SimObject | undefined => objects(sim).find(o => o.type === "tombstone" && o.creepName === LEFT);
      assert.isTrue(
        runUntil(sim, 40, () => grave()),
        "nobody answered it"
      );
      const { x, y } = grave()!;
      if (c.inPlace) assert.deepEqual([x, y], [c.x, 25]);
      else assert.equal(rangeTo({ x, y } as any, SPAWN), 1);
      assert.equal(sim.errors.length, 0);
    });
  }
});
