import { assert } from "chai";
import { BORDERED_TERRAIN, opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { openRunLog, variance } = require("../sim/runLog");

const ROOM = "W0N0";

describe("ops run log", function () {
  this.timeout(120000);
  const bot = opsBot("ops-run-log");
  let sim: any;
  let rows: any[] = [];

  before(function () {
    sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 20, y: 27 },
      { type: "source", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);
    const log = openRunLog(sim, ROOM);
    for (let i = 0; i < 1000; i++) {
      sim.tick();
      log.observe();
    }
    rows = log.close();
  });

  const of = (type: string): any[] => rows.filter(r => r.type === type);
  const opsIn = (windows: any[]): any[] =>
    windows.reduce((all, w) => all.concat(Object.keys(w.ops).map(id => ({ id, ...w.ops[id] }))), []);

  it("a window every 100 ticks keeps CP, spawn use, buildings and piles", () => {
    const windows = of("window");
    assert.equal(windows.length, 10);
    const last = windows[9];
    assert.equal(last.cp, sim.roomSummary(ROOM).totalCp);
    assert.isAbove(windows[0].spawnBusy, 0);
    assert.property(last, "buildings");
    assert.property(last, "piles");
    assert.equal(sim.errors.length, 0);
  });

  it("each hauler op shows what it took and what it put down", () => {
    const hauls = opsIn(of("window")).filter(o => o.id.startsWith("haul:"));
    const sum = (key: string): number => hauls.reduce((s, o) => s + (o[key] || 0), 0);
    assert.isAbove(sum("took"), 0, "no hauler was seen picking anything up");
    assert.isAbove(sum("put"), 0, "no hauler was seen delivering");
    assert.isAtMost(sum("put"), sum("took"), "put down more than was ever picked up");
  });

  it("a spawn choice says which rule made it and what it chose from", () => {
    const choices = of("spawn");
    assert.isNotEmpty(choices);
    for (const c of choices) {
      assert.isString(c.rule);
      assert.isNotEmpty(c.queue);
      assert.isAtLeast(c.to, c.from);
    }
    assert.isTrue(choices.some(c => c.ready && c.order), "no choice ever bought anything");
  });

  it("a log yields promised against actual, per job and over time", () => {
    const report = variance(rows, 500);
    assert.deepEqual(
      report.overTime.map((r: any) => r.tick),
      [500, 1000]
    );
    const mine = report.jobs.filter((j: any) => j.job === "mine energy")[0];
    assert.isAbove(mine.promised, 0);
    assert.isAbove(mine.actual, 0);
    const gained = sim.roomSummary(ROOM).totalCp;
    const actualCp = report.overTime.reduce((sum: number, r: any) => sum + r.actual * 500, 0);
    assert.isAtLeast(actualCp, gained, "actual must cover the CP the controller shows");
  });

  it("the ops' own books are kept beside the measured ones", () => {
    const ops = opsIn(of("window"));
    assert.isTrue(ops.some(o => o.planned > 0 && o.actual > 0));
  });
});
