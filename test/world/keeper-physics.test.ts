/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { SimObject, findAll, objects, rangeTo, runFor, runUntil } from "../sim/opsWorld";
import { KEEPER_ROOMS, LAIR_ROOM, LAIR_SOURCE, addFrontier, keepers, lairRoom } from "../sim/keeperWorld";
import { FighterShape, keeperDuel } from "../../src/primitives";
const { FastSim } = require("../sim/fastSim");

const parts = (type: string, n: number): string[] => Array(n).fill(type);
const named = (sim: any, name: string): SimObject | undefined =>
  objects(sim).find(o => o.type === "creep" && o.name === name);
const settled = (sim: any): boolean => keepers(sim).some(k => rangeTo(k, LAIR_SOURCE) === 1);

/** Attacks the keeper with everything it has, healing itself, from `range`. */
const fight = (range: number): string => `
  const me = Game.creeps.fighter;
  const foe = me && me.room.find(FIND_HOSTILE_CREEPS)[0];
  if (me) me.heal(me);
  if (foe && me.pos.getRangeTo(foe) > ${range}) me.moveTo(foe, { range: ${range} });
  if (foe) me.rangedAttack(foe);`;

describe("source keepers in fastSim: the engine's own rules", () => {
  it("the keeper leaves its lair and stands beside the source, and never chases", () => {
    const sim = lairRoom("", [{ type: "creep", name: "far", x: 25, y: 35, body: ["move"] }]);
    assert.isTrue(runUntil(sim, 20, () => settled(sim)), "keeper never reached its source");
    const post = { x: keepers(sim)[0].x, y: keepers(sim)[0].y };
    runFor(sim, 100, () => assert.deepEqual({ x: keepers(sim)[0].x, y: keepers(sim)[0].y }, post));
    assert.equal(named(sim, "far")!.hits, 100);
  });

  it("the bot sees the keeper as a hostile creep of the Source Keeper, and its lair", () => {
    const sim = lairRoom(`
      const r = Game.rooms.${LAIR_ROOM};
      Memory.seen = {
        owners: r.find(FIND_HOSTILE_CREEPS).map(c => c.owner.username),
        lairs: r.find(FIND_STRUCTURES, { filter: { structureType: STRUCTURE_KEEPER_LAIR } }).length
      };`, [{ type: "creep", name: "eye", x: 25, y: 35, body: ["move"] }]);
    runFor(sim, 20);
    assert.deepEqual(sim.memoryData.seen, { owners: ["Source Keeper"], lairs: 1 });
    assert.deepEqual(sim.errors, []);
  });

  for (const { range, loss } of [
    { range: 4, loss: 0 },
    { range: 3, loss: 100 },
    { range: 1, loss: 400 }
  ]) {
    it(`a creep ${range} from the keeper loses ${loss} hits a tick`, () => {
      const sim = lairRoom("", [{ type: "creep", name: "target", x: 40, y: 40, body: parts("tough", 50) }]);
      assert.isTrue(runUntil(sim, 20, () => settled(sim)));
      const [keeper] = keepers(sim);
      Object.assign(named(sim, "target")!, { x: keeper.x + range, y: keeper.y });
      runFor(sim, 5);
      assert.equal(5000 - named(sim, "target")!.hits, 5 * loss);
    });
  }

  it("a keeper source gives 4000 every 300 ticks", () => {
    const sim = lairRoom("");
    const source = findAll(sim, "source")[0];
    source.energy = 0;
    assert.isFalse(runUntil(sim, 298, () => source.energy > 0));
    assert.isTrue(runUntil(sim, 3, () => source.energy === 4000));
  });

  it("a keeper mineral has an extractor nobody owns, and it can be dug once every 6 ticks", () => {
    const dig = `const m = Game.creeps.digger; m.harvest(m.room.find(FIND_MINERALS)[0]);`;
    const sim = lairRoom(dig, [
      { type: "mineral", x: 10, y: 40, mineralType: "X", mineralAmount: 1000 },
      { type: "extractor", x: 10, y: 40 },
      { type: "creep", name: "digger", x: 11, y: 40, body: [...parts("work", 10), "carry", "move"] }
    ]);
    runFor(sim, 60);
    assert.equal(1000 - findAll(sim, "mineral")[0].mineralAmount, 10 * 10);
    assert.deepEqual(sim.errors, []);
  });

  it("the lair counts 300 ticks from the first wound, not from the death", () => {
    const sim = lairRoom(fight(3), [
      { type: "creep", name: "fighter", x: 25, y: 32, body: [...parts("move", 25), ...parts("ranged_attack", 15), ...parts("heal", 10)] }
    ]);
    const [first] = (runUntil(sim, 20, () => settled(sim)), keepers(sim));
    assert.isTrue(runUntil(sim, 50, () => first.hits < 5000), "never wounded");
    const wounded = sim.gameTime;
    assert.isTrue(runUntil(sim, 100, () => keepers(sim).length === 0), "keeper survives");
    assert.isAbove(sim.gameTime - wounded, 25, "a fight long enough to tell the two apart");
    assert.isTrue(runUntil(sim, 400, () => keepers(sim).length === 1), "no new keeper");
    assert.approximately(sim.gameTime - wounded, 300, 2);
    assert.deepEqual(sim.errors, []);
  });

  it("a part broken last tick no longer fights: a server saves none of the engine's scratch", () => {
    const strike = `const [k] = Object.values(Game.creeps); const foe = k.room.find(FIND_HOSTILE_CREEPS)[0]; if (foe) k.attack(foe);`;
    const sim = lairRoom(strike, [
      { type: "creep", name: "fighter", x: 25, y: 23, body: [...parts("attack", 10), ...parts("move", 10), ...parts("heal", 10)] }
    ]);
    const fighter = (): any => named(sim, "fighter");
    runUntil(sim, 20, () => fighter().hits < 3000);
    const working = fighter().body.filter((p: any) => p.type === "attack" && p.hits > 0).length;
    assert.isBelow(working, 10, "nothing broken yet");
    const before = keepers(sim)[0].hits;
    sim.tick();
    assert.equal(before - keepers(sim)[0].hits, 2 * 30 * working);
  });

  for (const [attack, heal] of [[18, 6], [21, 3], [8, 4]]) {
    it(`a duel of ${attack} ATTACK and ${heal} HEAL goes as the sizing says`, () => {
      const shape: FighterShape = { work: 0, carry: 0, move: attack + heal, attack, heal };
      const strike = `const me = Game.creeps.fighter; const foe = me && me.room.find(FIND_HOSTILE_CREEPS)[0]; if (foe) me.attack(foe);`;
      const body = [...parts("move", shape.move - 1), ...parts("attack", attack), "move", ...parts("heal", heal)];
      const sim = lairRoom(strike, [{ type: "creep", name: "fighter", x: 25, y: 23, body }]);
      const whole = body.length * 100;
      assert.isTrue(runUntil(sim, 20, () => (named(sim, "fighter")?.hits ?? 0) < whole), "no fight");
      assert.isTrue(runUntil(sim, 50, () => keepers(sim).length === 0 || !named(sim, "fighter")), "no end");
      const { lost } = keeperDuel(shape, { gap: 0 });
      assert.equal(whole - (named(sim, "fighter")?.hits ?? -Infinity), lost);
    });
  }

  it("a keeper left wounded is replaced by a fresh one", () => {
    const sim = lairRoom("");
    runUntil(sim, 20, () => settled(sim));
    const [first] = keepers(sim);
    first.hits = 4000;
    assert.isTrue(runUntil(sim, 303, () => keepers(sim)[0]?._id !== first._id && keepers(sim)[0]?.hits === 5000));
    assert.lengthOf(keepers(sim), 1);
  });

  it("a keeper nobody touches dies of age, and its source stands free for 300 ticks", () => {
    const sim = lairRoom("");
    assert.isTrue(runUntil(sim, 1520, () => sim.gameTime > 10 && keepers(sim).length === 0), "keeper is immortal");
    const free = sim.gameTime;
    assert.isTrue(runUntil(sim, 310, () => keepers(sim).length === 1));
    assert.approximately(sim.gameTime - free, 300, 2);
  });
});

describe("the frontier world: W7S25 and its two keeper rooms, as captured live", () => {
  it("every lair has its keeper out, each beside a source or the mineral", () => {
    const sim = new FastSim({ botCode: "module.exports.loop = () => {};" });
    addFrontier(sim);
    runFor(sim, 60);
    for (const room of KEEPER_ROOMS) {
      const guarded = objects(sim).filter(o => o.room === room && (o.type === "source" || o.type === "mineral"));
      assert.lengthOf(keepers(sim, room), 4, room);
      for (const g of guarded) assert.isTrue(keepers(sim, room).some(k => rangeTo(k, g) === 1), `${room} ${g.type} unguarded`);
    }
  });
});
