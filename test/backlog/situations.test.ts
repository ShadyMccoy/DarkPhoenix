/** Single gaps, each watched in the saved world where it shows. */
import { assert } from "chai";
import * as path from "path";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const HOME = "W1N1";

describe("backlog: situations", function () {
  this.timeout(120000);
  const bot = opsBot("ops-situations");

  const load = (tick: number): any =>
    FastSim.loadSnapshot(path.join(__dirname, `../fixtures/3x3-t${tick}.json`), {
      botFile: bot.file,
      logConsole: false
    });
  const things = (sim: any): any[] => Object.values<any>(sim.roomObjects).filter(Boolean);
  const pileNear = (sim: any, x: number, y: number, reach: number): number =>
    things(sim)
      .filter(o => o.type === "energy" && o.room === HOME)
      .filter(o => Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) <= reach)
      .reduce((sum, o) => sum + o.energy, 0);

  it("B01 the plan never asks for a structure the room level does not allow", () => {
    const sim = load(7601);
    sim.run(600);
    const rcl = sim.roomSummary(HOME).rcl;
    for (const op of sim.memoryData.opsPlans[HOME].ops.filter((o: any) => o.kind === "build")) {
      const { structureType, room } = op.inputs.site;
      const standing = things(sim).filter(o => o.room === room && o.type === structureType).length;
      assert.isBelow(standing, C.CONTROLLER_STRUCTURES[structureType][rcl], `plans another ${structureType}`);
    }
  });

  it("B02 energy piled beside the spawn is moved on: under 2000 after 900 ticks", () => {
    const sim = load(7601);
    sim.run(900);
    assert.isBelow(pileNear(sim, 25, 25, 3), 2000);
  });

  it("B03 energy piled at the controller gets used: under 3000 after 1000 ticks", () => {
    const sim = load(7601);
    sim.run(1000);
    assert.isBelow(pileNear(sim, 25, 10, 4), 3000);
  });

});
