/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** The invader gym's claims. The whole table: `npm run gym:invaders`. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
const { RUNGS, baitsOf, shoot } = require("../sim/towerRange");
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

  it("V02 a loaded tower kills a lone raider at home, and nobody dies", () => {
    const raid = run("home RCL4: big melee");
    assert.equal(raid.end, "killed");
    assert.equal(raid.killed, 0, "creeps lost");
  });

  it("V03 a lone raider in a mined remote is killed", () => {
    assert.equal(run("remote: melee").end, "killed");
  });

  it("V04 a raider with a healer in a mined remote is killed", () => {
    assert.equal(run("remote: melee, healer").end, "killed");
  });

  describe("V08 towers alone", () => {
    const range = opsBot("tower-range", "test/sim/towerRules.ts");
    it("the live aim beats a boosted raider and its healer far out", () => {
      const rung = RUNGS.find((r: any) => r.name.startsWith("10 "));
      const stuck = baitsOf(rung).filter((bait: any) => !shoot(rung, "live", bait, range.file).beaten);
      assert.deepEqual(stuck, [], "baits where the raid stands");
    });
  });
});
