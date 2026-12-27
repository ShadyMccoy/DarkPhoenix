import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/** Two workers want the same tile of a 1-wide corridor; a hauler wants past. */
const BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  const goal: Record<string, number> = { waiting: 6, coming: 6, hauler: 10 };
  export const loop = (): void => {
    beginTraffic();
    for (const c of Object.values(Game.creeps)) if (c.pos.x !== goal[c.name]) c.moveTo(goal[c.name], 25);
    resolveTraffic();
  };
`;

describe("ops traffic", function () {
  this.timeout(30000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-traffic-"));
    botFile = path.join(dir, "bot.js");
    buildSync({
      stdin: { contents: BOT, resolveDir: "src/ops", loader: "ts" },
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: botFile
    });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("a hauler gets past two workers that want the same tile", () => {
    const terrain = Array.from({ length: 50 }, (_, y) => (y === 25 ? "." : "#").repeat(50));
    const creep = (name: string, x: number, body: string[]) => ({ type: "creep", name, x, y: 25, body });
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom("W0N0", terrain, [
      { type: "controller", x: 1, y: 24, owned: true, level: 1, progress: 0 },
      creep("hauler", 4, ["carry", "move"]),
      creep("coming", 5, ["work", "move"]),
      creep("waiting", 6, ["work", "move"])
    ]);
    sim.run(12);
    const hauler = Object.values<any>(sim.roomObjects).find(o => o?.name === "hauler");
    assert.equal(sim.errors.length, 0);
    assert.equal(hauler.x, 10, "hauler's tile after 12 ticks");
  });

  it("a creep walks round one that belongs to someone else", () => {
    const terrain = Array.from({ length: 50 }, (_, y) => (y === 25 || y === 26 ? "." : "#").repeat(50));
    const sim = new FastSim({ botFile, logConsole: false });
    // Another player's creep: the simulator gives an invader its own AI, and it would attack.
    sim.users.foe = { _id: "foe", username: "foe" };
    sim.addRoom("W0N0", terrain, [
      { type: "controller", x: 1, y: 24, owned: true, level: 1, progress: 0 },
      { type: "creep", name: "hauler", x: 4, y: 25, body: ["carry", "move"] },
      { type: "creep", name: "stranger", x: 6, y: 25, body: ["attack", "move"], user: "foe" }
    ]);
    sim.run(8);
    const hauler = Object.values<any>(sim.roomObjects).find(o => o?.name === "hauler");
    assert.deepEqual(sim.errors, []);
    assert.equal(hauler.x, 10, "hauler's tile after 8 ticks");
  });
});
