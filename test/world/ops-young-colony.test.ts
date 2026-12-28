import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runLink } = require("../sim/links");

describe("ops young colony: fast settling miners and prioritized builders", function () {
  this.timeout(180000);
  const bot = opsBot("ops-young-colony");

  it("spawn1-build: settles with 1:1 MOVE miners (walk <= 85t), builds by +180t, and finishes first spawn in <= 1000t", () => {
    const r = runLink("spawn1-build", bot.file);
    assert.equal(r.errors, 0, "no bot errors");
    assert.isNotNull(r.minerWalk, "settling miner never arrived");
    assert.isAtMost(r.minerWalk, 85, `settling miner walked too slowly: ${r.minerWalk}t (${r.reading})`);
    assert.isNotNull(r.firstBuild, "settling builder never built");
    assert.isAtMost(r.firstBuild, 180, `first build took too long: +${r.firstBuild}t (${r.reading})`);
    assert.isNotNull(r.built, "first spawn never built");
    assert.isAtMost(r.built, 1000, `first spawn took too long: +${r.built}t (${r.reading})`);
  });
});
