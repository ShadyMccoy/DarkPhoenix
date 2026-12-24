import { assert } from "chai";
import { OpOf } from "../../src/ops/contract";
import { OP_TYPES } from "../../src/ops/kinds";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

describe("ops contract in a room", function () {
  this.timeout(120000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-contract-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("the build op paves a road site in the remote room it mines", () => {
    const open = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
    );
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom("W1N1", open, [
      { type: "controller", x: 35, y: 12, owned: true, level: 3, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 20, y: 25, energy: 300 },
      { type: "source", x: 12, y: 25 }
    ]);
    sim.addRoom("W2N1", open, [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 },
      { type: "source", x: 42, y: 20 },
      { type: "constructionSite", x: 45, y: 20, structureType: "road", progress: 0, progressTotal: 1500 }
    ]);
    const paved = (): boolean =>
      (Object.values(sim.roomObjects) as { type: string; room: string }[]).some(
        o => o.type === "road" && o.room === "W2N1"
      );
    for (let i = 0; i < 4000 && !paved(); i++) sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(paved(), "nobody built the remote road");
  });

  it("every planned op carries exactly the score of its own inputs, and is booked", () => {
    const terrain = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (__, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
    );
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom("W0N0", terrain, [
      { type: "controller", x: 25, y: 8, owned: true, level: 2, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 25, y: 24, energy: 300 },
      { type: "source", x: 9, y: 25 },
      { type: "source", x: 43, y: 10 }
    ]);
    const kinds = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      const plan = sim.memoryData.opsPlans?.W0N0;
      for (const op of (plan?.ops ?? []) as OpOf<"mine">[]) {
        kinds.add(op.kind);
        const type = OP_TYPES[op.kind];
        assert.deepEqual(op.score, JSON.parse(JSON.stringify(type.score(op.inputs))), op.id);
        assert.equal(op.id, type.id(op.inputs, op.room));
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const built = (Object.values(sim.roomObjects) as { type: string }[]).filter(o => o.type === "extension");
    assert.isAbove(built.length, 0, "the build op never placed and raised a site");
    assert.includeMembers([...kinds], ["spawn", "mine", "haul", "upgrade", "build"]);
    assert.isAbove(Object.keys(sim.memoryData.opsVariance?.W0N0 ?? {}).length, 0, "nothing reconciled");
  });
});
