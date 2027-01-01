import { assert } from "chai";
import { effectiveWorth } from "../../src/ops/trade";
import { shipShare } from "../../src/ops/worth";

describe("effectiveWorth (net of shipping)", () => {
  it("values a mineral by the best standing bid net of shipping energy", () => {
    const market = {
      usual: (r: string) => (r === "energy" ? 100 : r === "K" ? 80 : null),
      bids: () => [
        { id: "far", price: 80, amount: 1000, range: 30 },
        { id: "near", price: 70, amount: 1000, range: 5 }
      ]
    };
    const expected = Math.max(0.8 - shipShare(30), 0.7 - shipShare(5));
    assert.closeTo(effectiveWorth("K", market), expected, 1e-6);
    assert.isBelow(effectiveWorth("K", market), 0.8);
  });

  it("returns 0 when every standing bid >= MIN_LOT loses energy after shipping", () => {
    const market = {
      usual: (r: string) => (r === "energy" ? 160 : r === "K" ? 80 : null),
      bids: () => [{ id: "far", price: 80, amount: 1000, range: 30 }]
    };
    assert.equal(effectiveWorth("K", market), 0);
  });

  it("ignores dust bids below MIN_LOT and falls back to usual * credit * (1 - MARKET_CUT)", () => {
    const market = {
      usual: (r: string) => (r === "energy" ? 100 : r === "O" ? 40 : null),
      bids: () => [{ id: "dust", price: 50, amount: 50, range: 0 }]
    };
    assert.closeTo(effectiveWorth("O", market), 0.4 * 0.95, 1e-6);
  });

  it("falls back to default worth when market or energy price is absent", () => {
    assert.equal(effectiveWorth("K", undefined), 1.5);
    assert.equal(
      effectiveWorth("X", { usual: () => null, bids: () => [] }),
      4
    );
  });
});
