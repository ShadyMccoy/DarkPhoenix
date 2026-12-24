import { assert } from "chai";
import * as path from "path";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const SNAPSHOT = path.join(__dirname, "../fixtures/3x3-t2401.json");
const HOME = "W1N1";
const LEAD = 200;
const TICKS = 200;
const FLOOR = 25;

describe("ops upgrader turnover", function () {
  this.timeout(120000);
  const bot = opsBot("ops-upgrader-lock");

  it("3x3 from tick 2401 keeps CP + construction points above 25 a tick over ticks 2601-2801", () => {
    const sim = FastSim.loadSnapshot(SNAPSHOT, { botFile: bot.file, logConsole: false });
    sim.run(LEAD);
    let built = 0;
    sim.onCreepAction = (_creep: unknown, action: string, delta: number) => {
      if (action === "build") built -= delta;
    };
    const cp = sim.roomSummary(HOME).totalCp;
    sim.run(TICKS);
    const upgraded = sim.roomSummary(HOME).totalCp - cp;
    assert.equal(sim.errors.length, 0);
    assert.isAbove((upgraded + built) / TICKS, FLOOR, `CP ${upgraded} + construction ${built}`);
  });
});

describe("ops upgrader turnover, long view", function () {
  this.timeout(120000);
  const bot = opsBot("ops-upgrader-long");

  it("3x3 is still upgrading after the first generation of upgraders has died", () => {
    const sim = FastSim.loadSnapshot(SNAPSHOT, { botFile: bot.file, logConsole: false });
    sim.run(1400);
    const cp = sim.roomSummary(HOME).totalCp;
    sim.run(400);
    assert.isAbove((sim.roomSummary(HOME).totalCp - cp) / 400, 10);
    assert.equal(sim.errors.length, 0);
  });
});
