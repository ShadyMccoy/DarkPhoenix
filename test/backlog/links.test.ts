/** Links of one room supporting another that do nothing yet. Move each to test/world/ops-links.test.ts once it works. */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runLink } = require("../sim/links");

describe("backlog: links that do nothing yet (gym:links)", function () {
  this.timeout(180000);
  const bot = opsBot("ops-links-backlog");

  for (const id of ["terminal-build", "terminal-load", "terminal-send", "terminal-unload"]) {
    it(id, () => {
      const r = runLink(id, bot.file);
      assert.isTrue(r.ok, `${r.ask}: ${r.reading}`);
    });
  }
});
