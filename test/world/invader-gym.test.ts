/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** The invader gym itself, run with toy bots: does it count what it says it counts? */
import { assert } from "chai";
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
const { CASES, COLONIES, grow, play } = require("../sim/raidGym");

const TICKS = 200;
/** One creep that turns the storage into control points. */
const UPGRADER = `
  const spawn = Object.values(Game.spawns)[0];
  spawn.spawnCreep([WORK, WORK, CARRY, MOVE, MOVE], "u");
  const c = Game.creeps.u;
  if (c && !c.spawning) {
    if (c.store.energy === 0) c.memory.fill = true;
    if (c.store.getFreeCapacity() === 0) c.memory.fill = false;
    const to = c.memory.fill ? c.room.storage : c.room.controller;
    if ((c.memory.fill ? c.withdraw(to, "energy") : c.upgradeController(to)) === ERR_NOT_IN_RANGE) c.moveTo(to);
  }`;

describe("invader gym", function () {
  this.timeout(30000);
  let dir = "";
  before(() => (dir = mkdtempSync(path.join(tmpdir(), "invader-gym-"))));
  after(() => {
    for (const f of readdirSync(dir)) unlinkSync(path.join(dir, f));
    rmdirSync(dir);
  });
  const bot = (loop: string): string => {
    const file = path.join(dir, "bot.js");
    writeFileSync(file, `module.exports.loop = () => { ${loop} };`);
    return file;
  };

  for (const colony of ["rcl4", "rcl8"]) {
    it(`${colony}: stored energy made into points is worth the same, less the wear of the creep`, () => {
      const file = bot(UPGRADER);
      const [snapshot] = grow(colony, file, dir, [100]);
      const run = play(snapshot, file, TICKS);
      const wear = (350 * TICKS) / 1500;
      assert.equal(run.mined, 0);
      assert.isAbove(run.made, 100, "nothing upgraded");
      assert.approximately(run.worth, -wear, 2);
    });
  }

  it("two runs from the same tick are the same", () => {
    const file = bot(UPGRADER);
    const [snapshot] = grow("rcl4", file, dir, [100]);
    assert.deepEqual(play(snapshot, file, TICKS), play(snapshot, file, TICKS));
  });

  it("a creep killed by the raid is counted, with the life it had left", () => {
    const file = bot(`Object.values(Game.spawns)[0].spawnCreep([MOVE], "victim");`);
    const [snapshot] = grow("rcl3", file, dir, [100]);
    const run = play(snapshot, file, TICKS, CASES.find((c: any) => c.colony === "rcl3"));
    assert.isAtLeast(run.killed, 1);
    assert.approximately(run.killedEnergy / run.killed, 47, 4);
    assert.isAbove(run.worth, -50 * run.killed - 50);
  });

  it("every case names a colony there is, once", () => {
    for (const c of CASES) assert.property(COLONIES, c.colony, c.name);
    assert.equal(new Set(CASES.map((c: any) => c.name)).size, CASES.length);
  });
});
