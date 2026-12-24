import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";
import { repairerBody } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const ROAD = Array.from({ length: 10 }, (_, i) => ({ x: 28 + i, y: 25 }));

/** A running RCL4 colony, every body fresh, with the road to its first source worn to `wear` of its hits. */
function wornRoad(botFile: string, wear: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "source", _id: "s2", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { level: 4, energy: 50 }),
    ...ROAD.map(t => ({ type: "road", ...t })),
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "m2", body: MINER, x: 11, y: 25 },
    { type: "creep", name: "h1", body: HAULER, x: 35, y: 26 },
    { type: "creep", name: "h2", body: HAULER, x: 15, y: 25 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 }
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", arrived: true },
    m2: { job: "mine:src:s2", arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
    h2: { job: "haul:src:s2->spawn:W0N0", arrived: true },
    f1: { job: "fill:spawn:W0N0", arrived: true }
  };
  for (const r of objects(sim).filter(o => o.type === "road")) r.hits = Math.round(r.hitsMax * wear);
  return sim;
}

const roads = (sim: any) => objects(sim).filter(o => o.type === "road");
const worst = (sim: any): number => Math.min(...roads(sim).map(r => r.hits / r.hitsMax));

describe("ops road repair", function () {
  this.timeout(120000);
  const bot = opsBot("ops-repair");

  // Below 30% a road is urgent and repaired even while a site is open; above it,
  // repair waits for building to finish (planner: "!hasActiveBuild || urgent").
  it("urgent roads (20%) get a repair op while a site is open", () => {
    const sim = wornRoad(bot.file, 0.2);
    assert.isTrue(
      runUntil(sim, 100, () => (plan(sim, ROOM)?.ops ?? []).some((o: any) => o.kind === "repair")),
      `no repair op in ${JSON.stringify((plan(sim, ROOM)?.ops ?? []).map((o: any) => o.kind))}`
    );
  });

  it("urgent roads are all lifted out of urgency within 800 ticks", () => {
    const sim = wornRoad(bot.file, 0.2);
    assert.isTrue(runUntil(sim, 800, () => worst(sim) >= 0.3), `worst road at ${(worst(sim) * 100).toFixed(0)}%`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("the repairer is the body the sizing module derives", () => {
    const sim = wornRoad(bot.file, 0.2);
    const repairer = () =>
      objects(sim).find(c => c.type === "creep" && (sim.memoryData.creeps?.[c.name]?.job ?? "").startsWith("repair:"));
    assert.isTrue(runUntil(sim, 800, repairer), "no repairer was hired");
    const count = (t: string) => repairer()!.body.filter((p: any) => p.type === t).length;
    const derived = repairerBody(800)!;
    assert.deepEqual({ work: count("work"), carry: count("carry"), move: count("move") }, derived);
  });
});
