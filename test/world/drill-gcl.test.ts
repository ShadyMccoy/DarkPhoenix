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

  it("resuming from a snapshot is deterministic and stays close to the uninterrupted run", function () {
    this.timeout(60000);
    drillGcl(FIXTURE, { ticks: 150, window: 150, save: saved });
    const whole = drillGcl(FIXTURE, { ticks: 300, window: 150 });
    const resumedA = drillGcl(saved, { ticks: 150, window: 150 });
    const resumedB = drillGcl(saved, { ticks: 150, window: 150 });
    const last = whole.windows[1];
    const { cpu: cpuA, ...restA } = resumedA.windows[0];
    const { cpu: cpuB, ...restB } = resumedB.windows[0];
    assert.deepEqual(restA, restB);
    assert.closeTo(cpuA, cpuB, 1e-6);
    assert.equal(restA.errors, 0);
    assert.equal(restB.errors, 0);
    assert.equal(last.errors, 0);
    assert.equal(restA.tick, last.tick);
    assert.equal(restA.span, last.span);
    assert.isAbove(last.rooms.length, 0);
    assert.deepEqual(
      restA.rooms.map((r: any) => ({ room: r.room, level: r.level })),
      last.rooms.map((r: any) => ({ room: r.room, level: r.level }))
    );
    const total = (rooms: any[], key: string): number => rooms.reduce((n: number, r: any) => n + r[key], 0);
    assert.closeTo(restA.gclEt, last.gclEt, Math.max(0.05 * Math.abs(last.gclEt), 1e-6));
    assert.closeTo(total(restA.rooms, "mined"), total(last.rooms, "mined"), Math.max(0.10 * Math.abs(total(last.rooms, "mined")), 1e-6));
    assert.closeTo(total(restA.rooms, "built"), total(last.rooms, "built"), Math.max(0.10 * Math.abs(total(last.rooms, "built")), 1e-6));
    assert.closeTo(cpuA, last.cpu, Math.max(0.15 * Math.abs(last.cpu), 1e-6));
  });

  it("the rooms' upgrading adds up to the account's, level 8 included", function () {
    this.timeout(60000);
    const { windows } = drillGcl(FIXTURE, { ticks: 150, window: 150 });
    const [w] = windows;
    assert.isAbove(w.rooms.find((r: any) => r.level === 8).upgraded, 5);
    assert.closeTo(w.rooms.reduce((n: number, r: any) => n + r.upgraded, 0), w.gclEt, 0.01);
  });
});
