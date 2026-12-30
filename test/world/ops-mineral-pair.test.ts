/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  BORDERED_TERRAIN,
  extensions,
  find,
  objects,
  opsBot,
  plan,
  rangeTo,
  runFor,
  runUntil,
  towers
} from "../sim/opsWorld";
import { mineralCrew } from "../../src/sizing";
import { worthOf } from "../../src/ops/worth";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const ORE = "H";
const MINERAL = { x: 37, y: 13 };
const GROWN: Record<number, { exts: number; size: number; spawns: number }> = {
  6: { exts: 40, size: 50, spawns: 1 },
  7: { exts: 50, size: 100, spawns: 2 },
  8: { exts: 60, size: 200, spawns: 3 }
};
const SPAWNS = [
  { x: 25, y: 25 },
  { x: 22, y: 22 },
  { x: 28, y: 22 }
];

interface Setup {
  amount?: number;
  stock?: number;
  bank?: number;
  terminal?: boolean;
}

function world(botFile: string, rcl: number, { amount = 70000, stock = 0, bank = 50000, terminal = true }: Setup = {}) {
  const { exts, size, spawns } = GROWN[rcl];
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: rcl, progress: 0 },
    { type: "source", x: 12, y: 25 },
    { type: "source", x: 38, y: 25 },
    { type: "mineral", ...MINERAL, mineralType: ORE, mineralAmount: amount, density: 3 },
    { type: "extractor", ...MINERAL, owned: true, user: "bot" },
    { type: "container", x: MINERAL.x - 1, y: MINERAL.y + 1 },
    ...SPAWNS.slice(0, spawns).map((at, i) => ({ type: "spawn", name: `Spawn${i + 1}`, ...at, energy: 300 })),
    { type: "storage", x: 25, y: 23, energy: bank, store: { energy: bank, [ORE]: stock } },
    ...(terminal ? [{ type: "terminal", x: 27, y: 24, energy: 5000 }] : []),
    ...towers(rcl),
    ...extensions(exts, { energy: size, level: rcl })
  ]);
  return sim;
}

const left = (sim: any): number => find(sim, "mineral")!.mineralAmount;
const stored = (sim: any): number =>
  objects(sim)
    .filter(o => o.type === "storage" || o.type === "terminal")
    .reduce((sum, o) => sum + (o.store[ORE] || 0), 0);
const crewOf = (sim: any, kind: string) =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job?.startsWith(`${kind}:`));
const shape = (creep: any) => {
  const n = (type: string) => creep.body.filter((p: any) => p.type === type).length;
  return { work: n("work"), carry: n("carry"), move: n("move") };
};
const op = (sim: any, kind: string) => plan(sim, ROOM)?.ops.find((o: any) => o.kind === kind);

describe("ops mineral pair: a standing miner and its hauler work the home mineral", function () {
  this.timeout(180000);
  const bot = opsBot("ops-mineral-pair");

  for (const rcl of [6, 7, 8]) {
    it(`RCL${rcl} with a terminal: the crew is the one the sizing derives, and its ore reaches the terminal at 85% of the promise`, () => {
      const sim = world(bot.file, rcl);
      const { exts, size, spawns } = GROWN[rcl];
      assert.isTrue(
        runUntil(sim, 1500, () => crewOf(sim, "mineMineral").length > 0 && crewOf(sim, "haulMineral").length > 0),
        "never hired a miner and a hauler"
      );
      const { dist, crew } = op(sim, "haulMineral").inputs;
      const derived = mineralCrew(spawns * 300 + exts * size, dist, crew.walk, worthOf(ORE), left(sim))!;
      assert.deepEqual(shape(crewOf(sim, "mineMineral")[0]), derived.miner);
      assert.deepEqual(shape(crewOf(sim, "haulMineral")[0]), derived.hauler);
      assert.isTrue(
        runUntil(sim, 300, () => stored(sim) > 0),
        "nothing delivered"
      );
      const from = stored(sim);
      runFor(sim, 1000);
      assert.isAtLeast((stored(sim) - from) / 1000, 0.85 * derived.rate);
      assert.isAbove(find(sim, "terminal")!.store[ORE], 0, "the ore went elsewhere");
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }

  it("RCL8 with more banked than upgrading can use: more miners, digging on the same tick, each on its own container", () => {
    const sim = world(bot.file, 8, { bank: 300000 });
    const { exts, size, spawns } = GROWN[8];
    assert.isTrue(
      runUntil(sim, 2000, () => crewOf(sim, "mineMineral").filter(c => !c.spawning).length >= 2),
      "never hired a second miner"
    );
    runFor(sim, 500);
    const { dist, crew } = op(sim, "haulMineral").inputs;
    const { miner } = mineralCrew(spawns * 300 + exts * size, dist, crew.walk, worthOf(ORE), left(sim))!;
    const digs: number[] = [];
    let last = left(sim);
    runFor(sim, 600, () => {
      if (left(sim) < last) digs.push(last - left(sim));
      last = left(sim);
    });
    const together = digs.filter(n => n >= 2 * miner.work).length;
    assert.isAtLeast(together / digs.length, 0.9, `dug ${digs.slice(0, 20).join(" ")}`);
    const posts = objects(sim).filter(o => o.type === "container" && rangeTo(o, MINERAL) === 1);
    assert.isAtLeast(posts.length, 2, "the second miner drops its ore on the ground");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("RCL7: upgrading could use the energy, so one miner is enough", () => {
    const sim = world(bot.file, 7, { bank: 100000 });
    let most = 0;
    runFor(sim, 1200, () => (most = Math.max(most, op(sim, "mineMineral")?.target ?? 0)));
    assert.equal(most, 1);
  });

  for (const { price, digs } of [
    { price: 3, digs: true },
    { price: 0.2, digs: false }
  ]) {
    it(`ore at ${price} credits with energy at 2 and no bid standing: ${
      digs ? "dug at full speed" : "left alone"
    }`, () => {
      const sim = world(bot.file, 7);
      const { exts, size, spawns } = GROWN[7];
      sim.setHistory("energy", Array(14).fill(2));
      sim.setHistory(ORE, Array(14).fill(price));
      runFor(sim, 1500);
      const crew = crewOf(sim, "mineMineral");
      if (digs) {
        const { dist, crew: haulerCrew } = op(sim, "haulMineral").inputs;
        assert.deepEqual(
          shape(crew[0]),
          mineralCrew(spawns * 300 + exts * size, dist, haulerCrew.walk, price / 2, left(sim))!.miner
        );
      } else assert.lengthOf(crew, 0, "digging costs more than the ore is worth");
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }

  it("RCL7 with a small bank: mining goes on while the bank is low", () => {
    const sim = world(bot.file, 7, { bank: 4000 });
    runFor(sim, 1500);
    const from = left(sim);
    runFor(sim, 2500);
    assert.isAtLeast((from - left(sim)) / 2500, 4, "the mineral stood idle");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a deposit is dug to the last unit with 25,000 already in store, and then nobody is replaced", () => {
    const sim = world(bot.file, 8, { amount: 3000, stock: 25000 });
    runFor(sim, 4500);
    assert.equal(left(sim), 0, "stranded, so it never grows back");
    const carried = crewOf(sim, "haulMineral").reduce((sum, c) => sum + (c.store[ORE] || 0), 0);
    assert.isAtLeast(stored(sim) + carried, 27990, "ore was lost on the way");
    assert.equal(crewOf(sim, "mineMineral").length, 0, "the miner was never let go");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a deposit once started is emptied, also past the stock cap: the ore is used while the next one grows", () => {
    const sim = world(bot.file, 8, { amount: 6000, stock: 50000 });
    runFor(sim, 3500);
    assert.equal(left(sim), 0, "left part-dug, so the next one does not start to grow");
    assert.isAbove(find(sim, "mineral")!.nextRegenerationTime, sim.gameTime);
    assert.isAbove(stored(sim), 55000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("nobody is hired for an empty mineral, nor to start a full one past the stock cap", () => {
    for (const setup of [{ amount: 0 }, { stock: 50000 }]) {
      const sim = world(bot.file, 8, setup);
      let hired = 0;
      runFor(sim, 600, () => (hired += crewOf(sim, "mineMineral").length));
      assert.equal(hired, 0, JSON.stringify(setup));
    }
  });
});
