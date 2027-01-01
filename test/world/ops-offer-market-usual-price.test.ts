/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, opsBot, runFor, towers } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const HOME = "W16N1";
const TERM_POS = { x: 34, y: 29 };
const LAB_OFFSETS_6: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2],
  [2, 2],
  [3, 0],
  [3, 2]
];

describe("gym: offer keepFloor uses marketUsual instead of inflated lab inUse (OFFER-MARKET-USUAL-PRICE)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-offer-market-usual-price");

  it("active 6-lab room with U=15000 and high lab demand never lists ORDER_SELL above 2x market usual", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(HOME, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnU1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnU2", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      {
        type: "terminal",
        ...TERM_POS,
        store: { energy: 20000, U: 15000, O: 15000, H: 15000, L: 15000, Z: 15000, K: 15000 }
      },
      ...LAB_OFFSETS_6.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy), store: { energy: 2000 } })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);
    sim.user.money = 1_000_000 * 1000;
    const usuals: Record<string, number> = { energy: 148, H: 417.5, K: 73, U: 59, L: 242, Z: 2.45, O: 263 };
    for (const [res, p] of Object.entries(usuals)) sim.setHistory(res, [p, p, p]);
    sim.addOrder({ type: "buy", resourceType: "U", price: 60, amount: 5000, roomName: "W26N1" });
    sim.addOrder({ type: "sell", resourceType: "U", price: 58, amount: 50000, roomName: "W26N1" });
    sim.addOrder({ type: "sell", resourceType: "O", price: 305, amount: 50000, roomName: "W26N1" });
    sim.addOrder({ type: "sell", resourceType: "H", price: 481, amount: 50000, roomName: "W26N1" });
    sim.addOrder({ type: "sell", resourceType: "L", price: 466, amount: 50000, roomName: "W26N1" });
    sim.addOrder({ type: "sell", resourceType: "K", price: 66, amount: 50000, roomName: "W26N1" });
    sim.addOrder({ type: "sell", resourceType: "Z", price: 1.4, amount: 50000, roomName: "W26N1" });

    let maxUPrice = 0;
    let sellOrdersSeen = 0;
    runFor(sim, 150, () => {
      for (const o of Object.values(sim.marketOrders) as any[]) {
        if (!o || !o.user || o.type !== "sell" || o.roomName !== HOME) continue;
        sellOrdersSeen++;
        const u = usuals[o.resourceType];
        if (u) {
          assert.isAtMost(
            o.price / 1000,
            u * 2.5,
            `ORDER_SELL ${o.resourceType} price ${o.price / 1000} exceeded 2.5x usual (${u})`
          );
        }
        if (o.resourceType === "U" && o.price / 1000 > maxUPrice) maxUPrice = o.price / 1000;
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(sellOrdersSeen, 0, "expected active 6-lab room to post at least one ORDER_SELL");
    assert.isAtMost(maxUPrice, 59 * 2, `expected U offer price <= 2x usual (118), got ${maxUPrice}`);
  });
});
