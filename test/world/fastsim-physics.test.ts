import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, objects, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const parts = (type: string, n: number): string[] => Array(n).fill(type);

function world(loop: string, level: number, creep: object, terrain = BORDERED_TERRAIN) {
  const sim = new FastSim({ botCode: `module.exports.loop = () => { ${loop} };` });
  sim.addRoom("W0N0", terrain, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "creep", name: "c", energy: 500, ...creep }
  ]);
  return sim;
}

const creepIn = (sim: any): SimObject => objects(sim).find(o => o.type === "creep")!;

describe("fastSim physics: per-tick engine scratch values do not carry over", () => {
  it("a creep that stood still pays full fatigue when it walks off road", () => {
    const sim = world("if (Game.time > 20) Game.creeps.c.move(LEFT);", 4, {
      x: 40,
      y: 30,
      body: [...parts("carry", 10), ...parts("move", 5)]
    });
    runFor(sim, 20);
    const start = creepIn(sim).x;
    runFor(sim, 20);
    assert.equal(start - creepIn(sim).x, 10, "tiles walked in 20 ticks at 2 ticks a tile");
    assert.equal(sim.errors.length, 0);
  });

  it("the level 8 upgrade cap is per tick, not per lifetime", () => {
    const sim = world("Game.creeps.c.upgradeController(Game.rooms.W0N0.controller);", 8, {
      x: 25,
      y: 12,
      body: [...parts("work", 10), ...parts("carry", 10), "move"]
    });
    runFor(sim, 20);
    assert.equal(500 - creepIn(sim).store.energy, 200, "energy upgraded at 10 a tick");
    assert.equal(sim.errors.length, 0);
  });
});

describe("fastSim physics: moveTo reaches a target in another room, as the engine does", () => {
  it("walks out of its room and stops in range of the target", () => {
    const open = Array(50).fill(".".repeat(50));
    const sim = world(
      "Game.creeps.c.moveTo(new RoomPosition(10, 25, 'W1N0'), { range: 1 });",
      4,
      { x: 5, y: 25, body: ["carry", "move"] },
      open
    );
    sim.addRoom("W1N0", open, []);
    runFor(sim, 80);
    const c: any = creepIn(sim);
    assert.equal(c.room, "W1N0");
    assert.isAtMost(Math.max(Math.abs(c.x - 10), Math.abs(c.y - 25)), 1);
    assert.equal(sim.errors.length, 0);
  });
});
