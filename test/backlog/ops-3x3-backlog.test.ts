import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";
import { CLAIMS } from "./claims";
import { measure } from "./windows";

describe("ops backlog", function () {
  this.timeout(600000);
  const bot = opsBot("ops-backlog");

  for (const c of CLAIMS) {
    const goal = c.atLeast !== undefined ? `>= ${c.atLeast}` : `<= ${c.atMost ?? 0}`;
    it(`${c.id} ${c.window}: ${c.says} ${goal}`, () => {
      const m = measure(c.window, bot.file);
      assert.equal(m.errors, 0);
      const value = Math.round(c.value(m) * 100) / 100;
      if (process.env.BACKLOG_VALUES) console.log(`VALUE|${c.id}|${c.window}|${c.says}|${goal}|${value}`);
      if (c.atLeast !== undefined) assert.isAtLeast(value, c.atLeast);
      else assert.isAtMost(value, c.atMost ?? 0);
    });
  }
});
