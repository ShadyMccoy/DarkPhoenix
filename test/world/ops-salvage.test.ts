import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, plan, rangeTo, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const FAR = { x: 44, y: 30 };
const BY_SPAWN = { x: 25, y: 22 };
const NEAR = { x: 17, y: 25 };
const BESIDE_NEAR = { x: 16, y: 26 };
const BESIDE_FAR = { x: 43, y: 31 };

/** A working room, then `amount` energy dropped at `at`. */
function world(botFile: string, at: { x: number; y: number }, amount: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
    { type: "source", ...NEAR },
    { type: "source", ...FAR },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(10, { energy: 50, level: 3 })
  ]);
  const chains = () => [...opsOf(sim, "mine"), ...opsOf(sim, "haul")].filter((o: any) => /src:.*->spawn|^mine/.test(o.id));
  const settled = () =>
    chains().length >= 4 &&
    chains().every((o: any) => crewOf(sim, o.id).length >= o.target) &&
    opsOf(sim, "upgrade").some((o: any) => crewOf(sim, o.id).length > 0) &&
    crewOf(sim, `salvage:${ROOM}`).length === 0;
  assert.isTrue(runUntil(sim, 2500, settled), "the room never got going");
  drop(sim, at, amount);
  return sim;
}

const drop = (sim: any, at: { x: number; y: number }, energy: number, id = "spill"): void => {
  sim.roomObjects[id] = { _id: id, type: "energy", room: ROOM, ...at, energy, resourceType: "energy" };
};
const opsOf = (sim: any, kind: string): any[] => (plan(sim, ROOM)?.ops ?? []).filter((o: any) => o.kind === kind);
const crewOf = (sim: any, job: string): SimObject[] =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === job);
const lyingAt = (sim: any, at: { x: number; y: number }): number =>
  objects(sim)
    .filter(o => o.type === "energy" && rangeTo(o, at) <= 2)
    .reduce((sum, o) => sum + o.energy, 0);

describe("ops salvage", function () {
  this.timeout(120000);
  const bot = opsBot("ops-salvage");

  it("a pile its own haulers cannot lift gets one crew, and the same crew clears the next one", () => {
    const sim = world(bot.file, BESIDE_FAR, 4000);
    let job = "";
    const staffed = () => {
      job = opsOf(sim, "salvage")[0]?.id ?? "";
      return job !== "" && crewOf(sim, job).length > 0;
    };
    assert.isTrue(runUntil(sim, 300, staffed), "nobody was sent for the pile");
    const crew = crewOf(sim, job).map(c => c.name);
    assert.lengthOf(crew, 1);

    assert.isTrue(runUntil(sim, 900, () => opsOf(sim, "salvage").length === 0), "the pile was never cleared");
    assert.isBelow(lyingAt(sim, FAR), 1200);
    drop(sim, BESIDE_NEAR, 4000);
    const moved = () => opsOf(sim, "salvage")[0]?.inputs.supply.at !== undefined && lyingAt(sim, NEAR) < 1200;
    assert.isTrue(runUntil(sim, 600, moved), "the second pile was never cleared");
    assert.deepEqual(crewOf(sim, job).map(c => c.name), crew);
    assert.equal(sim.errors.length, 0);
  });

  it("nobody is sent while the spawn already has more than it can spend", () => {
    const sim = world(bot.file, BESIDE_FAR, 4000);
    drop(sim, BY_SPAWN, 5000, "hoard");
    const sent = runUntil(sim, 300, () => {
      drop(sim, BY_SPAWN, 5000, "hoard");
      return opsOf(sim, "salvage").length > 0;
    });
    assert.isFalse(sent, "energy was fetched to a spawn that is already full");
  });

  it("what a source's own haulers lift in a visit is not salvage", () => {
    const sim = world(bot.file, BESIDE_FAR, 300);
    assert.isFalse(runUntil(sim, 300, () => opsOf(sim, "salvage").length > 0));
  });
});
