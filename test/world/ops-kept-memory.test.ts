import { assert } from "chai";
import { BORDERED_TERRAIN, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

describe("ops kept memory", function () {
  this.timeout(60000);
  const bot = opsBot("ops-kept-memory");

  function world() {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, strictMemory: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);
    const reads = { count: 0 };
    const bridge = sim._makeMemoryBridge.bind(sim);
    sim._makeMemoryBridge = () => {
      const raw = bridge();
      const get = raw.get;
      raw.get = () => {
        reads.count++;
        return get();
      };
      return raw;
    };
    return { sim, reads };
  }

  it("the bot parses Memory on its first tick and after a global reset, and on no other", () => {
    const { sim, reads } = world();
    runFor(sim, 100, () => undefined);
    assert.equal(reads.count, 1);
    sim.codeTimestamp += "x";
    runFor(sim, 100, () => undefined);
    assert.equal(reads.count, 2);
    assert.isAbove(Object.keys(JSON.parse(sim.memoryJson).creeps).length, 0, "the creeps' jobs were not saved");
    assert.deepEqual(sim.errors, []);
  });
});
