/* eslint-disable @typescript-eslint/no-explicit-any */
import { BORDERED_TERRAIN, extensions, find, findAll, objects, opsBot, plan, runFor } from "../sim/opsWorld";
import { labTenderBody } from "../../src/sizing";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const PRICES: Record<string, number> = { energy: 2, O: 3, H: 3, X: 3, Z: 3, K: 3, U: 3, L: 3 };
/** 10-lab cluster matching computeLabSite layout, relative to terminal at [0, 0]. */
const LABS_10: [number, number][] = [
  [-2, 1],
  [-1, 2],
  [-2, 0],
  [0, 1],
  [0, 2],
  [-3, 1],
  [-3, 2],
  [-3, 3],
  [-2, 3],
  [-1, 3]
];

interface Setup {
  goods?: Record<string, number>;
  prices?: Record<string, number>;
}

function world(botFile: string, { goods = { O: 20000, H: 20000 }, prices = {} }: Setup): any {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 35 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    { type: "terminal", ...at(0, 0), energy: 0, store: goods },
    ...LABS_10.map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(60, { energy: 200, level: 8 })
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
const total = (sim: any, r: string): number => objects(sim).reduce((sum, o) => sum + (o.store?.[r] || 0), 0);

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

function spawnWatch(sim: any) {
  const hires: { job: string; from: number; to: number; planned: string[] }[] = [];
  let last: string | undefined;
  return {
    hires,
    look: (tick: number): void => {
      const name = find(sim, "spawn")!.spawning?.name;
      if (name && name !== last) {
        const planned = (plan(sim, ROOM)?.ops ?? []).map((o: any) => o.id);
        hires.push({ job: jobOf(sim, name), from: tick, to: tick, planned });
      }
      if (name) hires[hires.length - 1].to = tick;
      last = name;
    }
  };
}

describe("gym 2: 10 labs (RCL8) in a working room", function () {
  this.timeout(240000);
  const bot = opsBot("ops-react-10");

  it("sizes the 10-lab tender within RCL8 budget and 50-part limit", () => {
    const body = labTenderBody(12300, 10)!;
    assert.isNotNull(body);
    assert.equal(body.work, 0);
    assert.equal(body.carry, 20);
    assert.equal(body.move, 10);
    assert.isAtMost(body.carry + body.move, 50);
  });

  it("10 labs make what is worth more than its ingredients, are never idle, and keep the plan's promise", () => {
    const sim = world(bot.file, { prices: { OH: 12 } });
    const watch = labWatch(sim);
    runFor(sim, 3000, watch.look);
    if (process.env.SHOW) {
      const row = sim.memoryData.opsVariance[ROOM]?.find((v: any) => v.kind === "react");
      console.log("10-lab OH:", {
        busy: watch.busy(),
        ticks: watch.ticks(),
        made: total(sim, "OH"),
        O: total(sim, "O"),
        row
      });
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(watch.busy(), 0.95);
    assert.isAbove(watch.ticks(), 2000 * 10, "started late");
    const row = sim.memoryData.opsVariance[ROOM].find((v: any) => v.kind === "react");
    assert.closeTo(row.ratio, 1, 0.05);
    const made = total(sim, "OH");
    assert.closeTo(20000 - total(sim, "O"), made, 100);
  });

  for (const extra of [0, 15, 25, 40]) {
    it(`an old tender whose relief is there ${extra} ticks sooner still loses no cargo`, () => {
      const sim = world(bot.file, { prices: { OH: 12 } });
      let old = "";
      let aged = false;
      let cargo = 0;
      let overlap = 0;
      runFor(sim, 2150, () => {
        const crew = tenders(sim).filter(c => sim.memoryData.creeps[c.name].arrived);
        old = old || crew[0]?.name || "";
        const c = crew.find(x => x.name === old);
        if (!c) return;
        if (crew.length > 1) overlap++;
        cargo = Object.keys(c.store).reduce((sum, r) => sum + c.store[r], 0);
        if (aged || c.ageTime - sim.gameTime > 20) return;
        if (crew.length === 1) c.ageTime++;
        else {
          c.ageTime = sim.gameTime + 17 + extra;
          aged = true;
        }
      });
      assert.isTrue(aged && !objects(sim).some(o => o.name === old), "the old tender never died");
      if (extra > 10) assert.isAbove(overlap, 5, "the two never met");
      assert.equal(cargo, 0, "cargo lost with the old tender");
      assert.equal(sim.errors.length, 0, sim.errors[0]);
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
    setPrices(sim, { OH: 4 });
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
    const sim = world(bot.file, { goods, prices: { XGH2O: 200 } });
    const watch = labWatch(sim);
    const boostedPartsByCreep = new Map<string, number>();
    runFor(sim, 3500, () => {
      watch.look();
      for (const o of objects(sim)) {
        if (o.type === "creep" && Array.isArray(o.body)) {
          const count = o.body.filter((p: any) => p.boost === "XGH2O").length;
          if (count > (boostedPartsByCreep.get(o.name) ?? 0)) boostedPartsByCreep.set(o.name, count);
        }
      }
    });
    let consumed = 0;
    for (const parts of boostedPartsByCreep.values()) consumed += parts * 30;
    const produced = total(sim, "XGH2O") + consumed;
    if (process.env.SHOW)
      console.log("10-lab XGH2O:", find(sim, "terminal")!.store, total(sim, "XGH2O"), { consumed, produced }, watch.busy());
    assert.isAtLeast(produced, 0.95 * n);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a tender wanted just before a miner is due waits until the miner is replaced", () => {
    const run = (switchAt: number | null, price: number) => {
      const sim = world(bot.file, { prices: { OH: 0 } });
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
    if (process.env.SHOW) console.log("10-lab miner:", { switchAt, plain, reacting });
    const dueHire = plain.find(h => h.job.startsWith("mine:"));
    const metHire = reacting.find(h => h.job.startsWith("mine:"));
    assert.exists(dueHire, "no miner was due, so nothing was tested");
    assert.exists(metHire, "the miner was never replaced when reacting");
    const [due, met] = [dueHire!.from, metHire!.from];
    assert.isBelow(due, switchAt + 2 * 25 + 90, "no miner was due, so nothing was tested");
    assert.equal(met, due, "the tender delayed the miner");
    assert.equal(others(reacting)[0], others(plain)[0]);
    assert.isTrue(reacting.some(h => h.job.startsWith("react:")));
  });

  it("the spawn queue never waits for a tender, and the room works as well as without labs", () => {
    const [plain, reacting] = [0, 12].map(price => {
      const sim = world(bot.file, { prices: { OH: price } });
      const watch = spawnWatch(sim);
      runFor(sim, 5000, watch.look);
      const { harvested, upgraded, built, spawnedByOp } = sim._ensureAudit(ROOM);
      return { hires: watch.hires, harvested, used: upgraded + built, tenders: spawnedByOp.react || 0 };
    });
    const { hires } = reacting;
    const waited = hires.filter(
      (h, i) =>
        i > 0 &&
        hires[i - 1].job.startsWith("react:") &&
        h.from - hires[i - 1].to <= 2 &&
        hires[i - 1].planned.includes(h.job)
    );
    if (process.env.SHOW) {
      for (const r of [plain, reacting]) console.log("10-lab queue:", r.harvested, r.used, r.tenders, r.hires.length);
      console.log(hires.map(h => `${h.from}-${h.to} ${h.job.split(":")[0]}`).join(" "));
    }
    assert.isAtLeast(hires.filter(h => h.job.startsWith("react:")).length, 3);
    assert.deepEqual(waited, [], "somebody was waiting for the spawn");
    assert.isAtLeast(reacting.harvested, 0.98 * plain.harvested);
    assert.isAtLeast(reacting.used, 0.98 * plain.used - reacting.tenders, "lost more than the tenders cost");
  });
});
