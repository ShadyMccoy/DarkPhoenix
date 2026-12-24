import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
import { minerBody } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

function wiped(botFile: string, level: number, exts: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(exts, { level })
  ]);
  return sim;
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
const live = (sim: any) => objects(sim).filter(o => o.type === "creep" && !o.spawning);

const CASES = [
  { rcl: 2, exts: 5 },
  { rcl: 3, exts: 10 },
  { rcl: 4, exts: 20 },
  { rcl: 5, exts: 30 }
];

describe("ops recovery from a wipe", function () {
  this.timeout(120000);
  const bot = opsBot("ops-recovery");

  for (const c of CASES) {
    it(`RCL${c.rcl} +${c.exts} empty extensions: a hauler is bringing energy home within 450 ticks`, () => {
      const sim = wiped(bot.file, c.rcl, c.exts);
      const hauling = () => live(sim).some(k => /^(haul|roadHaul):src/.test(jobOf(sim, k.name)));
      assert.isTrue(runUntil(sim, 450, hauling), "the colony still had no hauler at t450");
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }

  // A recovery-sized miner must not hold the mine op's headcount for its whole
  // life once the room can pay for the real body.
  it("a live undersized miner is joined by the derived body once extensions are full", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "s1", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(10, { level: 4, energy: 50 }),
      { type: "creep", name: "small_miner", body: ["work", "work", "carry", "move"], x: 39, y: 25 },
      { type: "creep", name: "hauler", body: [...Array(6).fill("carry"), ...Array(6).fill("move")], x: 30, y: 25 }
    ]);
    sim.memoryData.creeps = {
      small_miner: { job: "mine:src:s1", arrived: true },
      hauler: { job: "haul:src:s1->spawn:W0N0", arrived: true }
    };
    const derived = minerBody(800)!.work;
    const bigMiner = () =>
      live(sim).some(k => jobOf(sim, k.name) === "mine:src:s1" && k.body.filter((p: any) => p.type === "work").length >= derived);
    assert.isTrue(runUntil(sim, 200, bigMiner), `no ${derived}W miner joined the 2W one`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
