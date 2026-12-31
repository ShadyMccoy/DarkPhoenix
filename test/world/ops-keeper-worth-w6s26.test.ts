/* eslint-disable @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
import { netOver3 } from "../sim/keeperMiningCases";
const { controlOf } = require("../sim/keeperGym");

describe("ops keeper mining: live W6S26 worth [netOver3]", function () {
  this.timeout(900000);
  const bot = opsBot("ops-keeper-mining");

  it("the home is worth 20 energy a tick more than without it, over three lifetimes", () => {
    const c = { rcl: 7, layout: "live W6S26" };
    assert.isAbove(netOver3(bot.file, c) - netOver3(bot.file, controlOf(c)), 20);
  });
});
