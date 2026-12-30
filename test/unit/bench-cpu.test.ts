import { assert } from "chai";
import fs from "fs";
import path from "path";

const benchCpu = require("../../scripts/bench-cpu.js");

describe("bench-cpu script helpers", () => {
  it("parses CLI options including --fixture, --snap, --ticks, --warmup, and --json", () => {
    const opts = benchCpu.parseArgs([
      "--fixture",
      "test/fixtures/3x3v2-rcl7-ss.json",
      "--snap",
      "test/fixtures/race/grid/start.json",
      "--ticks",
      "50",
      "--warmup",
      "10",
      "--json",
      "--no-fog"
    ]);
    assert.deepEqual(opts.fixtures, ["test/fixtures/3x3v2-rcl7-ss.json", "test/fixtures/race/grid/start.json"]);
    assert.equal(opts.bundle, null);
    assert.equal(opts.ticks, 50);
    assert.equal(opts.warmup, 10);
    assert.equal(opts.json, true);
    assert.equal(opts.fog, false);
  });

  it("defaults to committed fixtures when none are specified and rejects invalid counts", () => {
    const defaults = benchCpu.parseArgs([]);
    assert.isAbove(defaults.fixtures.length, 0);
    for (const f of defaults.fixtures) assert.isTrue(fs.existsSync(path.resolve(f)), `missing default fixture ${f}`);
    assert.throws(() => benchCpu.parseArgs(["--ticks", "0"]), /positive integer/);
    assert.throws(() => benchCpu.parseArgs(["--warmup", "-1"]), /non-negative integer/);
  });

  it("instruments src/ops/main.ts imports and loop export without touching disk", () => {
    const mainPath = path.resolve("src/ops/main.ts");
    const source = fs.readFileSync(mainPath, "utf8");
    const instrumented = benchCpu.instrumentMain(source);
    assert.include(instrumented, "__benchBuildNodeGraph");
    assert.include(instrumented, "__benchPlanRoom");
    assert.include(instrumented, "__benchPickSpawn");
    assert.include(instrumented, "__benchRunOp");
    assert.include(instrumented, "__benchResolveTraffic");
    assert.include(instrumented, "__bench.begin();");
    assert.include(instrumented, "__bench.end(");
    assert.equal(fs.readFileSync(mainPath, "utf8"), source);
  });

  it("summarizes phase stats, replan split, intent CPU, and formats a readable table", () => {
    const samples = [
      {
        total: 10,
        buildNodeGraph: 4,
        planRoom: 0,
        pickSpawn: 1,
        runOp: 3,
        resolveTraffic: 0.5,
        other: 1.5,
        calls: { buildNodeGraph: 1, planRoom: 0, pickSpawn: 1, runOp: 10, resolveTraffic: 1 },
        intentCpu: 2
      },
      {
        total: 20,
        buildNodeGraph: 4,
        planRoom: 8,
        pickSpawn: 1,
        runOp: 4,
        resolveTraffic: 1,
        other: 2,
        calls: { buildNodeGraph: 1, planRoom: 2, pickSpawn: 2, runOp: 12, resolveTraffic: 1 },
        intentCpu: 4
      }
    ];
    const report = benchCpu.summarize(
      {
        fixture: "sample.json",
        bundle: "src/ops/main.ts (esbuild instrumented)",
        instrumented: true,
        warmup: 5,
        fog: true,
        cpuLimit: 272,
        bucket: 0,
        plansHash: "abc123",
        creepsHash: "def456",
        errors: 0,
        profile: null
      },
      samples
    );
    assert.equal(report.total.mean, 15);
    assert.equal(report.phases.buildNodeGraph.mean, 4);
    assert.closeTo(report.phases.planRoom.sharePct, (4 / 15) * 100, 1e-9);
    assert.equal(report.phases.runOp.callsPerTick, 11);
    assert.equal(report.replans.ticks, 1);
    assert.equal(report.replans.calls, 2);
    assert.equal(report.replans.replanTick.planRoomMean, 8);
    assert.equal(report.replans.nonReplanTick.totalMean, 10);
    assert.equal(report.intentCpu.mean, 3);

    const text = benchCpu.formatSummary(report);
    for (const label of ["buildNodeGraph", "planRoom", "pickSpawn", "runOp", "resolveTraffic", "other", "Replan split", "Intent CPU/tick", "errors 0"]) {
      assert.include(text, label);
    }
  });
});
