/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Invaders, towers and lesser cores in FastSim: the engine's own rules, with no bot in play. */
import { assert } from "chai";
import { find, objects, rangeTo, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { INVADER, sendRaid } = require("../sim/raids");
const { GATE, terrain } = require("../sim/raidGym");

const ROOM = "W1N1";
const TOWER_LOOP = `for (const t of Object.values(Game.structures)) {
  const foe = t.structureType === STRUCTURE_TOWER && t.room.find(FIND_HOSTILE_CREEPS)[0];
  if (foe) t.attack(foe);
}`;

function world(loop: string, extra: object[], controller: object = {}): any {
  const sim = new FastSim({ botCode: `module.exports.loop = () => { ${loop} };` });
  sim.addRoom(ROOM, terrain([0]), [{ type: "controller", x: 25, y: 10, ...controller }, ...extra]);
  return sim;
}
const raiders = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && o.user === INVADER);
const target = (body: string[]): object => ({ type: "creep", name: "target", x: 25, y: 25, body });
const victim = (sim: any): any => objects(sim).find(o => o.name === "target");

describe("invaders in fastSim: the engine's own rules", () => {
  it("a melee raider hunts a creep down and kills it", () => {
    const sim = world("", [target(["work", "carry", "move"])]);
    sendRaid(sim, ROOM, [{ kind: "smallMelee" }], { at: GATE });
    assert.isTrue(runUntil(sim, 60, () => !victim(sim)), "the target lives");
    assert.deepEqual(sim.errors, []);
  });

  it("a ranged raider shoots from three tiles, 30 hits a tick", () => {
    const sim = world("", [target(Array(50).fill("tough"))]);
    const [raider] = sendRaid(sim, ROOM, [{ kind: "smallRanged" }], { at: GATE });
    assert.isTrue(runUntil(sim, 60, () => victim(sim).hits < 5000));
    const before = victim(sim).hits;
    runFor(sim, 10);
    assert.equal(before - victim(sim).hits, 300);
    assert.equal(rangeTo(raider, victim(sim)), 3);
  });

  it("KO makes a ranged raider hit twice as hard", () => {
    const sim = world("", [target(Array(50).fill("tough"))]);
    sendRaid(sim, ROOM, [{ kind: "smallRanged", boosted: true }], { at: GATE });
    assert.isTrue(runUntil(sim, 60, () => victim(sim).hits < 5000));
    const before = victim(sim).hits;
    runFor(sim, 10);
    assert.equal(before - victim(sim).hits, 600);
  });

  it("a raider in an owned room with nobody left to hunt gives up", () => {
    const sim = world("", [], { owned: true, level: 1 });
    sendRaid(sim, ROOM, [{ kind: "smallMelee" }], { at: GATE });
    assert.isTrue(runUntil(sim, 5, () => raiders(sim).length === 0));
  });

  for (const { away, damage } of [
    { away: 5, damage: 600 },
    { away: 10, damage: 450 },
    { away: 20, damage: 150 }
  ]) {
    it(`a tower takes ${damage} hits off a creep ${away} tiles away, for 10 energy`, () => {
      const sim = world(TOWER_LOOP, [{ type: "tower", x: 25, y: 25, energy: 1000 }], { owned: true, level: 3 });
      const body = Array(50).fill("tough");
      const [foe] = sim.addRoomObjects(ROOM, [{ type: "creep", name: "foe", user: "foe", x: 25 + away, y: 25, body }]);
      sim.users.foe = { _id: "foe", username: "foe" };
      runFor(sim, 1);
      assert.equal(5000 - foe.hits, damage);
      assert.equal(find(sim, "tower")!.store.energy, 990);
    });
  }

  it("a lesser core takes the controller, and nobody else can mine the room", () => {
    const mine = `const c = Game.creeps.target; Memory.said = c.harvest(c.pos.findClosestByRange(FIND_SOURCES));`;
    const sim = world(mine, [target(["work", "move"]), { type: "source", x: 26, y: 25 }]);
    const energy = (): number => find(sim, "source")!.energy as number;
    assert.isTrue(runUntil(sim, 5, () => energy() < 1500), "never mined");
    const fresh = energy();
    runFor(sim, 5);
    const left = energy();
    assert.equal(fresh - left, 10);
    sim.addRoomObjects(ROOM, [{ type: "invaderCore", x: 27, y: 12 }]);
    runFor(sim, 10);
    assert.equal(find(sim, "controller")!.reservation.user, INVADER);
    assert.isAtLeast(energy(), left - 2);
    assert.notEqual(sim.memoryData.said, 0);
    assert.deepEqual(sim.errors, []);
  });

  it("a lesser core can be destroyed", () => {
    const sim = world("", [{ type: "invaderCore", x: 27, y: 12 }]);
    find(sim, "invaderCore")!.hits = 100;
    sim.codeModules.main = `module.exports.loop = () => {
      const c = Game.creeps.target; c.attack(c.room.find(FIND_HOSTILE_STRUCTURES)[0]); };`;
    sim.codeTimestamp++;
    sim.addRoomObjects(ROOM, [{ type: "creep", name: "target", x: 28, y: 12, body: ["attack", "attack", "attack", "attack", "move"] }]);
    assert.isTrue(runUntil(sim, 5, () => !find(sim, "invaderCore")));
    assert.deepEqual(sim.errors, []);
  });
});
