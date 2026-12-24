import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);

/** RCL7 core around post (26,25), one source link near the spawn and one near the controller. */
function world(botFile: string) {
  const extensions = Array.from({ length: 50 }, (_, i) => ({
    type: "extension",
    x: 14 + (i % 10) * 2,
    y: 33 + Math.floor(i / 10) * 2,
    level: 7,
    energy: 100
  }));
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", x: 25, y: 8, owned: true, level: 7, progress: 0 },
    { type: "link", x: 25, y: 10 },
    { type: "spawn", name: "Spawn1", x: 25, y: 24, energy: 300 },
    { type: "storage", x: 25, y: 26, energy: 5000 },
    { type: "link", x: 27, y: 24 },
    { type: "source", x: 9, y: 25 },
    { type: "link", x: 11, y: 25 },
    { type: "source", x: 43, y: 10 },
    { type: "link", x: 41, y: 10 },
    ...extensions
  ]);
  return sim;
}

describe("ops core link", function () {
  this.timeout(120000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-core-link-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("fires every source link into the core link, which feeds the controller link", () => {
    const sim = world(botFile);
    const wires = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      const plan = sim.memoryData.opsPlans?.[ROOM];
      for (const op of plan?.ops ?? []) {
        if (op.kind !== "link") continue;
        const end = (id: string) => (id.startsWith("src:") ? "source" : id.split(":")[0]);
        wires.add(`${end(op.inputs.fromNodeId)}->${end(op.inputs.toNodeId)}`);
      }
    }
    assert.sameMembers([...wires], ["source->spawn", "spawn->ctrl"]);
  });
});

describe("ops teller in a room", function () {
  this.timeout(120000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-post-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("is born on the post, never leaves it, and keeps spawn and controller supplied", () => {
    const sim = world(botFile);
    const objects = () => Object.values(sim.roomObjects) as any[];
    const tellers = new Map<string, Set<string>>();
    let fed = 0;
    let spawnShort = 0;
    for (let i = 0; i < 4000; i++) {
      sim.tick();
      for (const o of objects()) {
        // Stands in for the extension filler, which the teller relies on.
        if (o.type === "extension") o.store.energy = 100;
        if (o.type === "creep" && !o.spawning && !o.body.some((p: any) => p.type === "move")) {
          if (!tellers.has(o._id)) tellers.set(o._id, new Set());
          tellers.get(o._id)!.add(`${o.x},${o.y}`);
        }
      }
      const controllerLink = objects().find(o => o.type === "link" && o.x === 25 && o.y === 10);
      if (controllerLink.store.energy > 0) fed++;
      const spawn = objects().find(o => o.type === "spawn");
      if (i > 500 && spawn.store.energy < 100 && !spawn.spawning) spawnShort++;
    }
    assert.isAtLeast(tellers.size, 2, "expected a teller and its replacement");
    for (const tiles of tellers.values()) assert.deepEqual([...tiles], ["26,25"]);
    assert.isAbove(fed, 2000, "controller link sat empty");
    assert.isBelow(spawnShort, 200, "spawn left empty");
    assert.equal(sim.errors.length, 0);
  });
});
