import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { drillGcl } = require("../../scripts/drill-gcl");
const FIXTURE = path.resolve(__dirname, "../fixtures/3x3v2-rcl8-ss.json");

describe("drill-gcl: zooming into an empire run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drill-gcl-"));
  const saved = path.join(dir, "mid.json");
  after(() => fs.rmSync(dir, { recursive: true }));

  it("a run resumed from a snapshot is the same run, tick for tick", function () {
    this.timeout(60000);
    drillGcl(FIXTURE, { ticks: 150, window: 150, save: saved });
    const whole = drillGcl(FIXTURE, { ticks: 300, window: 150 });
    const resumed = drillGcl(saved, { ticks: 150, window: 150 });
    const { cpu, netEt, ...last } = whole.windows[1];
    const { cpu: cpu2, netEt: netEt2, ...again } = resumed.windows[0];
    assert.deepEqual(again, last);
    assert.closeTo(cpu2, cpu, 1e-6);
    assert.closeTo(netEt2, netEt, 1e-6);
    assert.isAbove(last.rooms.length, 0);
  });

  it("the rooms' upgrading adds up to the account's, level 8 included", function () {
    this.timeout(60000);
    const { windows } = drillGcl(FIXTURE, { ticks: 150, window: 150 });
    const [w] = windows;
    assert.isAbove(w.rooms.find((r: any) => r.level === 8).upgraded, 5);
    assert.closeTo(w.rooms.reduce((n: number, r: any) => n + r.upgraded, 0), w.gclEt, 0.01);
  });
});
