import { assert } from "chai";
import { opsBot, runUntil } from "../sim/opsWorld";
import { BETWEEN, FAR, farClaimed, runOn, splitWorld, stockHome } from "../sim/splitWorld";

describe("ops split portal close (SPLIT-2)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-split-portal-close");

  it("scouts a room beyond a closing portal without claiming it when closes is 700", () => {
    const CLOSES = 700;
    const sim = splitWorld(bot.file, CLOSES);
    runOn(sim, CLOSES - 10);
    assert.isAbove(sim.memoryData.opsRooms?.[FAR]?.seen ?? 0, 0, "scout should still see the room beyond an open portal");
    assert.equal(sim.memoryData.opsRooms?.[BETWEEN]?.portals?.[0]?.closes, CLOSES);
    assert.isFalse(farClaimed(sim), "claimed a room that is about to be cut off");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });

  it("refuses to claim when the portal closes after claim arrival but before a spawn could stand", () => {
    const CLOSES = 1200;
    const sim = splitWorld(bot.file, CLOSES);
    runOn(sim, CLOSES - 10);
    assert.isAbove(sim.memoryData.opsRooms?.[FAR]?.seen ?? 0, 0, "scout should still see the room beyond an open portal");
    assert.isFalse(farClaimed(sim), "claimed a room whose portal closes before a spawn could stand");
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });

  it("still claims through a decaying portal that stays open long enough for a spawn to stand", () => {
    const CLOSES = 3000;
    const sim = splitWorld(bot.file, CLOSES);
    assert.isTrue(
      runUntil(sim, 1500, () => (stockHome(sim), farClaimed(sim))),
      "refused to claim through a portal with plenty of time left"
    );
    assert.deepEqual(sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR")), []);
  });
});
