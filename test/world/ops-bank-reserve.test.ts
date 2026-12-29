import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CASES, runHubRoom } = require("../sim/hubGym");

describe("BANK-RESERVE: a spawn does not wait for energy the bank could have kept", function () {
  this.timeout(120000);
  const bot = opsBot("ops-bank-reserve");

  for (const id of ["D1", "D2"]) {
    const room = CASES.find((c: { id: string }) => c.id === id);
    it(`${id}, RCL${room.rcl} with ${room.name}: waits under 0.1% of ticks`, () => {
      const { empty, carrying, errors } = runHubRoom(bot.file, room);
      assert.equal(errors, 0);
      assert.isBelow(empty + carrying, 0.001, `bank empty ${100 * empty}%, not carried ${100 * carrying}%`);
    });
  }
});
