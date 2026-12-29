import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const PASS = { x: 25, y: 25 };
const POCKET = { x: 25, y: 24 };

/** Whichever filler stands in the pocket wants the pass, so the two trade places tick after tick. */
const BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    for (const name of ["f1", "f2"]) {
      const filler = Game.creeps[name];
      filler.memory.job = "fill:bank";
      if (filler.pos.x === ${POCKET.x} && filler.pos.y === ${POCKET.y}) filler.move(BOTTOM);
    }
    const miner = Game.creeps["miner"];
    miner.memory.job = "mine:src";
    if (miner.pos.x > 20) miner.move(LEFT);
    resolveTraffic();
  };
`;

function corridor(): string[] {
  const g = Array.from({ length: 50 }, () => Array(50).fill("#"));
  for (let x = 18; x <= 32; x++) g[PASS.y][x] = ".";
  g[POCKET.y][POCKET.x] = ".";
  return g.map(r => r.join(""));
}

describe("ops traffic queue", function () {
  this.timeout(60000);
  let dir: string;
  let bot: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-traffic-queue-"));
    bot = path.join(dir, "bot.js");
    buildSync({
      stdin: { contents: BOT, resolveDir: "src/ops", loader: "ts" },
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: bot
    });
  });
  after(() => {
    unlinkSync(bot);
    rmdirSync(dir);
  });

  it("lets a miner through two fillers that keep trading places", () => {
    const sim = new FastSim({ botFile: bot, logConsole: false });
    const body = { fill: ["carry", "move"], mine: ["work", "move"] };
    sim.addRoom(ROOM, corridor(), [
      { type: "controller", x: 18, y: 25, owned: true, level: 6, progress: 0 },
      { type: "creep", name: "f1", ...PASS, body: body.fill },
      { type: "creep", name: "f2", ...POCKET, body: body.fill },
      { type: "creep", name: "miner", x: PASS.x + 1, y: PASS.y, body: body.mine }
    ]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const miner = (): any => Object.values<any>(sim.roomObjects).find(o => o?.name === "miner");
    for (let t = 0; t < 60 && miner().x >= PASS.x; t++) sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isBelow(miner().x, PASS.x, "the miner never got past the fillers");
  });
});
