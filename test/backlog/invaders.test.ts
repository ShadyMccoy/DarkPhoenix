/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** The invader gym's claims. The whole table: `npm run gym:invaders`. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
const { CASES, runColony } = require("../sim/raidGym");

describe("backlog: invaders", function () {
  this.timeout(120000);
  const bot = opsBot("ops-invaders");
  const TICKS = 600;
  const run = (name: string): any => {
    const cases = CASES.filter((c: any) => c.name === name);
    assert.lengthOf(cases, 1, `no case called ${name}`);
    return runColony(cases[0].colony, cases, bot.file, TICKS)[0];
  };

  it("V01 the loop goes on while an invader is in sight", () => {
    assert.equal(run("home RCL2: one melee").stopped, 0, "ticks the loop threw");
  });

  it("V02 a loaded tower kills a lone raider at home, and nobody dies", () => {
    const raid = run("home RCL3, tower given: one melee");
    assert.equal(raid.end, "killed");
    assert.equal(raid.killed, 0, "creeps lost");
  });

  it("V03 a lone raider in a mined remote is killed", () => {
    assert.equal(run("remote: one melee").end, "killed");
  });

  it("V04 a raider with a healer in a mined remote is killed", () => {
    assert.equal(run("remote: melee + healer").end, "killed");
  });
});
