/* eslint-disable @typescript-eslint/no-explicit-any */
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, runFor } from "../sim/opsWorld";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
/** Past this the room without minerals stalls on its own, which would flatter the other. */
const TICKS = 6000;
const LEDGER_WINDOW = 100;
const ORE = 35000;
const H_STOCK = 10000;
/** Credits. Energy at 2 makes half of each its worth in energy. */
const USUAL: Record<string, number> = { energy: 2, O: 3, H: 3, OH: 12 };
const BIDS: Record<string, number> = { O: 2.8, H: 2.4, OH: 13 };
const worth = (r: string): number => USUAL[r] / USUAL.energy;

const BANKS = [20000, 12000, 5000];
/** One start decides little: the same bot swings by a few percent from start to start. */
const STARTS = [0, 1, 2];

/** `start` shifts the energy in the bank and the spawn a little. The mineral's container stands already: building it is
 * paid once, and these claims are about what running the crew costs (owner 2026-12-30). */
function world(botFile: string, bank: number, minerals: boolean, start: number): any {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 - 15 * start },
    { type: "storage", x: 25, y: 23, energy: bank + 37 * start },
    { type: "terminal", ...at(2, 2), energy: 0, store: { H: H_STOCK } },
    { type: "lab", ...at(1, 0) },
    { type: "lab", ...at(2, 0) },
    { type: "lab", ...at(1, 2) },
    ...extensions(40, { energy: 50, level: 6 }),
    ...(minerals
      ? [
          { type: "mineral", x: 38, y: 33, mineralType: "O", mineralAmount: ORE },
          { type: "extractor", owned: true, x: 38, y: 33 },
          { type: "container", x: 37, y: 32 }
        ]
      : [])
  ]);
  for (const r of Object.keys(USUAL)) sim.setHistory(r, Array(14).fill(USUAL[r]));
  for (const r of Object.keys(BIDS)) {
    sim.addOrder({ type: "buy", resourceType: r, price: BIDS[r], amount: 50000, roomName: "W5N0" });
  }
  return sim;
}

function live(botFile: string, bank: number, minerals: boolean, start: number) {
  const sim = world(botFile, bank, minerals, start);
  const promised: Record<string, number> = {};
  const given: Record<string, number> = {};
  let shipped = 0;
  let desk = 0;
  runFor(sim, TICKS, tick => {
    const { energy } = find(sim, "terminal")!.store;
    if (energy < desk) shipped += desk - energy;
    desk = energy;
    if (tick % LEDGER_WINDOW !== LEDGER_WINDOW - 1) return;
    for (const v of sim.memoryData.opsVariance?.[ROOM] ?? []) {
      promised[v.kind] = (promised[v.kind] ?? 0) + v.planned;
      given[v.kind] = (given[v.kind] ?? 0) + v.actual;
    }
  });
  assert.equal(sim.errors.length, 0, sim.errors[0]);
  const { harvested, upgraded, built, spawnedByOp } = sim._ensureAudit(ROOM);
  const held = (r: string): number => objects(sim).reduce((sum, o) => sum + (o.store?.[r] || 0), 0);
  const piled = objects(sim).reduce((sum, o) => sum + (o.type === "energy" ? o.energy || 0 : 0), 0);
  /** Energy put to use or still there to be used, in a store or on the ground. */
  const kept = upgraded + built + held("energy") + piled;
  return {
    harvested,
    kept,
    crew: (spawnedByOp.mineral || 0) + (spawnedByOp.minHaul || 0) + (spawnedByOp.react || 0),
    shipped,
    credits: sim.credits,
    dug: minerals ? ORE - (find(sim, "mineral")?.mineralAmount ?? 0) : 0,
    oreLeft: held("O"),
    /** Ore left over counts for nothing: nobody has bought it. */
    value: kept + held("H") * worth("H") + held("OH") * worth("OH") + sim.credits / USUAL.energy,
    delivers: Object.keys(promised).map(kind => ({ kind, share: given[kind] / promised[kind] }))
  };
}

describe("gym 4: dig, react and sell in one room", function () {
  this.timeout(600000);
  const bot = opsBot("ops-chain");
  const lives = new Map<string, ReturnType<typeof live>>();
  const life = (bank: number, minerals: boolean, start = 0) => {
    const key = [bank, minerals, start].join();
    if (!lives.has(key)) lives.set(key, live(bot.file, bank, minerals, start));
    return lives.get(key)!;
  };

  for (const bank of BANKS) {
    it(`starting with ${bank} banked, a room with minerals ends worth more than its twin without`, () => {
      const plain = life(bank, false);
      const rich = life(bank, true);
      if (process.env.SHOW) console.log(bank, plain, rich);
      assert.equal(plain.credits, 0, "the twin sold its stock, so the two are not alike");
      assert.isAbove(rich.credits, 0);
      assert.isAbove(rich.value, plain.value);

      assert.isAtLeast(rich.harvested, 0.99 * plain.harvested);

      for (const kind of ["mineMineral", "haulMineral", "react", "sell"]) {
        const { share } = rich.delivers.find(d => d.kind === kind)!;
        assert.closeTo(share, 1, 0.15, `${kind} delivered ${share} of its promise`);
      }
    });
  }

  /** 2% (owner 2026-12-30): the crew digs at full speed, so it is 2.6 times what it was under the 1% limit. */
  it("over all banks and starts, minerals cost the room no more energy than their crew and shipping, within 2%", () => {
    let [kept, due] = [0, 0];
    for (const bank of BANKS) {
      for (const start of STARTS) {
        const [plain, rich] = [life(bank, false, start), life(bank, true, start)];
        kept += rich.kept;
        due += plain.kept - rich.crew - rich.shipped;
      }
    }
    assert.isAtLeast(kept / due, 0.98, `kept ${kept} of ${due}`);
  });
});
