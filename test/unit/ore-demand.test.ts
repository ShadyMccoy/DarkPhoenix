/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { chooseGoal } from "../../src/ops/chemistry";
import { OreLabState, oreDemandRate } from "../../src/ops/planner";
import { Bid, Market } from "../../src/ops/worth";
const C = require("@screeps/common/lib/constants");

const makeMarket = (usual: Record<string, number>, bids: Record<string, Bid[]> = {}): Market => ({
  usual: r => usual[r] ?? null,
  bids: r => bids[r] ?? []
});

describe("ore demand rate", () => {
  const scope = global as any;
  const saved = { REACTIONS: scope.REACTIONS, REACTION_TIME: scope.REACTION_TIME };
  before(() => Object.assign(scope, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME }));
  after(() => Object.assign(scope, saved));

  const chainUsual = { energy: 2, O: 3, H: 3, OH: 12 };
  const lowBid: Bid[] = [{ id: "o", price: 2.8, amount: 50000, range: 5 }];
  const highBid: Bid[] = [{ id: "z", price: 7.5, amount: 50000, range: 10 }];

  const labState = (held: Record<string, number>, market: Market): OreLabState => ({
    labCount: 3,
    held,
    owned: { ...held },
    energyEt: 0.2,
    hire: 300,
    choice: chooseGoal(3, held, held, 0.2, 300, market)
  });

  it("returns undefined without market or energy price history", () => {
    assert.isUndefined(oreDemandRate("O", 35000, 0, 13));
    assert.isUndefined(oreDemandRate("O", 35000, 0, 13, makeMarket({ O: 3 })));
  });

  it("returns 0 with only a below-keepWorth bid and no labs", () => {
    assert.equal(oreDemandRate("O", 35000, 0, 13, makeMarket(chainUsual, { O: lowBid })), 0);
  });

  it("returns the lab rate for an empty mineral when the other reagent can react profitably", () => {
    const market = makeMarket(chainUsual, { O: lowBid });
    const labs = labState({ H: 10000 }, market);
    assert.isNull(labs.choice);
    assert.closeTo(oreDemandRate("O", 35000, 0, 13, market, labs)!, 0.75, 1e-6);
  });

  it("returns the lab rate when labs are actively reacting the mineral", () => {
    const market = makeMarket(chainUsual, { O: lowBid });
    const labs = labState({ H: 10000, O: 500 }, market);
    assert.isNotNull(labs.choice);
    assert.closeTo(oreDemandRate("O", 35000, 500, 13, market, labs)!, 0.75, 1e-6);
  });

  it("returns 0 when neither bids nor profitable lab reactions want the mineral", () => {
    const market = makeMarket({ energy: 2, O: 3, H: 3, OH: 4 }, { O: lowBid });
    const labs = labState({ H: 10000 }, market);
    assert.equal(oreDemandRate("O", 35000, 0, 13, market, labs), 0);
  });

  it("returns high demand when a profitable bid covers the mineral", () => {
    const market = makeMarket({ energy: 2, Z: 6 }, { Z: highBid });
    const rate = oreDemandRate("Z", 35000, 1000, 14, market)!;
    assert.isAbove(rate, 20);
  });

  it("respects active lab inUse value over raw bids below reaction value", () => {
    const market = makeMarket(chainUsual, { O: [{ id: "mid", price: 4, amount: 50000, range: 1 }] });
    const labs = labState({ H: 10000, O: 500 }, market);
    assert.isNotNull(labs.choice);
    assert.closeTo(oreDemandRate("O", 35000, 500, 13, market, labs)!, 0.75, 1e-6);
  });
});
