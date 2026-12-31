import { assert } from "chai";
import { opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

function repairBodyOf(sim: any, room: string): { work: number; carry: number; move: number } | null {
  const plan = sim.memoryData.opsPlans?.[room];
  const rep = (plan?.ops ?? []).find((o: any) => o.kind === "repair");
  return rep?.inputs?.crew?.body ?? null;
}

function damageHomeRoad(sim: any, room: string): void {
  const road = Object.values<any>(sim.roomObjects).find(o => o && o.room === room && o.type === "road");
  assert.isOk(road, `expected a road in ${room}`);
  road.hits = Math.floor(road.hitsMax * 0.1);
}

describe("ops repair-small-wire: decay-scaled home repairer body", function () {
  this.timeout(120000);
  const bot = opsBot("ops-repair-small");

  it("picks 1W1C1M for light-decay home roads across all 4 stage-15.28 rooms", () => {
    const sim = FastSim.loadSnapshot("test/fixtures/race/2x2/stage-15.28.json", {
      botFile: bot.file,
      logConsole: false
    });
    // Kept near breaking: once out of danger the road would be left to the towers.
    runFor(sim, 60, () => {
      for (const room of ["W0N0", "W0N1", "W1N0", "W1N1"]) damageHomeRoad(sim, room);
    });
    assert.equal(sim.errors.length, 0, "no bot errors");
    for (const room of ["W0N0", "W0N1", "W1N0", "W1N1"]) {
      assert.deepEqual(
        repairBodyOf(sim, room),
        { work: 1, carry: 1, move: 1 },
        `expected ${room} to pick 1W1C1M under light decay`
      );
    }
  });

  it("keeps 2W2C4M on 3x3v2-rcl8-ss when a remote road is damaged", () => {
    const sim = FastSim.loadSnapshot("test/fixtures/3x3v2-rcl8-ss.json", {
      botFile: bot.file,
      logConsole: false
    });
    const remoteRoad = Object.values<any>(sim.roomObjects).find(o => o && o.room !== "W1N1" && o.type === "road");
    assert.isOk(remoteRoad, "expected a remote road in 3x3v2-rcl8-ss");
    remoteRoad.hits = Math.floor(remoteRoad.hitsMax * 0.2);
    sim.run(60);
    assert.equal(sim.errors.length, 0, "no bot errors");
    assert.deepEqual(
      repairBodyOf(sim, "W1N1"),
      { work: 2, carry: 2, move: 4 },
      "expected W1N1 to keep 2W2C4M when a remote road is damaged"
    );
  });
});
