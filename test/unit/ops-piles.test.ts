import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runCase } = require("../../scripts/repro-piles");

describe("ops ground piles", function () {
  this.timeout(30000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-piles-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({
      entryPoints: ["src/ops/main.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: botFile
    });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("E: energy hauled to a linked controller is upgraded, not left to rot", () => {
    const r = runCase("E-ctrl-drop", botFile);
    assert.equal(r.errors, 0);
    assert.equal(r.residual, 0);
    assert.isBelow(r.places.ctrl?.loss ?? 0, 0.3, "pile loss at the controller, e/t");
    assert.isAbove(r.per.upgraded, 14, "energy upgraded, e/t");
  });
});
