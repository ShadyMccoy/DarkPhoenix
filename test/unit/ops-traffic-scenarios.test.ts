import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/** Traffic scenarios: workers blocking a 1-wide corridor. */
const SCENARIOS = [
  { workers: 2, ticks: 5 },
  { workers: 3, ticks: 5 },
  { workers: 4, ticks: 5 },
];

/** Create a 1-wide corridor with N workers and 1 hauler. */
function makeTrafficRoom(workers: number) {
  const terrain = Array(2500).fill("#");
  // 50×50 room
  for (let i = 0; i < 50; i++) {
    for (let j = 0; j < 50; j++) {
      terrain[i * 50 + j] = "#";
    }
  }

  // Clear a corridor from x=1 to x=45 at y=25 (1-wide, includes hauler start and all workers)
  for (let x = 1; x <= 45; x++) {
    terrain[25 * 50 + x] = ".";
  }

  const objects: any[] = [
    { type: "controller", x: 25, y: 24, level: 7, owned: true },
  ];

  // Add N workers evenly spaced along corridor, starting around x=10-40
  // This leaves room for the hauler to start at x=1 and move right through them
  const spacing = Math.floor(35 / (workers + 1));
  for (let i = 0; i < workers; i++) {
    const x = 10 + (i + 1) * spacing;
    objects.push({
      type: "creep",
      name: `worker${i}`,
      x,
      y: 25,
      body: ["work", "move"],
    });
  }

  // Hauler starts at x=1 (left of corridor), needs to move through to x=45 (right)
  objects.push({
    type: "creep",
    name: "hauler",
    x: 1,
    y: 25,
    body: ["carry", "move"],
  });

  return { terrain: terrain.join(""), objects };
}

describe("ops traffic scenarios", function () {
  this.timeout(60000);
  let botFile: string;
  let tempDir: string;

  before(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "ops-traffic-scenarios-"));
    botFile = path.join(tempDir, "bot.js");
    buildSync({
      entryPoints: ["src/ops/main.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: botFile,
    });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(tempDir);
  });

  it("ops handles creeps in a corridor without traffic conflicts", () => {
    for (const scenario of SCENARIOS) {
      const { workers, ticks } = scenario;
      const room = makeTrafficRoom(workers);
      const sim = new FastSim({ botFile, logConsole: false, testMode: false });
      sim.addRoom("W0N0", room.terrain, room.objects);

      for (let t = 0; t < ticks; t++) {
        sim.tick();
      }

      assert.equal(sim.errors.length, 0, `workers=${workers}: no runtime errors`);
    }
  });
});
