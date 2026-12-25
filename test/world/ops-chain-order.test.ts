import { assert } from "chai";
import { extensions, objects, opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const REMOTES: Record<string, string> = { near: "W0N1", far: "W2N1" };
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

/**
 * One source at home and one in each of two neutral neighbours, energy never
 * short: the only thing asked is the order bodies are hired in.
 */
function hires(botFile: string, ticks: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
    { type: "source", _id: "home", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { level: 3, energy: 50 })
  ]);
  for (const name of Object.keys(REMOTES)) {
    sim.addRoom(REMOTES[name], OPEN, [
      { type: "controller", _id: `${name}Ctrl`, x: 25, y: 40, owned: false, level: 0 },
      { type: "source", _id: name, x: name === "near" ? 10 : 20, y: 25 }
    ]);
  }
  const jobs: string[] = [];
  /** Every job held at the moment each body was hired: a creep may join a chain it was not born for. */
  const held: string[][] = [];
  const known = new Set<string>();
  runFor(sim, ticks, () => {
    for (const o of objects(sim)) {
      if (o.type === "spawn") o.store.energy = 300;
      if (o.type === "extension") o.store.energy = 50;
      const job = o.type === "creep" && !known.has(o.name) ? sim.memoryData.creeps?.[o.name]?.job : undefined;
      if (!job) continue;
      known.add(o.name);
      jobs.push(job);
      held.push(objects(sim).filter(c => c.type === "creep").map(c => sim.memoryData.creeps?.[c.name]?.job ?? ""));
    }
  });
  assert.equal(sim.errors.length, 0, sim.errors[0]);
  return { jobs, held, ops: plan(sim, HOME).ops as any[] };
}

describe("ops hiring order: one whole chain, then the next", function () {
  this.timeout(120000);
  const bot = opsBot("ops-chain-order");
  let jobs: string[];
  let held: string[][];
  let ops: any[];
  const serves = (job: string, name: string): boolean =>
    new RegExp(`^(mine|haul|roadHaul):src:${name}(->|$)|^reserve:ctrl:${name}Ctrl$`).test(job);
  const when = (name: string): number[] => jobs.map((j, i) => (serves(j, name) ? i : -1)).filter(i => i >= 0);
  const wanted = (name: string): number =>
    ops
      .filter(o => serves(o.id, name))
      // A reserver whose claim is banked is wanted by nobody, but it was hired.
      .reduce((n, o) => n + (o.kind === "reserve" ? 1 : o.target), 0);

  before(() => ({ jobs, held, ops } = hires(bot.file, 900)));

  it("both neighbours get a miner, haulers and a reserver", () => {
    for (const name of Object.keys(REMOTES)) assert.isAtLeast(when(name).length, 3, `${name}: ${jobs.join(", ")}`);
  });

  for (const name of Object.keys(REMOTES)) {
    it(`the ${name} room is mined and hauled before anyone is sent to reserve it`, () => {
      const kinds = held[jobs.indexOf(`reserve:ctrl:${name}Ctrl`)].filter(j => serves(j, name)).map(j => j.split(":")[0]);
      assert.includeMembers(kinds, ["mine", "haul"], `at work when the reserver was hired: ${kinds.join(", ")}`);
    });
  }

  it("the second neighbour is not opened until the first is fully staffed", () => {
    const [first, second] = Object.keys(REMOTES).sort((a, b) => when(a)[0] - when(b)[0]);
    const done = when(first)[wanted(first) - 1];
    assert.isAbove(when(second)[0], done, `hired in order: ${jobs.join(", ")}`);
  });
});
