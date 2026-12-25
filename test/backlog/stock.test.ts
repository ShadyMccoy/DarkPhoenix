/** Rooms of the 1x10 strips that still leave energy banked or a site waiting. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runStrip, UPGRADE_ROOMS } = require("../sim/strip");

const TICKS = 2000;
const CLAIMS = [
  { id: "K01", rcl: 4, name: "300k" },
  { id: "K02", rcl: 4, name: "100k, controller beside" },
  { id: "K03", rcl: 5, name: "100k, hauled" }
];

describe("backlog: stock", function () {
  this.timeout(300000);
  const bot = opsBot("ops-stock-backlog");

  for (const c of CLAIMS) {
    it(`${c.id} RCL${c.rcl} ${c.name}: at least 80% of the bank is gone after ${TICKS} ticks`, () => {
      const situation = UPGRADE_ROOMS.find((r: any) => r.rcl === c.rcl && r.name === c.name);
      const [room] = runStrip(bot.file, [situation], TICKS).rooms;
      assert.isAtLeast(room.drawn, 0.8, `${room.stockLeft} still banked`);
    });
  }
});
