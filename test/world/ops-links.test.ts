/** The links of one room supporting another that work today, each on its own (npm run gym:links). */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runLink } = require("../sim/links");

describe("ops links: each step of supporting another room does its task", function () {
  this.timeout(180000);
  const bot = opsBot("ops-links");

  for (const id of ["start-storage", "start-young", "carry-1", "carry-2", "absorb-6"]) {
    it(id, () => {
      const r = runLink(id, bot.file);
      assert.equal(r.errors, 0);
      assert.isTrue(r.ok, `${r.ask}: ${r.reading}`);
    });
  }
});
