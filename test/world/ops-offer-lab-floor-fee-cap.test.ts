/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, opsBot, runFor, towers } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const HOME = "W15N1";
const TERM_POS = { x: 34, y: 29 };
const LAB_OFFSETS_6: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2],
  [2, 2],
  [3, 0],
  [3, 2]
];

describe("gym: offer lab floor (5k) and 5% upfront fee tranche cap (OFFER-LAB-FLOOR-FEE-CAP)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-offer-lab-floor-fee-cap");

  it("active 6-lab room with X=15000 and credits=200k lists a fee-capped ORDER_SELL for X (<= 3649) instead of holding below 25k", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(HOME, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnO1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnO2", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERM_POS, store: { energy: 20000, X: 15000, GH2O: 5000 } },
      ...LAB_OFFSETS_6.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy), store: { energy: 2000 } })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);
    sim.user.money = 200_000 * 1000;
    sim.setHistory("energy", [148, 148, 148]);
    sim.setHistory("X", [898, 898, 898]);
    sim.addOrder({ type: "buy", resourceType: "X", price: 700, amount: 5000, roomName: "W25N1" });
    sim.addOrder({ type: "sell", resourceType: "X", price: 1096, amount: 50000, roomName: "W25N1" });

    let sellOrder: any = null;
    runFor(sim, 150, () => {
      if (!sellOrder) {
        sellOrder =
          Object.values(sim.marketOrders).find(
            (o: any) => o.user && o.type === "sell" && o.resourceType === "X" && o.roomName === HOME && o.remainingAmount > 0
          ) ?? null;
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isOk(sellOrder, "expected active 6-lab room to list ORDER_SELL for X when X=15000 (< 25000)");
    assert.isAtLeast(sellOrder.totalAmount, 100, `expected tranche >= MIN_LOT, got ${sellOrder.totalAmount}`);
    assert.isAtMost(
      sellOrder.totalAmount,
      3649,
      `expected tranche capped by 200k / (1096 * 0.05) = 3649, got ${sellOrder.totalAmount}`
    );
  });
});
