import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
import { netOver3 } from "../sim/keeperMiningCases";

describe("ops centre mining: what it is worth [netOver3]", function () {
  this.timeout(900000);
  const bot = opsBot("ops-centre-worth");

  it("the home gains 8 energy a tick on top of the keeper room alone, over three lifetimes", () => {
    const keeper = { rcl: 7, layout: "live W6S25" };
    assert.isAbove(netOver3(bot.file, { ...keeper, centre: true }) - netOver3(bot.file, keeper), 8);
  });
});
