/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { TIMINGS, hunters, keeperWorld, settle } from "../sim/keeperCrew";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { ORPHAN_CASES, HANDOVER_GAIN, PATIENCE, runOrphanCase } = require("../sim/orphanGym");

const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));

function addHome(sim: any, name: string, level: number, spawn?: string): void {
  sim.addRoom(name, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", _id: `${name}a`, x: 15, y: 25 },
    ...(spawn ? [{ type: "spawn", name: spawn, x: 25, y: 25, energy: 300 }] : []),
    ...extensions(level === 4 ? 20 : 0, { energy: 50, level }),
    ...towers(level)
  ]);
}

/** Endless energy: the only limit on hiring is the headcount. */
function tick(sim: any): void {
  sim.tick();
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

describe("ops handover: the crew goes with the job", function () {
  this.timeout(120000);
  const bot = opsBot("ops-handover");
  let result: any;
  before(() => {
    result = runOrphanCase(
      ORPHAN_CASES.find((c: any) => c.id === "handover"),
      bot.file
    );
  });

  it("the colony gets as much energy as if it had kept its sponsor", () => {
    const { changed, twin } = result;
    assert.isAbove(twin.gained, 0, "nothing was built without a handover either");
    assert.isAtLeast(changed.gained, HANDOVER_GAIN * twin.gained, "energy into the colony's spawn site");
  });

  it("the new sponsor hires no builder for a colony that has its crew", () => {
    assert.equal(result.changed.crewHired, 0);
  });

  it("nobody is left without work", () => {
    assert.equal(result.changed.stranded, 0, `creeps without work for more than ${PATIENCE} ticks in a row`);
    assert.equal(result.changed.errors, 0);
  });

  it("a remote room's reserver works on for the room that takes it over, and no second one is hired", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.memoryData.claimRooms = false;
    addHome(sim, "W2N1", 4, "Old");
    addHome(sim, "W1N1", 4);
    sim.addRoom("W0N1", OPEN, [
      { type: "controller", x: 25, y: 10 },
      { type: "source", _id: "W0N1a", x: 15, y: 25 },
      { type: "source", _id: "W0N1b", x: 15, y: 35 }
    ]);
    const reservers = (): SimObject[] =>
      objects(sim).filter(o => o.type === "creep" && /^reserve:/.test(sim.memoryData.creeps?.[o.name]?.job ?? ""));
    const reserving = (): boolean => reservers().some(c => c.room === "W0N1" && sim.memoryData.creeps[c.name].arrived);
    for (let t = 0; t < 1000 && !reserving(); t++) tick(sim);
    assert.isTrue(reserving(), "the far room never reserved it");
    const before = reservers().map(c => c.name);

    sim.addRoomObjects("W1N1", [{ type: "spawn", name: "Near", x: 25, y: 25, energy: 300 }]);
    for (let t = 0; t < 150; t++) tick(sim);
    const mines = sim.memoryData.opsPlans.W1N1.ops.some((o: any) => o.id === "mine:src:W0N1a");
    assert.isTrue(mines, "the near room did not take the remote over");
    assert.deepEqual(
      reservers().map(c => c.name),
      before
    );
    assert.equal(sim.errors.length, 0);
  });

  it("a hunter works for the room that hunts its keeper room, whoever hired it", () => {
    const sim = keeperWorld(bot.file, { rcl: 7, layout: "live W6S25" }, TIMINGS[0]);
    addHome(sim, "W0N9", 2, "Elsewhere");
    assert.isTrue(settle(sim), "the keeper room was never held");
    const before = hunters(sim).map(h => h.name);
    for (const name of before) sim.memoryData.creeps[name].opRoom = "W0N9";
    runFor(sim, 60);
    assert.deepEqual(
      hunters(sim).map(h => h.name),
      before
    );
    assert.equal(sim.errors.length, 0);
  });
});
