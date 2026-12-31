/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const REFILL = 300 + 40 * 50;
const BANK_RESERVE = 1000;
const LABS = [
  [1, 0],
  [2, 0],
  [1, 2]
];

interface Setup {
  storage: Record<string, number>;
  terminal?: Record<string, number>;
  labs?: number;
  prices?: Record<string, number>;
}

function world(botFile: string, { storage, terminal = {}, labs = 0, prices = {} }: Setup) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  const termPos = labs > 0 ? at(2, 2) : { x: 30, y: 21 };
  const { energy: bankEnergy = 0, ...bankGoods } = storage;
  const { energy: deskEnergy = 0, ...deskGoods } = terminal;
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: bankEnergy, store: bankGoods },
    { type: "terminal", ...termPos, energy: deskEnergy, store: deskGoods },
    ...LABS.slice(0, labs).map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(40, { energy: 50, level: 6 })
  ]);
  for (const [r, p] of Object.entries(prices)) sim.setHistory(r, Array(14).fill(p));
  return sim;
}

const total = (sim: any, r: string): number => objects(sim).reduce((sum, o) => sum + (o.store?.[r] || 0), 0);

function minHaulFuelWatch(sim: any) {
  const carried = new Map<string, number>();
  const seen = { loads: 0, robbed: [] as string[], look };
  function look(): void {
    const all = objects(sim);
    for (const c of all) {
      if (c.type !== "creep" || !sim.memoryData.creeps?.[c.name]?.job?.startsWith("minHaul:")) continue;
      const now = c.store.energy || 0;
      const took = now - (carried.get(c.name) ?? 0);
      carried.set(c.name, now);
      if (took <= 0) continue;
      seen.loads++;
      const held = all
        .filter(o => ["storage", "spawn", "extension"].includes(o.type))
        .reduce((sum, o) => sum + (o.store.energy || 0), 0);
      if (held < REFILL + BANK_RESERVE) seen.robbed.push(`t${sim.gameTime}: took ${took}, left ${held}`);
    }
  }
  return seen;
}

describe("gym: hauling stored minerals to terminal", function () {
  this.timeout(120000);
  const bot = opsBot("ops-min-haul");

  it("sells stored mineral with no extractor or mineral crew", () => {
    const sim = world(bot.file, {
      storage: { energy: 50000, O: 2000 },
      terminal: {},
      prices: { energy: 2, O: 3 }
    });
    sim.addOrder({ type: "buy", resourceType: "O", price: 4, amount: 50000, roomName: "W10N0" });
    runFor(sim, 1000);
    const sold = sim.credits / 4;
    if (process.env.SHOW) {
      console.log({
        sold,
        credits: sim.credits,
        storage: find(sim, "storage")!.store,
        terminal: find(sim, "terminal")!.store
      });
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(find(sim, "storage")!.store.O || 0, 0);
    assert.isAtLeast(sold, 1600);
    assert.isAbove(sim.credits, 0);
  });

  it("reacts stored minerals with no extractor, mineral crew, or buy orders and primes terminal shipping buffer", () => {
    const sim = world(bot.file, {
      labs: 3,
      storage: { energy: 50000, O: 2000, H: 2000 },
      terminal: {},
      prices: { energy: 2, O: 3, H: 3, OH: 12 }
    });
    runFor(sim, 1500);
    const bank = find(sim, "storage")!.store;
    const desk = find(sim, "terminal")!.store;
    const oh = total(sim, "OH");
    if (process.env.SHOW) {
      console.log({ oh, bank: { O: bank.O, H: bank.H }, desk });
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isBelow(bank.O || 0, 2000);
    assert.isBelow(bank.H || 0, 2000);
    assert.isAtLeast(oh, 500);
    assert.isAtLeast(desk.energy || 0, 2000);
    assert.isAtMost(desk.energy || 0, 3000);
  });

  it("respects bank reserve and never stalls the spawn when storage energy is low", () => {
    const sim = world(bot.file, {
      storage: { energy: 2500, O: 2000 },
      terminal: {},
      prices: { energy: 2, O: 3 }
    });
    sim.addOrder({ type: "buy", resourceType: "O", price: 4, amount: 50000, roomName: "W10N0" });
    const watch = minHaulFuelWatch(sim);
    runFor(sim, 600, watch.look);
    if (process.env.SHOW) {
      console.log({
        loads: watch.loads,
        robbed: watch.robbed,
        credits: sim.credits,
        storage: find(sim, "storage")!.store,
        terminal: find(sim, "terminal")!.store
      });
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual(watch.robbed, []);
  });
});
