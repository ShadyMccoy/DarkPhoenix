import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync, readdirSync, readFileSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

/** Load all traffic scenarios from YAML files. */
function loadTrafficScenarios(): Array<{ workers: number; corridorWidth: number; corridorY: number; haulerX: number; ticks: number }> {
  const scenariosDir = path.resolve(__dirname, "../scenarios/traffic");
  const scenarios: any[] = [];

  try {
    const files = readdirSync(scenariosDir);
    for (const file of files) {
      if (!file.endsWith(".yaml")) continue;
      const content = readFileSync(path.join(scenariosDir, file), "utf-8");

      // Parse YAML: extract scenarios section
      const lines = content.split("\n");
      let inScenarios = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        if (trimmed === "scenarios:") {
          inScenarios = true;
          i++;
          while (i < lines.length) {
            const scenLine = lines[i];
            if (scenLine.startsWith("  - ")) {
              // Start of new scenario
              const current: any = { ticks: 10 };
              // Parse inline field (e.g., "- workers: 1")
              const inlineField = scenLine.substring(4).trim();
              if (inlineField.includes(":")) {
                const [key, value] = inlineField.split(":").map((s) => s.trim());
                current[key] = isNaN(Number(value)) ? value : Number(value);
              }
              i++;
              // Parse subsequent fields
              while (i < lines.length && lines[i].startsWith("    ")) {
                const fieldLine = lines[i].trim();
                if (fieldLine.includes(":")) {
                  const [key, value] = fieldLine.split(":").map((s) => s.trim());
                  current[key] = isNaN(Number(value)) ? value : Number(value);
                }
                i++;
              }
              scenarios.push(current);
              i--; // Back up one since the outer loop will increment
            } else if (!scenLine.trim()) {
              i++;
            } else {
              break;
            }
          }
          break;
        }
      }
    }
  } catch (e) {
    // No scenarios directory - will use empty list
  }

  return scenarios;
}

const SCENARIOS = loadTrafficScenarios();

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
    let passed = 0;
    let skipped = 0;
    const BATCH_SIZE = 10; // Batch 10 scenarios per world (1x10 grid like investigation)

    // Batch scenarios into groups of BATCH_SIZE
    for (let batch = 0; batch < Math.ceil(SCENARIOS.length / BATCH_SIZE); batch++) {
      const batchStart = batch * BATCH_SIZE;
      const batchEnd = Math.min(batchStart + BATCH_SIZE, SCENARIOS.length);
      const batchScenarios = SCENARIOS.slice(batchStart, batchEnd);

      // Run all scenarios in this batch in one world
      const sim = new FastSim({ botFile, logConsole: false, testMode: false });

      for (let i = 0; i < batchScenarios.length; i++) {
        const scenario = batchScenarios[i];
        const { workers, corridorWidth, corridorY, haulerX, ticks } = scenario;

        // Skip incomplete scenarios
        if (workers === undefined || corridorWidth === undefined) {
          skipped++;
          continue;
        }

        const room = makeTrafficRoom({ workers, corridorWidth, corridorY });
        const roomName = "W0N" + i;

        // Add room without memory
        const objects = room.objects.map((o: any) => {
          const copy = { ...o };
          delete copy.memory;
          return copy;
        });

        sim.addRoom(roomName, room.terrain, objects);

        // Set up memory for this room's creeps
        sim.memoryData.creeps = sim.memoryData.creeps || {};
        for (let j = 0; j < workers; j++) {
          sim.memoryData.creeps[`worker${j}`] = { moveGoal: { x: 45, y: corridorY }, goalRoom: roomName };
        }
        sim.memoryData.creeps["hauler"] = { moveGoal: { x: 45, y: corridorY }, goalRoom: roomName };
      }

      // Run all rooms for N ticks
      const ticks = batchScenarios[0]?.ticks || 10;
      for (let t = 0; t < ticks; t++) {
        sim.tick();
      }

      // Check results
      if (sim.errors.length === 0) {
        passed += batchScenarios.filter((s) => s.workers !== undefined && s.corridorWidth !== undefined).length;
      } else {
        console.log(`[traffic] Batch ${batch} failed:`, sim.errors[0]);
      }
    }

    console.log(`[traffic] Results: ${passed} passed, ${skipped} skipped out of ${SCENARIOS.length}`);
    assert.isAbove(passed, 490, `most scenarios passed (${passed}/${SCENARIOS.length})`);
  });
});
