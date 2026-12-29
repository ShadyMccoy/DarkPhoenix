import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const FIXTURES = path.resolve(__dirname, "../fixtures");
const HOME = "W1N1";
const BENCHMARK = /^3x3(v2)?-rcl\d(-ss)?\.json$/;

interface Tile {
  x: number;
  y: number;
}
const at = (t: Tile): string => `${t.x},${t.y}`;

/** Extensions the layout would not put there, and those standing on a filler's lane. */
function misfits(file: string, botFile: string): { offPlan: string[]; onLane: string[] } {
  const sim = FastSim.loadSnapshot(file, { botFile, logConsole: false });
  sim.tick();
  assert.deepEqual(sim.errors, []);
  const { sacs, extensions } = sim.memoryData.layouts[HOME] as { sacs: { path: Tile[] }[]; extensions: Tile[] };
  const planned = new Set(extensions.map(at));
  const lanes = new Set(sacs.reduce<string[]>((all, s) => all.concat(s.path.map(at)), []));
  const standing = (Object.values(sim.roomObjects) as any[])
    .filter(o => o && o.room === HOME && o.type === "extension")
    .map(at);
  assert.isAbove(standing.length, 0, `${path.basename(file)} has no extensions to judge`);
  return { offPlan: standing.filter(t => !planned.has(t)), onLane: standing.filter(t => lanes.has(t)) };
}

describe("the benchmark rooms", function () {
  this.timeout(60000);
  const bot = opsBot("layout-probe", "test/sim/layoutProbe.ts");

  for (const name of fs.readdirSync(FIXTURES).filter(f => BENCHMARK.test(f))) {
    it(`${name} is laid out as the bot lays rooms out today`, () => {
      assert.deepEqual(
        misfits(path.join(FIXTURES, name), bot.file),
        { offPlan: [], onLane: [] },
        "the layout changed: take new snapshots (node scripts/audit-v2.js --update-fixtures) and move the old ones to test/fixtures/remodel"
      );
    });
  }
});
