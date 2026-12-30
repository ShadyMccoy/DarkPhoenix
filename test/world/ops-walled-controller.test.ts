/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
const {
  AWAY,
  HOME,
  SEATS,
  buildWalled,
  ctrlWallOf,
  fillHome,
  isReserver,
  reservedFor,
  wallsOf
} = require("../sim/walledGym");

const NODE = "ctrl:awayCtrl";
const LIVE_HITS = 7661;
const reservers = (sim: any): any[] => objects(sim).filter(o => o.type === "creep" && isReserver(o));
const opsOf = (sim: any, kind: string): any[] => plan(sim, HOME).ops.filter((o: any) => o.kind === kind);
const mined = (sim: any): boolean => opsOf(sim, "mine").some(o => o.inputs.sourceNodeId === "src:awaySource");

describe("ops walled controller", function () {
  this.timeout(60000);
  const bot = opsBot("ops-walled-controller");

  it("breaks the wall in the time it promised, and only then hires the reserver", () => {
    const sim = buildWalled({ walls: [], ctrlHits: LIVE_HITS }, bot.file);
    const breakers = new Set<string>();
    let hiredAt = 0;
    let promised = 0;
    const opened = runUntil(sim, 1200, () => {
      fillHome(sim);
      assert.lengthOf(reservers(sim), 0, "a reserver was hired with the wall still up");
      for (const o of objects(sim)) {
        if (o.type === "creep" && sim.memoryData.creeps[o.name]?.job === `breach:${NODE}`) breakers.add(o.name);
      }
      if (breakers.size > 0 && !hiredAt) {
        hiredAt = sim.gameTime;
        const note = plan(sim, HOME).chains.find((c: string) => c.startsWith("breach"))!;
        promised = Number(/open in (\d+)t/.exec(note)![1]);
      }
      return !ctrlWallOf(sim);
    });
    assert.isTrue(opened, "the wall still stands");
    assert.equal(breakers.size, 1, "one breaker is enough");
    assert.closeTo(sim.gameTime - hiredAt, promised, promised * 0.15);
    assert.isTrue(
      runUntil(sim, 400, () => (fillHome(sim), reservedFor(sim) > 0)),
      "never reserved"
    );
    assert.lengthOf(opsOf(sim, "breach"), 0, "still breaking");
    assert.equal(sim.errors.length, 0);
  });

  it("walls too thick to pay back in 5,000 ticks: the source is mined, and nobody goes to the controller", () => {
    const sim = buildWalled({ walls: [], ctrlHits: 50000000 }, bot.file);
    let digs = false;
    runFor(sim, 700, () => {
      fillHome(sim);
      digs = digs || mined(sim);
      assert.lengthOf(reservers(sim), 0);
      assert.lengthOf(opsOf(sim, "breach"), 0);
    });
    assert.isTrue(digs, "the source was given up with the controller");
    assert.equal(sim.errors.length, 0);
  });

  it("source and controller both walled: the source is opened first", () => {
    const sim = buildWalled({ walls: SEATS, ctrlHits: LIVE_HITS }, bot.file);
    assert.isTrue(
      runUntil(sim, 1500, () => {
        fillHome(sim);
        return !ctrlWallOf(sim);
      }),
      "the controller's wall still stands"
    );
    assert.equal(wallsOf(sim).length, SEATS.length - 1);
    assert.equal(sim.errors.length, 0);
  });

  it("a reserver already outside the wall, as in E1S27, waits there and goes in when it falls", () => {
    const sim = buildWalled({ walls: [], ctrlHits: LIVE_HITS }, bot.file);
    assert.isTrue(
      runUntil(sim, 1200, () => (fillHome(sim), ctrlWallOf(sim).hits < LIVE_HITS)),
      "no breaker came"
    );
    const body = ["claim", "claim", "move", "move"];
    sim.addRoomObjects(AWAY, [{ type: "creep", name: "stuck", body, x: 37, y: 5 }]);
    sim.memoryData.creeps.stuck = { job: `reserve:${NODE}`, opRoom: HOME, spawnedAt: 1 };
    assert.isTrue(
      runUntil(sim, 200, () => (fillHome(sim), reservedFor(sim) > 0)),
      "never reserved"
    );
    assert.deepEqual(
      reservers(sim).map(c => c.name),
      ["stuck"],
      "another reserver was hired"
    );
    assert.equal(sim.errors.length, 0);
  });
});
