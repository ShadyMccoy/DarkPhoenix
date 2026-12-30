/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const REFILL = 300 + 40 * 50;
const ENERGY_PRICE = 2;
const USUAL = 6;

interface Setup {
  desk?: { Z: number; energy: number };
  ore?: number;
  storedOre?: number;
  bank?: number;
}

function world(botFile: string, { desk = { Z: 0, energy: 0 }, ore = 0, storedOre = 0, bank = 20000 }: Setup) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const { energy, Z } = desk;
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: bank, store: { Z: storedOre } },
    { type: "terminal", x: 30, y: 21, energy, store: { Z } },
    ...extensions(40, { energy: 50, level: 6 }),
    { type: "mineral", x: 34, y: 19, mineralType: "Z", mineralAmount: ore },
    { type: "extractor", owned: true, x: 34, y: 19 }
  ]);
  sim.setHistory("energy", Array(14).fill(ENERGY_PRICE));
  sim.setHistory("Z", Array(14).fill(USUAL));
  return sim;
}

const buy = (sim: any, price: number, roomName: string, amount = 50000): string =>
  sim.addOrder({ type: "buy", resourceType: "Z", price, amount, roomName });
const desk = (sim: any) => find(sim, "terminal")!.store;

/** Every load of shipping energy, and those that left the spawn, extensions and storage short of one full refill. */
function fuelWatch(sim: any) {
  const carried = new Map<string, number>();
  let lastSpent = sim._ensureAudit(ROOM).spawnedTotal;
  const seen = { loads: 0, robbed: [] as string[], look };
  function look(): void {
    const spentNow = sim._ensureAudit(ROOM).spawnedTotal;
    const spawned = spentNow - lastSpent;
    lastSpent = spentNow;
    const all = objects(sim);
    let inHand = 0;
    for (const c of all) {
      if (c.type !== "creep" || !sim.memoryData.creeps?.[c.name]?.job?.startsWith("fill:")) continue;
      const now = c.store.energy || 0;
      inHand += Math.max(0, now - (carried.get(c.name) ?? 0));
      carried.set(c.name, now);
    }
    for (const c of all) {
      if (c.type !== "creep" || !/^(haulMineral|minHaul):/.test(sim.memoryData.creeps?.[c.name]?.job ?? "")) continue;
      const now = c.store.energy || 0;
      const took = now - (carried.get(c.name) ?? 0);
      carried.set(c.name, now);
      if (took <= 0) continue;
      seen.loads++;
      const held = all
        .filter(o => ["storage", "spawn", "extension"].includes(o.type))
        .reduce((sum, o) => sum + (o.store.energy || 0), 0);
      if (held + spawned + inHand < REFILL)
        seen.robbed.push(`t${sim.gameTime}: took ${took}, left ${held} (+${spawned} spent, +${inHand} on its way in)`);
    }
  }
  return seen;
}

describe("gym 3: selling minerals", function () {
  this.timeout(120000);
  const bot = opsBot("ops-sell");

  it("serves the bid that is best after shipping, for exactly its price", () => {
    const sim = world(bot.file, { desk: { Z: 4000, energy: 5000 } });
    const far = buy(sim, 8, "W60N0");
    const near = buy(sim, 7.5, "W3N0");
    runFor(sim, 60);
    const sold = 4000 - desk(sim).Z;
    assert.isAbove(sold, 1000);
    assert.equal(sim.marketOrders[far].remainingAmount, 50000);
    assert.equal(sim.marketOrders[near].remainingAmount, 50000 - sold);
    assert.closeTo(sim.credits, sold * 7.5, 1e-6);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  for (const [name, offer] of [
    ["no orders", () => undefined],
    ["only a bid below what keeping is worth", (sim: any) => buy(sim, 3, "W3N0")],
    ["only a bid that shipping eats up", (sim: any) => buy(sim, 6.5, "W60N0")]
  ] as [string, (sim: any) => unknown][]) {
    it(`holds: ${name}`, () => {
      const sim = world(bot.file, { desk: { Z: 4000, energy: 5000 } });
      offer(sim);
      runFor(sim, 300);
      assert.equal(desk(sim).Z, 4000);
      assert.equal(desk(sim).energy, 5000);
      assert.equal(sim.credits, 0);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }

  it("holds with no price history at all", () => {
    const sim = world(bot.file, { desk: { Z: 4000, energy: 5000 } });
    sim.marketHistory = { all: [] };
    buy(sim, 100, "W3N0");
    runFor(sim, 100);
    assert.equal(desk(sim).Z, 4000);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("digs, ships and sells: worth more than it burnt, and shipping never touches the spawn's refill", () => {
    const sim = world(bot.file, { ore: 35000, storedOre: 1000 });
    buy(sim, 7.5, "W10N0");
    const watch = fuelWatch(sim);
    let shipped = 0;
    let last = 0;
    runFor(sim, 4000, () => {
      watch.look();
      const { energy } = desk(sim);
      if (energy < last) shipped += last - energy;
      last = energy;
    });
    const dug = 35000 - find(sim, "mineral")!.mineralAmount;
    const sold = sim.credits / 7.5;
    if (process.env.SHOW)
      console.log({ dug, sold, shipped, loads: watch.loads, desk: desk(sim), store: find(sim, "storage")!.store });
    assert.isAbove(watch.loads, 0, "no shipping energy was ever brought");
    assert.equal(find(sim, "storage")!.store.Z || 0, 0, "ore left behind in the storage");
    assert.isAtLeast(sold / (dug + 1000), 0.8, `sold ${sold} of ${dug} dug and 1000 stored`);
    assert.isAbove(sim.credits / ENERGY_PRICE, 3 * shipped);
    assert.deepEqual(watch.robbed, []);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("with an empty bank the spawn comes first: the room spawns as it would without a market", () => {
    const spawned = [true, false].map(trading => {
      const sim = world(bot.file, { desk: { Z: 4000, energy: 0 }, ore: 35000, bank: 0 });
      if (trading) buy(sim, 7.5, "W10N0");
      else sim.marketHistory = { all: [] };
      const watch = fuelWatch(sim);
      runFor(sim, 3000, watch.look);
      assert.deepEqual(watch.robbed, []);
      const { spawnedTotal, harvested } = sim._ensureAudit(ROOM);
      if (process.env.SHOW)
        console.log({ loads: watch.loads, trading, spawnedTotal, harvested, credits: sim.credits, desk: desk(sim) });
      return { spawnedTotal, harvested, credits: sim.credits };
    });
    assert.isAtLeast(spawned[0].spawnedTotal, 0.9 * spawned[1].spawnedTotal);
    assert.isAbove(spawned[0].credits, 0, "nothing sold, so nothing was compared");
    assert.isAtLeast(spawned[0].harvested, 0.95 * spawned[1].harvested);
  });

  it("the ledger's promise holds: credits earned are the credits planned", () => {
    const sim = world(bot.file, { desk: { Z: 4000, energy: 5000 } });
    buy(sim, 7.5, "W3N0");
    runFor(sim, 100);
    const row = sim.memoryData.opsVariance?.[ROOM]?.find((v: any) => v.kind === "sell");
    assert.isDefined(row, "no sale in the ledger");
    assert.closeTo(row.ratio, 1, 0.1);
    assert.isDefined(plan(sim, ROOM));
  });
});
