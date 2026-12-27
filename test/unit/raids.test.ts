/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** The raid rules copied from the server's genInvaders job. */
import { assert } from "chai";
import { readFileSync } from "fs";
import * as vm from "vm";
import { BORDERED_TERRAIN, objects } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { BODIES, beyond, bodyOf, drawGoal, drawParty, raidClock, seeded } = require("../sim/raids");

const DRAWS = 20000;
const draw = <T>(n: number, f: (random: () => number) => T): T[] => {
  const random = seeded(7);
  return Array.from({ length: n }, () => f(random));
};
const share = <T>(all: T[], is: (x: T) => boolean): number => all.filter(is).length / all.length;

describe("raid rules", () => {
  it("the bodies are the server's own", () => {
    const job = readFileSync(require.resolve("@screeps/backend/lib/cronjobs.js"), "utf8").replace(/\r/g, "");
    const table = /var body = (\{[\s\S]*?\n {8}\});/.exec(job);
    assert.isNotNull(table, "the server's table moved");
    assert.deepEqual(BODIES, JSON.parse(JSON.stringify(vm.runInNewContext(`(${table![1]})`))));
  });

  it("nine raids in ten are one melee, and half of those are boosted", () => {
    const parties = draw(DRAWS, random => drawParty(0, "W1N1", random));
    const solo = parties.filter(p => p.length === 1);
    assert.approximately(solo.length / DRAWS, 0.9, 0.01);
    assert.isTrue(solo.every(p => p[0].kind === "smallMelee"));
    assert.approximately(share(solo, p => p[0].boosted), 0.5, 0.02);
    assert.equal(Math.max(...parties.map(p => p.length)), 5);
  });

  for (const { level, size, most } of [
    { level: 0, size: "small", most: 5 },
    { level: 3, size: "small", most: 5 },
    { level: 4, size: "big", most: 2 },
    { level: 6, size: "big", most: 3 },
    { level: 8, size: "big", most: 5 }
  ]) {
    it(`a room of level ${level} meets ${size} raiders, at most ${most}`, () => {
      const parties = draw(DRAWS, random => drawParty(level, "W1N1", random));
      assert.isTrue(parties.every(p => p.every((r: any) => r.kind.startsWith(size))));
      assert.equal(Math.max(...parties.map(p => p.length)), most);
    });
  }

  it("the middle of a sector never meets a raider alone, and its boosts are the strongest", () => {
    assert.isTrue(draw(1000, random => drawParty(0, "W5N5", random)).every(p => p.length >= 2));
    assert.equal(bodyOf({ kind: "smallHealer", boosted: true }, "W5N5")[4].boost, "XLHO2");
    assert.equal(bodyOf({ kind: "smallHealer", boosted: true }, "W1N1")[4].boost, "LO");
  });

  it("a raid takes 70k to 260k mined energy, 105k on average", () => {
    const goals = draw(DRAWS, random => drawGoal(random));
    assert.isAtLeast(Math.min(...goals), 70000);
    assert.isAtMost(Math.max(...goals), 260000);
    assert.approximately(goals.reduce((a, b) => a + b) / DRAWS, 105000, 1500);
  });

  it("the room beyond a side, also across the middle of the map", () => {
    const sides = ["left", "right", "top", "bottom"];
    assert.deepEqual(sides.map(side => beyond("W0N0", side)), ["W1N0", "E0N0", "W0N1", "W0S0"]);
  });
});

describe("raid clock", () => {
  const OPEN_WEST = BORDERED_TERRAIN.map((row, y) => (y > 20 && y < 30 ? `.${row.slice(1)}` : row));
  const world = (mined: number, next: object = {}): any => {
    const sim = new FastSim({ botCode: "module.exports.loop = () => {};" });
    sim.users.foe = { _id: "foe", username: "foe" };
    sim.addRoom("W1N1", OPEN_WEST, [{ type: "source", x: 25, y: 25 }, { type: "controller", x: 25, y: 10 }]);
    sim.addRoom("W2N1", BORDERED_TERRAIN, [{ type: "controller", x: 25, y: 10, ...next }]);
    objects(sim).find(o => o.type === "source")!.invaderHarvested = mined;
    return sim;
  };
  const run = (sim: any, ticks: number, rate = 1): any[] => {
    const clock = raidClock({ every: 10, rate });
    for (let t = 0; t < ticks; t++) {
      sim.tick();
      clock.step(sim);
    }
    return clock.raids;
  };

  it("a room mined of 100k is raided once, from its open border, and starts counting again", () => {
    const sim = world(100000);
    assert.lengthOf(run(sim, 30), 1);
    assert.equal(objects(sim).find(o => o.type === "source")!.invaderHarvested, 0);
  });

  it("a room mined of less is left alone", () => assert.lengthOf(run(world(99999), 30), 0));

  it("at rate 4 a quarter of the energy is enough", () => {
    assert.lengthOf(run(world(25000), 30, 4), 1);
    assert.lengthOf(run(world(24999), 30, 4), 0);
  });

  it("no raid comes through a neighbour somebody owns or has reserved, and the count stays", () => {
    for (const next of [{ user: "foe", level: 1 }, { reservation: { user: "foe", endTime: 5000 } }]) {
      const sim = world(100000, next);
      assert.lengthOf(run(sim, 30), 0);
      assert.equal(objects(sim).find(o => o.type === "source")!.invaderHarvested, 100000);
    }
  });
});
