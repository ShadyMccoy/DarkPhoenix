import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RESTART_CASES, assertLegal, restartRoom, runRestartGym } = require("../sim/restartGym");

/** The limits are proposals, a fifth to a third above the first readings, not owner rulings. */
const FULL_BY = [1500, 1500, 1500, 1600, 2400, 800, 2400];
const BOTH_SOURCES = 18;

describe("ops cold restart: no creeps, no energy, buildings standing", function () {
  this.timeout(180000);
  const bot = opsBot("ops-cold-restart");
  let gym: any;

  before(() => {
    gym = runRestartGym(bot.file);
  });

  RESTART_CASES.forEach((c: any, i: number) => {
    it(`RCL${c.rcl}, ${c.name}: everything full by ${FULL_BY[i]}, then both sources mined and energy put to work`, () => {
      const room = gym.rooms[i];
      assert.isNotNull(room.fullAt, "the extensions were never full");
      assert.isAtMost(room.fullAt, FULL_BY[i]);
      assert.isAtLeast(room.lateMinedEt, BOTH_SOURCES, "energy mined a tick at the end");
      assert.isAbove(room.work, 0, "nothing upgraded or built");
    });
  });

  it("no errors", () => assert.deepEqual(gym.errors.slice(0, 3), []));

  const blocked = (room: string) =>
    restartRoom({ rcl: 6 }, room).map((o: any) => (o.type === "container" && o.y === 22 ? { ...o, y: 21 } : o));

  it("the gym sees a room that cannot come back: a miner's container under an extension", () => {
    const { rooms } = runRestartGym(bot.file, { cases: [{ rcl: 6, name: "blocked" }], ticks: 1500, buildRoom: (_: any, r: string) => blocked(r) });
    assert.isNull(rooms[0].fullAt);
  });

  it("the gym refuses to build such a room by accident", () => {
    assert.throws(() => assertLegal(blocked("W0N0")), "both stand on 15,21");
  });
});
