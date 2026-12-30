import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

interface Sample {
  tick: number;
  usedBeforeIntent: number;
  usedAfterIntent: number;
  rc: number;
  decision: "fast" | "slow";
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-det-cpu-"));
  try {
    fn(dir);
  } finally {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
}

const PROBE_BOT = `module.exports.loop = () => {
  if (Memory.busyWaitMs) {
    const until = Date.now() + Memory.busyWaitMs;
    while (Date.now() < until) {}
    delete Memory.busyWaitMs;
  }
  const usedBeforeIntent = Game.cpu.getUsed();
  const spawn = Game.spawns.Spawn1;
  const rc = spawn ? spawn.spawnCreep([MOVE], "c" + Game.time) : -1;
  const usedAfterIntent = Game.cpu.getUsed();
  const decision = usedAfterIntent > 1 ? "slow" : "fast";
  Memory.samples = Memory.samples || [];
  Memory.samples.push({ tick: Game.time, usedBeforeIntent, usedAfterIntent, rc, decision });
};`;

function makeSpawnSim(opts: Record<string, unknown> = {}): any {
  const sim = new FastSim({ botCode: PROBE_BOT, ...opts });
  sim.addRoom("W0N0", BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 1 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
  ]);
  return sim;
}

describe("FastSim deterministic CPU accounting", () => {
  it("defaults deterministicCpu to true and ignores wall-clock busy-waits while preserving res.wallMs", () => {
    const fastSim = makeSpawnSim();
    const busySim = makeSpawnSim();
    assert.strictEqual(fastSim.deterministicCpu, true);
    assert.strictEqual(busySim.deterministicCpu, true);

    busySim.memoryData.busyWaitMs = 7;

    const fastTick1 = fastSim.tick();
    const busyTick1 = busySim.tick();
    const fastTick2 = fastSim.tick();
    const busyTick2 = busySim.tick();

    assert.isEmpty(fastSim.errors);
    assert.isEmpty(busySim.errors);
    assert.isAtLeast(busyTick1.wallMs, 4, "res.wallMs must still measure real elapsed time");
    assert.strictEqual(fastTick1.intentCpu, 0.2);
    assert.strictEqual(busyTick1.intentCpu, 0.2);
    assert.strictEqual(fastTick2.intentCpu, 0);
    assert.strictEqual(busyTick2.intentCpu, 0);

    const fastSamples = fastSim.memoryData.samples as Sample[];
    const busySamples = busySim.memoryData.samples as Sample[];
    assert.strictEqual(fastSamples[0].rc, C.OK);
    assert.strictEqual(busySamples[0].rc, C.OK);
    assert.strictEqual(fastSamples[0].usedBeforeIntent, 0);
    assert.strictEqual(busySamples[0].usedBeforeIntent, 0);
    assert.strictEqual(fastSamples[0].usedAfterIntent, fastTick1.intentCpu);
    assert.strictEqual(busySamples[0].usedAfterIntent, busyTick1.intentCpu);
    assert.strictEqual(fastSamples[1].usedAfterIntent, fastTick2.intentCpu);
    assert.strictEqual(busySamples[1].usedAfterIntent, busyTick2.intentCpu);
    assert.strictEqual(fastSamples[0].decision, "fast");
    assert.strictEqual(busySamples[0].decision, "fast");
    assert.strictEqual(
      JSON.stringify(busySim.memoryData),
      JSON.stringify(fastSim.memoryData),
      "Memory and decisions must be bit-identical regardless of wall-clock jitter"
    );
  });

  it("reports real wall-clock elapsed ms in Game.cpu.getUsed() when deterministicCpu is false", () => {
    const sim = makeSpawnSim({ deterministicCpu: false });
    assert.strictEqual(sim.deterministicCpu, false);

    sim.memoryData.busyWaitMs = 7;
    const res = sim.tick();
    assert.isEmpty(sim.errors);
    assert.isAtLeast(res.wallMs, 4);

    const sample = (sim.memoryData.samples as Sample[])[0];
    assert.strictEqual(sample.rc, C.OK);
    assert.strictEqual(res.intentCpu, 0.2);
    assert.isAbove(sample.usedBeforeIntent, 0);
    assert.isAbove(sample.usedAfterIntent, res.intentCpu);
    assert.isAtLeast(sample.usedAfterIntent - res.intentCpu, 4);
    assert.strictEqual(sample.decision, "slow");
  });

  it("forwards deterministicCpu through FastSim.loadSnapshot for both default true and explicit false", () => {
    withTempDir(dir => {
      const snapFile = path.join(dir, "det-cpu.json");
      const base = makeSpawnSim();
      base.saveSnapshot(snapFile);

      const detSim = FastSim.loadSnapshot(snapFile, { botCode: PROBE_BOT });
      assert.strictEqual(detSim.deterministicCpu, true);
      detSim.memoryData.busyWaitMs = 7;
      const detRes = detSim.tick();
      assert.isEmpty(detSim.errors);
      assert.isAtLeast(detRes.wallMs, 4);
      const detSample = (detSim.memoryData.samples as Sample[])[0];
      assert.strictEqual(detSample.rc, C.OK);
      assert.strictEqual(detRes.intentCpu, 0.2);
      assert.strictEqual(detSample.usedBeforeIntent, 0);
      assert.strictEqual(detSample.usedAfterIntent, detRes.intentCpu);
      assert.strictEqual(detSample.decision, "fast");

      const wallSim = FastSim.loadSnapshot(snapFile, { botCode: PROBE_BOT, deterministicCpu: false });
      assert.strictEqual(wallSim.deterministicCpu, false);
      wallSim.memoryData.busyWaitMs = 7;
      const wallRes = wallSim.tick();
      assert.isEmpty(wallSim.errors);
      assert.isAtLeast(wallRes.wallMs, 4);
      const wallSample = (wallSim.memoryData.samples as Sample[])[0];
      assert.strictEqual(wallSample.rc, C.OK);
      assert.strictEqual(wallRes.intentCpu, 0.2);
      assert.isAbove(wallSample.usedBeforeIntent, 0);
      assert.isAbove(wallSample.usedAfterIntent, wallRes.intentCpu);
      assert.isAtLeast(wallSample.usedAfterIntent - wallRes.intentCpu, 4);
      assert.strictEqual(wallSample.decision, "slow");
    });
  });
});
