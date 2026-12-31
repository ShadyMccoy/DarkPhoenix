/* eslint-disable @typescript-eslint/no-explicit-any */
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
interface Stamp {
  level: number;
  labs: number[][];
  terminal: number[];
}
const SIX = [
  [1, 0],
  [2, 0],
  [1, 2],
  [0, 0],
  [0, 1],
  [0, 2]
];
const STAMPS: Record<number, Stamp> = {
  3: { level: 6, labs: SIX.slice(0, 3), terminal: [2, 2] },
  6: { level: 7, labs: SIX, terminal: [2, 2] },
  10: {
    level: 8,
    terminal: [2, 1],
    labs: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [0, 2],
      [1, 2],
      [1, 3],
      [2, 3],
      [3, 3],
      [3, 2]
    ]
  }
};
/** What others bid and ask, as in the books of 29 December. */
const BIDS: Record<string, number> = { H: 375, K: 80, U: 60, L: 16, Z: 2, O: 250, X: 600 };
/** GH takes no more than these. */
const GH_RAWS = ["H", "K", "U", "L", "Z"];
const ASKS: Record<string, number> = { H: 490, K: 90, U: 70, L: 490, Z: 5, O: 300, X: 700 };
const ENERGY_BID = 100;

function world(botFile: string, credits: number, bids = BIDS, count = 3, bank = 50000, store = {}): any {
  const { level, labs, terminal } = STAMPS[count];
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: bank },
    { type: "terminal", ...at(terminal[0], terminal[1]), energy: 0, store },
    ...labs.map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(level === 8 ? 60 : 40, { energy: level === 8 ? 200 : level === 7 ? 100 : 50, level })
  ]);
  sim.user.money = credits * 1000;
  sim.setHistory("energy", Array(14).fill(150));
  for (const r of Object.keys(BIDS)) sim.setHistory(r, Array(14).fill((BIDS[r] + ASKS[r]) / 2));
  sim.addOrder({ type: "buy", resourceType: "energy", price: ENERGY_BID, amount: 1e6, roomName: "W10N0" });
  for (const r of Object.keys(bids)) {
    sim.addOrder({ type: "buy", resourceType: r, price: bids[r], amount: 50000, roomName: "W5N5" });
    sim.addOrder({ type: "sell", resourceType: r, price: ASKS[r], amount: 50000, roomName: "W5N5" });
  }
  return sim;
}

const mine = (sim: any): any[] => Object.values(sim.marketOrders).filter((o: any) => o.user);
const boosted = (sim: any) =>
  objects(sim).filter(o => o.type === "creep" && o.body.some((p: any) => p.boost)).length;

/** Sellers bring 300 units every 50 ticks to each of our bids that beats the others. */
function sellers(sim: any, lot = 300) {
  const got: Record<string, number> = {};
  return {
    got,
    look: (tick: number): void => {
      if (tick % 50) return;
      for (const o of mine(sim)) {
        if (o.price / 1000 <= BIDS[o.resourceType]) continue;
        got[o.resourceType] = (got[o.resourceType] || 0) + sim.sellInto(o._id, lot);
      }
    }
  };
}

describe("gym 4: buying what our own boosts are made of", function () {
  this.timeout(120000);
  const bot = opsBot("ops-buy");

  it("bids for all five, pays less than the offers ask, and never orders twice", () => {
    const sim = world(bot.file, 12e6);
    const watch = sellers(sim);
    let most = 0;
    let booked = false;
    runFor(sim, 1500, tick => {
      booked = booked || Boolean(sim.memoryData.opsVariance?.[ROOM]?.some((v: any) => v.kind === "bid" && v.actual > 0));
      watch.look(tick);
      most = Math.max(most, mine(sim).length);
    });
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(most, 5);
    const spent = 12e6 - sim.credits;
    const byOffer = Object.keys(watch.got).reduce((n, r) => n + watch.got[r] * ASKS[r], 0);
    if (process.env.SHOW) console.log(watch.got, spent, byOffer);
    assert.sameMembers(Object.keys(watch.got), GH_RAWS);
    assert.isBelow(spent, 0.6 * byOffer);
    for (const r of Object.keys(watch.got)) assert.isBelow(watch.got[r], 3000, `far too much ${r}`);
    assert.isTrue(booked, "the ledger never saw a delivery");
  });

  it("starting with credits and an empty terminal, it ends with boosted upgraders", () => {
    const sim = world(bot.file, 12e6);
    const watch = sellers(sim);
    let first = 0;
    runFor(sim, 6000, tick => {
      watch.look(tick);
      if (!first && boosted(sim) > 0) first = tick;
      return first > 0;
    });
    if (process.env.SHOW) console.log(first, watch.got, find(sim, "terminal")!.store);
    assert.isAbove(first, 0, "nobody was boosted");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  /** Runs until an upgrader wears `boost`, with the bank kept steady. Returns the tick, and what was bought. */
  function untilBoosted(sim: any, boost: string, ticks: number) {
    const watch = sellers(sim, 1000);
    let first = 0;
    const worn = new Set<string>();
    let tick = 0;
    runUntil(sim, ticks, () => {
      tick++;
      find(sim, "storage")!.store.energy = 6000;
      watch.look(tick);
      for (const o of objects(sim)) for (const p of (o.body ?? []) as any[]) if (p.boost) worn.add(p.boost);
      if (worn.has(boost)) first = tick;
      return worn.has(boost);
    });
    if (process.env.SHOW) console.log(boost, first, [...worn], watch.got, find(sim, "terminal")!.store);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    return { first, got: watch.got };
  }

  for (const [labs, boost, extra] of [
    [6, "GH2O", ["O"]],
    [10, "XGH2O", ["O", "X"]]
  ] as [number, string, string[]][]) {
    it(`${labs} labs, credits and an empty terminal: upgraders end up with ${boost}`, () => {
      const { first, got } = untilBoosted(world(bot.file, 60e6, BIDS, labs, 6000), boost, 9000);
      assert.isAbove(first, 0, `nobody got ${boost}`);
      for (const r of extra) assert.isAbove(got[r] || 0, 0, `no ${r} bought`);
    });
  }

  it("3 labs in a level 6 room, given GH2O, buy only X and end up with XGH2O", () => {
    const { first, got } = untilBoosted(world(bot.file, 12e6, BIDS, 3, 6000, { GH2O: 3000 }), "XGH2O", 4000);
    assert.isAbove(first, 0, "nobody got XGH2O");
    assert.sameMembers(Object.keys(got), ["X"]);
  });

  it("energy in the other labs does not pay for a boost: the lab that boosts still gets its own", () => {
    const sim = world(bot.file, 0, {}, 3, 50000, { GH2O: 3000 });
    const labs = objects(sim).filter(o => o.type === "lab");
    for (const lab of labs.slice(1)) lab.store.energy = 1000;
    assert.isTrue(runUntil(sim, 1500, () => boosted(sim) > 0), "nobody was boosted");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("without credits it sells energy first, then buys", () => {
    const sim = world(bot.file, 0);
    const watch = sellers(sim);
    let sold = 0;
    runFor(sim, 2500, tick => {
      watch.look(tick);
      const bid = Object.values(sim.marketOrders).find((o: any) => o.resourceType === "energy") as any;
      sold = 1e6 - bid.remainingAmount;
    });
    if (process.env.SHOW) console.log(sold, sim.credits, watch.got, find(sim, "storage")!.store);
    assert.isAbove(sold, 1000);
    assert.isAbove(watch.got.H || 0, 0, "the credits bought nothing");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("ingredients that cost more than boosts save are left alone", () => {
    const sim = world(bot.file, 12e6, { ...BIDS, H: 5000, O: 5000 });
    for (const o of Object.values(sim.marketOrders) as any[]) {
      if (o.type === "sell" && (o.resourceType === "H" || o.resourceType === "O")) o.price = 6e6;
    }
    runFor(sim, 300);
    assert.equal(mine(sim).length, 0);
    assert.equal(sim.credits, 12e6);
  });
});
