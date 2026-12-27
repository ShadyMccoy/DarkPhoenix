import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/**
 * Loaded hauler (`d: true`) tries to cross a 1-wide choke occupied by an empty
 * hauler (`d: false`) whose own move into an adjacent pocket is blocked by
 * another empty hauler stuck against an arrived miner. Because the blocking
 * empty hauler has an active move intent, the loaded hauler cannot shove it
 * back until STUCK_TICKS elapses.
 */
const BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    const loaded = Game.creeps["loaded"];
    if (loaded) {
      loaded.memory.job = "haul:src->bank";
      loaded.memory.d = true;
      if (loaded.pos.x !== 10) loaded.moveTo(10, 25);
    }
    const empty = Game.creeps["empty"];
    if (empty) {
      empty.memory.job = "haul:src->bank";
      empty.memory.d = false;
      if (empty.pos.x === 6 && empty.pos.y === 25) empty.move(TOP);
    }
    const pocket = Game.creeps["pocket"];
    if (pocket) {
      pocket.memory.job = "haul:src->bank";
      pocket.memory.d = false;
      if (pocket.pos.x === 6 && pocket.pos.y === 24) pocket.move(TOP);
    }
    const miner = Game.creeps["miner"];
    if (miner) {
      miner.memory.job = "mine:src";
      miner.memory.arrived = true;
    }
    resolveTraffic();
  };
`;

const TRANSIENT_BOT = `
  import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
  installTraffic();
  export const loop = (): void => {
    beginTraffic();
    const loaded = Game.creeps["loaded"];
    if (loaded) {
      loaded.memory.job = "haul:src->bank";
      loaded.memory.d = true;
      if (loaded.pos.x !== 10) loaded.moveTo(10, 25);
    }
    const passer = Game.creeps["passer"];
    if (passer) {
      passer.memory.job = "haul:src->bank";
      passer.memory.d = false;
      if (passer.pos.x !== 6 || passer.pos.y !== 24) passer.move(TOP);
    }
    const blocker = Game.creeps["blocker"];
    if (blocker) {
      blocker.memory.job = "haul:src->bank";
      blocker.memory.d = false;
      // Blocks (6,24) on tick 1 with its own intent, then steps aside to (6,23) on tick 2.
      if (Game.time === 1) blocker.move(RIGHT);
      else if (blocker.pos.y !== 23) blocker.move(TOP);
    }
    resolveTraffic();
  };
`;

function compileInline(dir: string, name: string, contents: string): string {
  const out = path.join(dir, `${name}.js`);
  buildSync({
    stdin: { contents, resolveDir: "src/ops", loader: "ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: out
  });
  return out;
}

function chokeTerrain(): string[] {
  const g = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => (y === 25 && x >= 3 && x <= 12 ? "." : "#"))
  );
  g[24][6] = ".";
  g[23][6] = ".";
  return g.map(r => r.join(""));
}

describe("ops traffic stuck threshold", function () {
  this.timeout(30000);
  let dir: string;
  let botFile: string;
  let transientBotFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-traffic-stuck-"));
    botFile = compileInline(dir, "choke", BOT);
    transientBotFile = compileInline(dir, "transient", TRANSIENT_BOT);
  });

  after(() => {
    unlinkSync(botFile);
    unlinkSync(transientBotFile);
    rmdirSync(dir);
  });

  it("loaded hauler breaks a blocked empty hauler bottleneck within 8 ticks instead of stalling 10+ ticks", () => {
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom("W0N0", chokeTerrain(), [
      { type: "controller", x: 3, y: 24, owned: true, level: 4, progress: 0 },
      { type: "creep", name: "loaded", x: 5, y: 25, body: ["carry", "move"], energy: 50 },
      { type: "creep", name: "empty", x: 6, y: 25, body: ["carry", "move"], energy: 0 },
      { type: "creep", name: "pocket", x: 6, y: 24, body: ["carry", "move"], energy: 0 },
      { type: "creep", name: "miner", x: 6, y: 23, body: ["work", "move"], energy: 0 }
    ]);
    sim.run(8);
    const loaded = Object.values<any>(sim.roomObjects).find(o => o?.name === "loaded");
    assert.deepEqual(sim.errors, []);
    assert.equal(loaded.x, 10, `loaded hauler stalled at (${loaded.x},${loaded.y}) instead of clearing bottleneck`);
  });

  it("does not shove an empty hauler that clears the lane after a 1-tick block", () => {
    const sim = new FastSim({ botFile: transientBotFile, logConsole: false });
    sim.addRoom("W0N0", chokeTerrain(), [
      { type: "controller", x: 3, y: 24, owned: true, level: 4, progress: 0 },
      { type: "creep", name: "loaded", x: 5, y: 25, body: ["carry", "move"], energy: 50 },
      { type: "creep", name: "passer", x: 6, y: 25, body: ["carry", "move"], energy: 0 },
      { type: "creep", name: "blocker", x: 6, y: 24, body: ["carry", "move"], energy: 0 }
    ]);
    sim.run(3);
    const passer = Object.values<any>(sim.roomObjects).find(o => o?.name === "passer");
    const loaded = Object.values<any>(sim.roomObjects).find(o => o?.name === "loaded");
    assert.deepEqual(sim.errors, []);
    assert.deepEqual([passer.x, passer.y], [6, 24], "passer should step into the pocket rather than be shoved back");
    assert.isAtLeast(loaded.x, 7, "loaded hauler should advance once passer steps into the pocket");
  });
});
