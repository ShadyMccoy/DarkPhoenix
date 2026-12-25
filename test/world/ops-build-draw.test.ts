/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildRate } from "../../src/primitives";
import { BORDERED_TERRAIN, opsBot, plan, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "move"];
const HAULER = ["carry", "carry", "carry", "move", "move", "move"];
const SMALL_BUILDER = ["work", "carry", "carry", "move", "move"];
const SMALL_UPGRADER = ["work", "work", "carry", "move"];
const SITE = "W0N0:28,25:extension";

const shape = (body: string[]) => ({
  work: body.filter(p => p === "work").length,
  carry: body.filter(p => p === "carry").length,
  move: body.filter(p => p === "move").length
});

/** Both chains haul home at 400 capacity; three builders of the 300 design hold the next site and
 * four upgraders of the 300 design stand at the controller. */
function world(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false });
  const crew: any[] = [];
  const jobs: Record<string, object> = {};
  const hire = (name: string, body: string[], x: number, y: number, job: string) => {
    crew.push({ type: "creep", name, body, x, y });
    jobs[name] = { job, arrived: true };
  };
  for (const [s, x] of [["s1", 11], ["s2", 39]] as const) {
    [0, 1, 2].forEach(i => hire(`m${s}${i}`, MINER, x, 24 + i, `mine:src:${s}`));
    [0, 1].forEach(i => hire(`h${s}${i}`, HAULER, x === 11 ? 14 : 36, 25 + i, `haul:src:${s}->spawn:${ROOM}`));
  }
  [0, 1, 2].forEach(i => hire(`b${i}`, SMALL_BUILDER, 27 + i, 23, `build:${SITE}`));
  [0, 1, 2, 3].forEach(i => hire(`u${i}`, SMALL_UPGRADER, 23 + i, 11, "upgrade:ctrl:c1"));
  hire("bridge", HAULER, 25, 20, `haul:spawn:${ROOM}->ctrl:c1`);
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "c1", type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
    { type: "source", _id: "s1", x: 10, y: 25 },
    { type: "source", _id: "s2", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "extension", x: 27, y: 26, energy: 50, level: 2 },
    { type: "extension", x: 28, y: 24, energy: 50, level: 2 },
    { type: "constructionSite", x: 28, y: 25, structureType: "extension" },
    ...crew
  ]);
  sim.memoryData.creeps = jobs;
  return sim;
}

describe("ops build draw", function () {
  this.timeout(120000);
  const bot = opsBot("ops-build-draw");

  it("builders of an older, smaller design leave the controller the energy they cannot burn", () => {
    const sim = world(bot.file);
    assert.isTrue(runUntil(sim, 5, () => plan(sim, ROOM)), "no plan");
    const ops = plan(sim, ROOM).ops;
    const build = ops.find((o: any) => o.kind === "build");
    const upgrade = ops.find((o: any) => o.kind === "upgrade");
    assert.exists(build, "no build op for the standing site");
    const each = build.score.gives[0].rate / build.target;
    const living = (3 * each * buildRate(shape(SMALL_BUILDER), build.inputs.dist)) / buildRate(build.body, build.inputs.dist);
    const left = build.inputs.supply.rate - living;
    assert.isAtLeast(upgrade?.inputs.supply.rate ?? 0, left * 0.75, `the builders burn ${living.toFixed(1)} of ${build.inputs.supply.rate.toFixed(1)} e/t`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
