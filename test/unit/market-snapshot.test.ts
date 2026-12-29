import { assert } from "chai";
const { fills, totals } = require("../../scripts/market-snapshot.js");

const order = (id: string, type: string, price: number, remainingAmount: number) => ({ id, _id: id, type, price, remainingAmount });

describe("market snapshot fills", () => {
  it("counts what left each side, at the order's price, and keeps vanished orders apart", () => {
    const before = [order("a", "buy", 10, 500), order("b", "sell", 20, 300), order("c", "sell", 30, 100), order("d", "sell", 25, 50)];
    const after = [order("a", "buy", 10, 200), order("b", "sell", 20, 100), order("c", "sell", 30, 900), order("e", "buy", 9, 70)];
    assert.deepEqual(fills(before, after), {
      buy: { units: 300, credits: 3000, gone: 0 },
      sell: { units: 200, credits: 4000, gone: 50 }
    });
  });

  it("does not read a snapshot that never asked about a good as an emptied book", () => {
    const shots = [
      { orders: { H: [order("a", "buy", 10, 500)] } },
      { orders: {} },
      { orders: { H: [order("a", "buy", 10, 400)] } }
    ];
    assert.deepEqual(totals(shots, "H").buy, { units: 100, credits: 1000, gone: 0 });
  });
});
