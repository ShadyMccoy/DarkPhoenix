/* eslint-disable @typescript-eslint/no-explicit-any */
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, runFor } from "../sim/opsWorld";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const LABS = [
  [1, 0],
  [2, 0],
  [1, 2]
];
/** What others bid and ask, as in the books of 29 December. */
const BIDS: Record<string, number> = { H: 375, K: 80, U: 60, L: 16, Z: 2 };
const ASKS: Record<string, number> = { H: 490, K: 90, U: 70, L: 490, Z: 5 };
const ENERGY_BID = 100;

function world(botFile: string, credits: number, bids = BIDS): any {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 50000 },
    { type: "terminal", ...at(2, 2), energy: 0, store: {} },
    ...LABS.map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(40, { energy: 50, level: 6 })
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
  objects(sim).filter(o => o.type === "creep" && o.body.some((p: any) => p.boost === "GH")).length;

/** Sellers bring 300 units every 50 ticks to each of our bids that beats the others. */
function sellers(sim: any) {
  const got: Record<string, number> = {};
  return {
    got,
    look: (tick: number): void => {
      if (tick % 50) return;
      for (const o of mine(sim)) {
        if (o.price / 1000 <= BIDS[o.resourceType]) continue;
        got[o.resourceType] = (got[o.resourceType] || 0) + sim.sellInto(o._id, 300);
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
    assert.sameMembers(Object.keys(watch.got), Object.keys(BIDS));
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

  it("ingredients that cost more than GH saves are left alone", () => {
    const sim = world(bot.file, 12e6, { ...BIDS, H: 5000 });
    for (const o of Object.values(sim.marketOrders) as any[]) if (o.type === "sell" && o.resourceType === "H") o.price = 6e6;
    runFor(sim, 300);
    assert.equal(mine(sim).length, 0);
    assert.equal(sim.credits, 12e6);
  });
});
