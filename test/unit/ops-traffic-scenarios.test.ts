import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/** Traffic scenarios: workers blocking corridors of different widths. */
const SCENARIOS = [
  { workers: 2, corridorWidth: 1, corridorY: 25, ticks: 5 },
  { workers: 3, corridorWidth: 1, corridorY: 25, ticks: 5 },
  { workers: 4, corridorWidth: 1, corridorY: 25, ticks: 5 },
  { workers: 2, corridorWidth: 2, corridorY: 25, ticks: 5 },
  { workers: 3, corridorWidth: 2, corridorY: 25, ticks: 5 },
];

/** Create a corridor scenario with N workers and 1 hauler, all with movement goals. */
function makeTrafficRoom(params: { workers: number; corridorWidth: number; corridorY: number }) {
  const { workers, corridorWidth, corridorY } = params;
  const terrain = Array(2500).fill("#");

  // Clear a corridor of specified width, centered vertically
  const corridorStart = Math.max(1, corridorY - Math.floor(corridorWidth / 2));
  const corridorEnd = corridorStart + corridorWidth - 1;
  for (let y = corridorStart; y <= corridorEnd; y++) {
    for (let x = 1; x <= 45; x++) {
      terrain[y * 50 + x] = ".";
    }
  }

  const objects: any[] = [
    { type: "controller", x: 25, y: 24, level: 7, owned: true },
  ];

  // Workers evenly spaced along corridor
  const spacing = Math.floor(35 / (workers + 1));
  for (let i = 0; i < workers; i++) {
    const x = 10 + (i + 1) * spacing;
    const creep: any = {
      type: "creep",
      name: `worker${i}`,
      x,
      y: corridorY,
      body: ["work", "move"],
      memory: { moveGoal: { x: 45, y: corridorY }, goalRoom: "W0N0" },
    };
    objects.push(creep);
  }

  // Hauler starts left, moves right through workers
  objects.push({
    type: "creep",
    name: "hauler",
    x: 1,
    y: corridorY,
    body: ["carry", "move"],
    memory: { moveGoal: { x: 45, y: corridorY }, goalRoom: "W0N0" },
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

  it("ops handles creeps in corridors with traffic (systematic sweep)", () => {
    for (const scenario of SCENARIOS) {
      const { workers, corridorWidth, corridorY, ticks } = scenario;
      const room = makeTrafficRoom({ workers, corridorWidth, corridorY });
      const sim = new FastSim({ botFile, logConsole: false, testMode: false });

      // Remove memory from objects before adding room
      const objects = room.objects.map((o: any) => {
        const copy = { ...o };
        delete copy.memory;
        return copy;
      });

      const added = sim.addRoom("W0N0", room.terrain, objects);

      // Set up memory for creeps after they're created
      for (const obj of room.objects) {
        if (obj.memory && obj.type === "creep") {
          const creep = added.find((a: any) => a.name === obj.name);
          if (creep && sim.memoryData) {
            sim.memoryData.creeps = sim.memoryData.creeps || {};
            sim.memoryData.creeps[obj.name] = obj.memory;
          }
        }
      }

      for (let t = 0; t < ticks; t++) {
        sim.tick();
      }

      const hauler = Object.values<any>(sim.roomObjects).find(
        (o: any) => o?.name === "hauler"
      );

      assert.equal(
        sim.errors.length,
        0,
        `w=${workers} cw=${corridorWidth} y=${corridorY}: no errors`
      );
      assert.isOk(hauler, `w=${workers} cw=${corridorWidth}: hauler exists`);
      assert.isAbove(
        hauler.x,
        1,
        `w=${workers} cw=${corridorWidth}: hauler moved right (x=${hauler.x})`
      );
    }
  });
});
