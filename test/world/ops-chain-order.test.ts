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
  const known = new Set<string>();
  runFor(sim, ticks, () => {
    for (const o of objects(sim)) {
      if (o.type === "spawn") o.store.energy = 300;
      if (o.type === "extension") o.store.energy = 50;
      const job = o.type === "creep" && !known.has(o.name) ? sim.memoryData.creeps?.[o.name]?.job : undefined;
      if (!job) continue;
      known.add(o.name);
      jobs.push(job);
    }
  });
  assert.equal(sim.errors.length, 0, sim.errors[0]);
  return { jobs, ops: plan(sim, HOME).ops as any[] };
}

describe("ops hiring order: one whole chain, then the next", function () {
  this.timeout(120000);
  const bot = opsBot("ops-chain-order");
  let jobs: string[];
  let ops: any[];
  const serves = (job: string, name: string): boolean =>
    new RegExp(`^(mine|haul|roadHaul):src:${name}(->|$)|^reserve:ctrl:${name}Ctrl$`).test(job);
  const when = (name: string): number[] => jobs.map((j, i) => (serves(j, name) ? i : -1)).filter(i => i >= 0);
  const wanted = (name: string): number =>
    ops
      .filter(o => serves(o.id, name))
      // A reserver whose claim is banked is wanted by nobody, but it was hired.
      .reduce((n, o) => n + (o.kind === "reserve" ? 1 : o.target), 0);

  before(() => ({ jobs, ops } = hires(bot.file, 900)));

  it("both neighbours get a miner, haulers and a reserver", () => {
    for (const name of Object.keys(REMOTES)) assert.isAtLeast(when(name).length, 3, `${name}: ${jobs.join(", ")}`);
  });

  for (const name of Object.keys(REMOTES)) {
    it(`the ${name} room is mined and hauled before anyone is sent to reserve it`, () => {
      const kinds = when(name)
        .slice(0, wanted(name))
        .map(i => jobs[i].split(":")[0]);
      assert.equal(kinds.indexOf("reserve"), kinds.length - 1, `hired in order: ${kinds.join(", ")}`);
    });
  }

  it("the second neighbour is not opened until the first is fully staffed", () => {
    const [first, second] = Object.keys(REMOTES).sort((a, b) => when(a)[0] - when(b)[0]);
    const done = when(first)[wanted(first) - 1];
    assert.isAbove(when(second)[0], done, `hired in order: ${jobs.join(", ")}`);
  });
});

describe("ops hiring order: a sink the bank cannot pay for", function () {
  this.timeout(120000);
  const bot = opsBot("ops-chain-blocked");

  // The bank is held just under the builder's price: waiting for it would idle the spawn for good.
  it("does not hold up the next source", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const body = (parts: Record<string, number>): string[] =>
      Object.keys(parts).reduce<string[]>((all, p) => all.concat(Array(parts[p]).fill(p)), []);
    sim.addRoom(HOME, OPEN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "source", _id: "one", x: 35, y: 25 },
      { type: "source", _id: "two", x: 8, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 30 }),
      { type: "creep", name: "miner", body: body({ work: 5, move: 1 }), x: 34, y: 25, ttl: 1500 },
      { type: "creep", name: "hauler", body: body({ carry: 6, move: 6 }), x: 31, y: 25, ttl: 1500 },
      { type: "creep", name: "filler", body: body({ carry: 8, move: 8 }), x: 26, y: 26, ttl: 1500 }
    ]);
    sim.memoryData.creeps = {
      miner: { job: "mine:src:one", arrived: true },
      hauler: { job: `haul:src:one->spawn:${HOME}`, arrived: true },
      filler: { job: `fill:spawn:${HOME}`, arrived: true }
    };
    const jobs = new Set<string>();
    runFor(sim, 250, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 30;
        if (o.type === "creep") jobs.add(sim.memoryData.creeps?.[o.name]?.job ?? "");
      }
    });
    const costOf = (o: any): number => o.body.work * 100 + (o.body.carry + o.body.move) * 50;
    const builder = plan(sim, HOME).ops.find((o: any) => o.kind === "build");
    assert.isAbove(costOf(builder), 900, "the builder must be out of reach for this to ask anything");
    assert.isTrue(jobs.has("mine:src:two"), `jobs staffed: ${[...jobs].join(", ")}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
