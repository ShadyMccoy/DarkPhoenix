/* eslint-disable @typescript-eslint/no-explicit-any */
import { BORDERED_TERRAIN, extensions, find, findAll, objects, opsBot, plan, runFor } from "../sim/opsWorld";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
/** Energy costs 2 credits, so half of these is what each is worth in energy. */
const PRICES: Record<string, number> = { energy: 2, O: 3, H: 3, X: 3, Z: 3, K: 3, U: 3, L: 3 };
const LABS = [
  [1, 0],
  [2, 0],
  [1, 2],
  [0, 0],
  [0, 1],
  [0, 2]
];

interface Setup {
  labs?: number;
  level?: number;
  goods?: Record<string, number>;
  prices?: Record<string, number>;
}

function world(botFile: string, { labs = 3, level = 6, goods = { O: 20000, H: 20000 }, prices = {} }: Setup): any {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    { type: "terminal", ...at(2, 2), energy: 0, store: goods },
    ...LABS.slice(0, labs).map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(40, { energy: 50, level })
  ]);
  setPrices(sim, { ...PRICES, ...prices });
  return sim;
}

function setPrices(sim: any, prices: Record<string, number>): void {
  for (const r of Object.keys(prices)) {
    sim.setHistory(r, Array(14).fill(prices[r]));
    for (const day of sim.marketHistory[r]) day.volume = 500000;
  }
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";
const tenders = (sim: any) => objects(sim).filter(o => o.type === "creep" && jobOf(sim, o.name).startsWith("react:"));
const inLabs = (sim: any, r: string): number => findAll(sim, "lab").reduce((sum, l) => sum + (l.store[r] || 0), 0);
/** Everything the room holds of `r`, wherever it is. */
const total = (sim: any, r: string): number => objects(sim).reduce((sum, o) => sum + (o.store?.[r] || 0), 0);

/** Keeps the lab from boosting, so that what was made is still there to count. */
const noBoosting = (sim: any): void => {
  for (const c of objects(sim)) {
    if (!sim.memoryData.creeps?.[c.name]?.job?.startsWith("upgrade:")) continue;
    for (const p of c.body) if (p.type === "work") p.boost = "GH";
  }
};

/** Share of lab time spent reacting, from the first reaction on. */
function labWatch(sim: any) {
  let cooling = 0;
  let ticks = 0;
  return {
    look: (): void => {
      const labs = findAll(sim, "lab");
      const now = labs.filter(l => l.cooldownTime >= sim.gameTime).length;
      if (now === 0 && ticks === 0) return;
      cooling += now;
      ticks += labs.length;
    },
    busy: () => cooling / ticks,
    ticks: () => ticks
  };
}

/** Jobs hired, with the tick each began and ended in the spawn. */
function spawnWatch(sim: any) {
  const hires: { job: string; from: number; to: number }[] = [];
  let last: string | undefined;
  return {
    hires,
    look: (tick: number): void => {
      const name = find(sim, "spawn")!.spawning?.name;
      if (name && name !== last) hires.push({ job: jobOf(sim, name), from: tick, to: tick });
      if (name) hires[hires.length - 1].to = tick;
      last = name;
    }
  };
}

describe("gym 2: labs in a working room", function () {
  this.timeout(120000);
  const bot = opsBot("ops-react");

  for (const [labs, level] of [
    [3, 6],
    [6, 7]
  ]) {
    it(`${labs} labs make what is worth more than its ingredients, are never idle, and keep the plan's promise`, () => {
      const sim = world(bot.file, { labs, level, prices: { OH: 12 } });
      const watch = labWatch(sim);
      runFor(sim, 3000, watch.look);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      assert.isAbove(watch.busy(), 0.95);
      assert.isAbove(watch.ticks(), 2000 * labs, "started late");
      const row = sim.memoryData.opsVariance[ROOM].find((v: any) => v.kind === "react");
      assert.closeTo(row.ratio, 1, 0.05);
      const made = total(sim, "OH");
      assert.closeTo(20000 - total(sim, "O"), made, 100);
    });
  }

  it("a compound worth less than its ingredients is not made, and nobody is hired for it", () => {
    const sim = world(bot.file, { prices: { OH: 3 } });
    const watch = spawnWatch(sim);
    runFor(sim, 1500, watch.look);
    assert.equal(total(sim, "OH"), 0);
    assert.isFalse(watch.hires.some(h => h.job.startsWith("react:")));
    assert.isAbove(watch.hires.length, 5);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("when the price falls the labs stop, are emptied, and the tender is let go", () => {
    const sim = world(bot.file, { prices: { OH: 12 } });
    runFor(sim, 1200);
    assert.isAbove(total(sim, "OH"), 100);
    setPrices(sim, { OH: 3 });
    runFor(sim, 100);
    const made = total(sim, "OH");
    runFor(sim, 300);
    assert.equal(total(sim, "OH"), made, "kept reacting at a loss");
    for (const r of ["O", "H", "OH"]) assert.equal(inLabs(sim, r), 0, `${r} left in the labs`);
    assert.equal(find(sim, "terminal")!.store.OH, made);
    assert.equal(tenders(sim).length, 0);
    assert.isFalse(plan(sim, ROOM).ops.some((o: any) => o.kind === "react"));
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a whole chain from raw minerals ends in the compound that is worth something", () => {
    const n = 200;
    const goods = { X: n, Z: n, K: n, U: n, L: n, O: n, H: 2 * n };
    const sim = world(bot.file, { labs: 6, level: 7, goods, prices: { XGH2O: 200 } });
    const watch = labWatch(sim);
    runFor(sim, 3500, () => {
      noBoosting(sim);
      watch.look();
    });
    if (process.env.SHOW) console.log(find(sim, "terminal")!.store, total(sim, "XGH2O"), watch.busy());
    assert.isAtLeast(total(sim, "XGH2O"), 0.95 * n);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a boost without a market is made for our own upgraders, until they have enough", () => {
    const n = 4000;
    const sim = world(bot.file, { goods: { Z: n, K: n, U: n, L: n, H: n } });
    const made: number[] = [];
    let most = 0;
    runFor(sim, 4500, tick => {
      noBoosting(sim);
      if (tick % 100 !== 0) return;
      made.push(total(sim, "GH"));
      const ops = plan(sim, ROOM).ops.filter((o: any) => o.kind === "upgrade");
      const control = ops.reduce((n: number, o: any) => n + o.score.gives[0].rate, 0);
      most = Math.max(most, 2 * C.LAB_BOOST_MINERAL * control);
    });
    if (process.env.SHOW) console.log(made.join(" "), most);
    assert.isAbove(made[made.length - 1], 300, "hardly any GH was made");
    assert.equal(made[made.length - 1], made[made.length - 5], "never stopped");
    assert.isBelow(made[made.length - 1], n / 2, "went on until the minerals ran out");
    assert.isAtMost(made[made.length - 1], 1.2 * most, "more than the upgraders want");
    assert.isFalse(
      plan(sim, ROOM).ops.some((o: any) => o.kind === "react" && o.inputs?.goal),
      "kept a reaction goal"
    );
    for (const r of ["Z", "K", "U", "L", "H", "ZK", "UL", "G", "GH"]) {
      assert.equal(inLabs(sim, r), 0, `${r} left in the labs`);
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a tender wanted just before a miner is due waits until the miner is replaced", () => {
    const run = (switchAt: number | null, price: number) => {
      const sim = world(bot.file, { labs: 6, level: 7, prices: { OH: 0 } });
      const watch = spawnWatch(sim);
      runFor(sim, 2200, tick => {
        if (switchAt !== null && tick === switchAt) setPrices(sim, { OH: price });
        watch.look(tick);
      });
      return watch.hires;
    };
    const base = run(null, 0);
    const nextMiner = base.find(h => h.from >= 1000 && h.job.startsWith("mine:"));
    assert.exists(nextMiner, "no miner replacement in baseline run");
    const switchAt = nextMiner!.from - 30;
    const plain = base.filter(h => h.from > switchAt);
    const reacting = run(switchAt, 12).filter(h => h.from > switchAt);
    const others = (hires: typeof plain): string[] =>
      hires.filter(h => !h.job.startsWith("react:")).map(h => `${h.from} ${h.job}`);
    if (process.env.SHOW) console.log({ switchAt, plain, reacting });
    const dueHire = plain.find(h => h.job.startsWith("mine:"));
    const metHire = reacting.find(h => h.job.startsWith("mine:"));
    assert.exists(dueHire, "no miner was due, so nothing was tested");
    assert.exists(metHire, "the miner was never replaced when reacting");
    const [due, met] = [dueHire!.from, metHire!.from];
    assert.isBelow(due, switchAt + 2 * 25 + 54, "no miner was due, so nothing was tested");
    assert.equal(met, due, "the tender delayed the miner");
    assert.equal(others(reacting)[0], others(plain)[0]);
    assert.isTrue(reacting.some(h => h.job.startsWith("react:")));
  });

  it("the spawn queue never waits for a tender, and the room works as well as without labs", () => {
    const [plain, reacting] = [0, 12].map(price => {
      const sim = world(bot.file, { labs: 6, level: 7, prices: { OH: price } });
      const watch = spawnWatch(sim);
      runFor(sim, 5000, watch.look);
      const { harvested, upgraded, built, spawnedByOp } = sim._ensureAudit(ROOM);
      return { hires: watch.hires, harvested, used: upgraded + built, tenders: spawnedByOp.react || 0 };
    });
    const { hires } = reacting;
    const waited = hires.filter(
      (h, i) => i > 0 && hires[i - 1].job.startsWith("react:") && h.from - hires[i - 1].to <= 2
    );
    if (process.env.SHOW) {
      for (const r of [plain, reacting]) console.log(r.harvested, r.used, r.tenders, r.hires.length);
      console.log(hires.map(h => `${h.from}-${h.to} ${h.job.split(":")[0]}`).join(" "));
    }
    assert.isAtLeast(hires.filter(h => h.job.startsWith("react:")).length, 3);
    assert.deepEqual(waited, [], "somebody was waiting for the spawn");
    assert.isAtLeast(reacting.harvested, 0.98 * plain.harvested);
    assert.isAtLeast(reacting.used, 0.98 * plain.used - reacting.tenders, "lost more than the tenders cost");
  });
});
