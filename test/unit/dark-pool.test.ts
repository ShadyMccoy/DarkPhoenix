/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  EmpireCreditLedger,
  RoomDarkState,
  bookExternalDeal,
  planDarkPool,
  reconcileCreditLedger,
  roomAvailableCredits,
  roomCreditRate,
  stepTreasury
} from "../../src/ops/darkPool";
import type { Bid, Market } from "../../src/ops/worth";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

function makeRoom(room: string, term: Record<string, number>, opts: Partial<RoomDarkState> = {}): RoomDarkState {
  return {
    room,
    rcl: 7,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 30000, ...term },
    terminalFree: 150000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    allowReceive: true,
    account: { balance: 100000, floor: 0, target: 100000 },
    ...opts
  };
}

function makeMarket(
  usualPrices: Record<string, number>,
  bids: Record<string, Bid[]> = {},
  asks: Record<string, Bid[]> = {},
  credits = 500000
): Market {
  return {
    credits,
    usual: r => usualPrices[r] ?? null,
    bids: r => bids[r] ?? [],
    asks: r => asks[r] ?? []
  };
}

const sumAccountBalances = (accounts: Record<string, { balance: number }>): number =>
  Object.values(accounts).reduce((s, a) => s + a.balance, 0);

describe("darkPool: internal dark pool and per-room credit accounts", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("conserves colony-wide credits across reconcile, external deals, treasury sweep/drip, and internal fills", () => {
    const gameCredits = 1_000_000;
    let ledger: EmpireCreditLedger = reconcileCreditLedger(
      {
        treasury: 0,
        accounts: {
          W1N1: { balance: 500_000, floor: 200_000, ceiling: 350_000 },
          W1N2: { balance: 100_000, floor: -300_000, ceiling: 220_000, dripWeight: 3 },
          W1N3: { balance: 50_000, floor: -100_000, dripWeight: 1 }
        }
      },
      gameCredits,
      ["W1N1", "W1N2", "W1N3"]
    );
    assert.closeTo(ledger.treasury + sumAccountBalances(ledger.accounts), gameCredits, 1e-6);

    // W1N2 ceiling (220k) saturates first on a 200k drip, spilling remainder cleanly to W1N3.
    ledger = stepTreasury(ledger, 200_000);
    assert.closeTo(ledger.treasury + sumAccountBalances(ledger.accounts), gameCredits, 1e-6);
    assert.equal(ledger.accounts.W1N1.balance, 350_000);
    assert.closeTo(ledger.accounts.W1N2.balance, 220_000, 1e-6);
    assert.closeTo(ledger.accounts.W1N3.balance, 130_000, 1e-6);

    // External sale in W1N1 raises W1N1's balance by +40k matching Game.market.credits +40k.
    ledger = bookExternalDeal(ledger, "W1N1", 40_000);
    assert.closeTo(ledger.treasury + sumAccountBalances(ledger.accounts), gameCredits + 40_000, 1e-6);
  });

  it("uses room credit floors to pull energy and goods into overdraft growth rooms from reserve-floor donors", () => {
    // Donor RCL 8 has a +300k reserve floor ("negative spending limit") with 100k balance -> credit-hungry.
    const cDonor = roomCreditRate({ balance: 100_000, floor: 300_000, target: 200_000 }, 85, 140);
    // Growth RCL 6 has a -500k overdraft line with 0 balance -> credit-rich.
    const cGrowth = roomCreditRate({ balance: 0, floor: -500_000, target: 200_000 }, 85, 140);
    assert.isAbove(cDonor, 1 / 85, "donor below positive floor values credits above bid floor");
    assert.closeTo(cGrowth, 1 / 140, 1e-9, "growth room with large overdraft values credits at buy rate");

    const donor = makeRoom(
      "W1N1",
      { energy: 60000 },
      {
        rcl: 8,
        uses: {
          energy: [
            { worth: 1.0, amount: 15000 },
            { worth: 0.35, amount: 200000 }
          ]
        },
        account: { balance: 100_000, floor: 300_000, target: 200_000 }
      }
    );
    const growth = makeRoom(
      "W1N2",
      { energy: 5000 },
      {
        rcl: 6,
        uses: { energy: [{ worth: 1.4, amount: 40000 }] },
        account: { balance: 0, floor: -500_000, target: 200_000 }
      }
    );

    const beforeSum = donor.account.balance + growth.account.balance;
    const clamped = planDarkPool([donor, growth], { soldAt: 85, boughtAt: 140 });
    assert.lengthOf(clamped.sends, 1);
    assert.equal(clamped.sends[0].fromRoom, "W1N1");
    assert.equal(clamped.sends[0].toRoom, "W1N2");
    assert.equal(clamped.sends[0].resource, "energy");
    // At donor's ~24.58 cr/energy reservation ask, a -500k overdraft buys ~20,340 energy right down to the floor.
    assert.isAbove(clamped.sends[0].amount, 20000);
    assert.isBelow(clamped.sends[0].amount, 35000);
    assert.isAbove(clamped.accounts.W1N1.balance, donor.account.balance);
    assert.closeTo(clamped.accounts.W1N2.balance, -500_000, 100);
    assert.isAtLeast(clamped.accounts.W1N2.balance, -500_000);
    assert.closeTo(sumAccountBalances(clamped.accounts), beforeSum, 1e-6);

    // Raising the growth room's credit line to -5M lets the donor fill the entire 35,000 energy deficit.
    const full = planDarkPool([donor, { ...growth, account: { balance: 0, floor: -5_000_000, target: 200_000 } }], {
      soldAt: 85,
      boughtAt: 140
    });
    assert.lengthOf(full.sends, 1);
    assert.equal(full.sends[0].amount, 35000);
    assert.isEmpty(full.residualUses.W1N2.energy ?? []);
  });

  it("prioritizes emergency keeper hunter minerals by marginal worth without boolean urgentResources flags", () => {
    const donor = makeRoom("W2N1", { H: 500 }, { rcl: 8, uses: {} });
    const regularUpgrader = makeRoom(
      "W1N0",
      { H: 0 },
      {
        rcl: 7,
        uses: { H: [{ worth: 18, amount: 500 }] },
        account: { balance: 200_000, floor: 0, target: 100_000 }
      }
    );
    const keeperHunter = makeRoom(
      "W1N1",
      { H: 0 },
      {
        rcl: 6,
        // Unlocking SK mining gives high marginal worth for the first 450 H dose.
        uses: { H: [{ worth: 95, amount: 450 }] },
        account: { balance: 200_000, floor: 0, target: 100_000 }
      }
    );

    const res = planDarkPool([donor, regularUpgrader, keeperHunter]);
    assert.lengthOf(res.sends, 1);
    assert.equal(res.sends[0].fromRoom, "W2N1");
    assert.equal(res.sends[0].toRoom, "W1N1");
    assert.equal(res.sends[0].resource, "H");
    assert.isAtLeast(res.sends[0].amount, 450);
  });

  it("never ping-pongs stock across consecutive ticks (eliminates 450/0 <-> 0/450 oscillation by construction)", () => {
    // Case A: equal rooms with identical worth=25 for 450 H -> shipping friction prevents pointless swap.
    const equalFirst = planDarkPool([
      makeRoom("W1N0", { H: 450 }, { uses: { H: [{ worth: 25, amount: 450 }] } }),
      makeRoom("W1N1", { H: 0 }, { uses: { H: [{ worth: 25, amount: 450 }] } })
    ]);
    assert.isEmpty(equalFirst.sends);

    // Case B: urgent room (worth=90) buys 450 H from sibling (worth=20) on tick 1; tick 2 has 0 reverse sends.
    const richAccount = { balance: 2_500_000, floor: 0, target: 2_500_000 };
    const rA = makeRoom("W1N0", { H: 450 }, { uses: { H: [{ worth: 20, amount: 1000 }] }, account: richAccount });
    const rB = makeRoom("W1N1", { H: 0 }, { uses: { H: [{ worth: 90, amount: 450 }] }, account: richAccount });
    const tick1 = planDarkPool([rA, rB]);
    assert.lengthOf(tick1.sends, 1);
    assert.equal(tick1.sends[0].fromRoom, "W1N0");
    assert.equal(tick1.sends[0].toRoom, "W1N1");
    assert.equal(tick1.sends[0].amount, 450);

    const tick2 = planDarkPool([
      makeRoom("W1N0", { H: 0 }, { uses: { H: [{ worth: 20, amount: 1000 }] }, account: tick1.accounts.W1N0 }),
      makeRoom("W1N1", { H: 450 }, { uses: { H: [{ worth: 90, amount: 450 }] }, account: tick1.accounts.W1N1 })
    ]);
    assert.isEmpty(tick2.sends, "must converge in 1 send with zero reverse oscillation");
  });

  it("clears unlisted finished compounds (GH2O) internally even when the public order book is empty", () => {
    const emptyBookMarket = makeMarket({ energy: 100, H: 350, O: 250, Z: 60, K: 70, U: 60, L: 60 });
    const labFactoryRcl8 = makeRoom(
      "W1N1",
      { GH2O: 1500 },
      {
        rcl: 8,
        // RCL 8 keeps 600 GH2O for its own capped upgrader and offers the surplus 900.
        uses: { GH2O: [{ worth: 40, amount: 600 }] },
        account: { balance: 50_000, floor: 100_000, target: 100_000 }
      }
    );
    const youngRcl6 = makeRoom(
      "W1N2",
      { GH2O: 0 },
      {
        rcl: 6,
        uses: { GH2O: [{ worth: 40, amount: 900 }] },
        account: { balance: 50_000, floor: -1_500_000, target: 200_000 }
      }
    );

    const res = planDarkPool([labFactoryRcl8, youngRcl6], { market: emptyBookMarket });
    assert.lengthOf(res.sends, 1);
    assert.equal(res.sends[0].resource, "GH2O");
    assert.equal(res.sends[0].amount, 900);
    assert.isAbove(res.sends[0].unitPrice, 900, "clears above discounted raw ingredient replacement cost in credits");
    assert.isBelow(res.sends[0].unitPrice, 40 * 100, "clears below buyer full 40-energy boost savings");
    assert.isEmpty(res.residualUses.W1N2.GH2O ?? []);
  });

  it("bypasses the 5% fee for nearby rooms (d=3) but defers to credit teleportation across distant clusters (d=45)", () => {
    // Nearby pair (W1N1 -> W1N4, d=3): public bid pays 380 net, public ask costs 440 landed -> dark pool clears at ~410.
    const nearSellerMkt = makeMarket(
      { energy: 100, H: 410 },
      {
        energy: [{ id: "eb", price: 100, amount: 50000, range: 0 }],
        H: [{ id: "hb", price: 395, amount: 5000, range: 5 }]
      },
      { H: [{ id: "ha", price: 425, amount: 5000, range: 5 }] },
      500_000
    );
    const nearSeller = makeRoom("W1N1", { H: 1000 }, { market: nearSellerMkt });
    const nearBuyer = makeRoom(
      "W1N4",
      { H: 0 },
      {
        market: nearSellerMkt,
        uses: { H: [{ worth: 25, amount: 600 }] },
        account: { balance: 300_000, floor: 0, target: 100_000 }
      }
    );
    const nearRes = planDarkPool([nearSeller, nearBuyer], { market: nearSellerMkt, liquidCredits: 500_000 });
    assert.lengthOf(nearRes.sends, 1);
    assert.isAbove(nearRes.sends[0].unitPrice, 380, "seller beats taking public bid");
    assert.isBelow(nearRes.sends[0].unitPrice, 440, "buyer beats taking public ask and skips 5% order fee");

    // Distant pair (W1N1 -> W46N1, d=45, shipShare=0.777): each cluster has an adjacent external partner (range=2) for energy!
    const clusterAMkt = makeMarket(
      { energy: 140 },
      { energy: [{ id: "ebA", price: 140, amount: 50000, range: 2 }] },
      { energy: [{ id: "eaA", price: 145, amount: 50000, range: 2 }] },
      500_000
    );
    const clusterBMkt = makeMarket(
      { energy: 140 },
      { energy: [{ id: "ebB", price: 140, amount: 50000, range: 2 }] },
      { energy: [{ id: "eaB", price: 145, amount: 50000, range: 2 }] },
      500_000
    );
    const farSeller = makeRoom(
      "W1N1",
      { energy: 80000 },
      {
        market: clusterAMkt,
        uses: { energy: [{ worth: 0.4, amount: 100000 }] },
        account: { balance: 0, floor: 200_000, target: 100_000 }
      }
    );
    const farBuyer = makeRoom(
      "W46N1",
      { energy: 5000 },
      {
        market: clusterBMkt,
        uses: { energy: [{ worth: 1.5, amount: 40000 }] },
        account: { balance: 0, floor: -400_000, target: 100_000 }
      }
    );
    const farRes = planDarkPool([farSeller, farBuyer], { market: clusterAMkt, liquidCredits: 500_000 });
    assert.isEmpty(farRes.sends, "refuses wasteful 45-room energy send when local market partners teleport cheaper");
    assert.equal(farRes.residualUses.W46N1.energy?.[0].amount, 35000, "leaves demand for local external market");
  });

  it("never imports pure-resale stock into subsidized rooms and clamps external budgets to liquid credits", () => {
    const mkt = makeMarket({ energy: 100, X: 800 }, {}, {}, 150_000);
    const donor = makeRoom(
      "W1N1",
      { X: 5000 },
      {
        uses: {},
        account: { balance: 50_000, floor: 200_000, target: 100_000 }
      }
    );
    const subsidizedNoUse = makeRoom(
      "W1N2",
      { X: 0 },
      {
        // Subsidized with a huge -400k credit line, but has NO local consumption use for X.
        uses: {},
        account: { balance: 0, floor: -400_000, target: 100_000 }
      }
    );
    const modestBuyer = makeRoom(
      "W1N3",
      { X: 0 },
      {
        uses: {},
        account: { balance: 100_000, floor: 0, target: 100_000 }
      }
    );

    const res = planDarkPool([donor, subsidizedNoUse, modestBuyer], { market: mkt, liquidCredits: 150_000 });
    assert.isEmpty(res.sends, "subsidized room must not hoard X without consumption uses");

    // Raw headrooms: W1N1 = 0 (below floor), W1N2 = 400k, W1N3 = 100k (sum = 500k > 150k liquid).
    assert.equal(roomAvailableCredits(res.accounts.W1N1), 0);
    assert.equal(res.externalBudgets.W1N1, 0, "credit-hungry donor gets 0 external buy budget");
    assert.closeTo(res.externalBudgets.W1N2, 120_000, 1e-6, "4/5 of liquid credits go to high-credit growth room");
    assert.closeTo(res.externalBudgets.W1N3, 30_000, 1e-6, "1/5 of liquid credits go to modest room");
    assert.closeTo(res.externalBudgets.W1N1 + res.externalBudgets.W1N2 + res.externalBudgets.W1N3, 150_000, 1e-6);
  });

  it("refuses credit-rate arbitrage ping-pong when two rooms value a resource equally in energy", () => {
    const poorSeller = makeRoom(
      "W2N1",
      { L: 230 },
      {
        rcl: 6,
        uses: { L: [{ worth: 12, amount: 230 }] },
        account: { balance: -490_000, floor: -500_000, target: 100_000 }
      }
    );
    const richBuyer = makeRoom(
      "W1N1",
      { L: 0 },
      {
        rcl: 6,
        uses: { L: [{ worth: 12, amount: 230 }] },
        account: { balance: 200_000, floor: -500_000, target: 100_000 }
      }
    );

    const res = planDarkPool([poorSeller, richBuyer], { soldAt: 85, boughtAt: 140 });
    assert.isEmpty(res.sends, "must not burn shipping energy swapping equal-worth L solely for creditRate spread");
  });

  it("converges without bouncing raw minerals (L 230, H 145/135, U 291/352, L 649/580) when room uses flip across stock thresholds", () => {
    // Reproduces t2250/t2251 W2N1 <-> W1N1 L 230 bounce when sender/receiver uses flip at 0 vs 230.
    const lAcct = { balance: 100_000, floor: -500_000, target: 100_000 };
    const lTick1 = planDarkPool(
      [
        makeRoom("W2N1", { L: 230 }, { rcl: 6, uses: {}, account: lAcct }),
        makeRoom("W1N1", { L: 0 }, { rcl: 6, uses: { L: [{ worth: 4.87, amount: 230 }] }, account: lAcct })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    assert.lengthOf(lTick1.sends, 1);
    const lAmt1 = lTick1.sends[0].amount;
    const lTick2 = planDarkPool(
      [
        makeRoom("W2N1", { L: 230 - lAmt1 }, { rcl: 6, uses: { L: [{ worth: 4.87, amount: 230 }] }, account: lTick1.accounts.W2N1 }),
        makeRoom("W1N1", { L: lAmt1 }, { rcl: 6, uses: {}, account: lTick1.accounts.W1N1 })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    assert.isEmpty(lTick2.sends, `must not bounce L back on next tick (tick1 sent ${lAmt1})`);

    // Reproduces t2376/t2377 W2N0 <-> W1N1 H 145/135 bounce.
    const hTick1 = planDarkPool(
      [
        makeRoom("W2N0", { H: 145 }, { rcl: 6, uses: {}, account: lAcct }),
        makeRoom("W1N1", { H: 0 }, { rcl: 6, uses: { H: [{ worth: 95, amount: 145 }] }, account: lAcct })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    if (hTick1.sends.length > 0) {
      const hAmt1 = hTick1.sends[0].amount;
      const hTick2 = planDarkPool(
        [
          makeRoom("W2N0", { H: 145 - hAmt1 }, { rcl: 6, uses: { H: [{ worth: 95, amount: 145 }] }, account: hTick1.accounts.W2N0 }),
          makeRoom("W1N1", { H: hAmt1 }, { rcl: 6, uses: {}, account: hTick1.accounts.W1N1 })
        ],
        { soldAt: 88, boughtAt: 148 }
      );
      assert.isEmpty(hTick2.sends, `must not bounce H back on next tick (tick1 sent ${hAmt1})`);
    }

    // Reproduces t81/t82 W1N2 <-> W1N1 U 291/352 bounce when stock crosses threshold.
    const uTick1 = planDarkPool(
      [
        makeRoom("W1N2", { U: 1000 }, { rcl: 6, uses: { U: [{ worth: 4.87, amount: 1560 }] }, account: { balance: -455_429, floor: -500_000, target: 100_000 } }),
        makeRoom("W1N1", { U: 740 }, { rcl: 6, uses: { U: [{ worth: 24.67, amount: 1560 }] }, account: { balance: -288_801, floor: -500_000, target: 100_000 } })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    assert.lengthOf(uTick1.sends, 1);
    const uAmt1 = uTick1.sends[0].amount;
    assert.isAtMost(uAmt1, 130, "must equalize U stock instead of overshooting past midpoint");
    const uTick2 = planDarkPool(
      [
        makeRoom("W1N2", { U: 1000 - uAmt1 }, { rcl: 6, uses: { U: [{ worth: 24.67, amount: 1560 }] }, account: uTick1.accounts.W1N2 }),
        makeRoom("W1N1", { U: 740 + uAmt1 }, { rcl: 6, uses: { U: [{ worth: 4.87, amount: 1560 }] }, account: uTick1.accounts.W1N1 })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    assert.isEmpty(uTick2.sends, "must not bounce U back on the next tick");

    // Reproduces t106/t111/t116 W2N0 <-> W2N2 L 649/580 bounce.
    const wTick1 = planDarkPool(
      [
        makeRoom("W2N0", { L: 1149 }, { rcl: 6, uses: {}, account: { balance: 883_788, floor: -500_000, target: 100_000 } }),
        makeRoom("W2N2", { L: 431 }, { rcl: 6, uses: { L: [{ worth: 4.87, amount: 1080 }] }, account: { balance: 324_117, floor: -500_000, target: 100_000 } })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    assert.lengthOf(wTick1.sends, 1);
    const wAmt1 = wTick1.sends[0].amount;
    const wTick2 = planDarkPool(
      [
        makeRoom("W2N0", { L: 1149 - wAmt1 }, { rcl: 6, uses: { L: [{ worth: 4.87, amount: 1080 }] }, account: wTick1.accounts.W2N0 }),
        makeRoom("W2N2", { L: 431 + wAmt1 }, { rcl: 6, uses: {}, account: wTick1.accounts.W2N2 })
      ],
      { soldAt: 88, boughtAt: 148 }
    );
    if (wTick2.sends.length > 0) {
      const wAmt2 = wTick2.sends[0].amount;
      const wTick3 = planDarkPool(
        [
          makeRoom("W2N0", { L: 1149 - wAmt1 + wAmt2 }, { rcl: 6, uses: {}, account: wTick2.accounts.W2N0 }),
          makeRoom("W2N2", { L: 431 + wAmt1 - wAmt2 }, { rcl: 6, uses: { L: [{ worth: 4.87, amount: 1080 }] }, account: wTick2.accounts.W2N2 })
        ],
        { soldAt: 88, boughtAt: 148 }
      );
      assert.isEmpty(wTick3.sends, "L must converge without cycling back and forth");
    }
  });

  it("keeps treasury non-negative when unattributed order fees reduce Game.market.credits below sum(balances)", () => {
    const ledger: EmpireCreditLedger = {
      treasury: -8873,
      accounts: {
        W1N0: { balance: 20_000, floor: -500_000, target: 100_000, dripWeight: 1 },
        W1N1: { balance: -499_000, floor: -500_000, target: 100_000, dripWeight: 1 },
        W1N2: { balance: 500_000, floor: -500_000, target: 100_000, dripWeight: 1 }
      }
    };
    const beforeTotal = ledger.treasury + sumAccountBalances(ledger.accounts);
    const next = stepTreasury(ledger);
    assert.isAtLeast(next.treasury, 0, "treasury must not stay negative");
    assert.equal(next.treasury, 0);
    assert.closeTo(next.treasury + sumAccountBalances(next.accounts), beforeTotal, 1e-6);
    assert.isAtLeast(next.accounts.W1N1.balance, -500_000, "room with tiny headroom stays above floor while peers absorb fee");

    const allBelowFloor: EmpireCreditLedger = {
      treasury: -4000,
      accounts: {
        W1N0: { balance: -510_000, floor: -500_000, target: 100_000, dripWeight: 1 },
        W1N1: { balance: -520_000, floor: -500_000, target: 100_000, dripWeight: 1 }
      }
    };
    const totalBelow = allBelowFloor.treasury + sumAccountBalances(allBelowFloor.accounts);
    const settledBelow = stepTreasury(allBelowFloor);
    assert.equal(settledBelow.treasury, 0, "treasury stays non-negative even when all rooms are below floor");
    assert.closeTo(settledBelow.treasury + sumAccountBalances(settledBelow.accounts), totalBelow, 1e-6);
  });

  it("does not ping-pong energy between near-equal RCL6 rooms straddling the 200k curve step (term-nopong)", () => {
    const rcl6Curve = [
      { worth: 1.4, amount: 20_000 },
      { worth: 1.0, amount: 180_000 },
      { worth: 0.4, amount: 1_500_000 }
    ];
    const acct = { balance: 0, floor: -500_000, target: 100_000, ceiling: 0, dripWeight: 1 };
    const nopongPairs: [string, number, number, number, number][] = [
      ["t=956", 157_701, 41_900, 166_951, 50_000],
      ["t=966", 156_651, 41_099, 166_101, 49_587],
      ["t=976", 157_151, 41_849, 165_001, 47_263],
      ["t=986", 158_051, 41_649, 164_151, 45_930],
      ["t=996", 158_151, 40_449, 165_201, 44_120],
      ["200k vs 215k", 150_000, 50_000, 165_000, 50_000],
      ["190k vs 220k", 140_000, 50_000, 170_000, 50_000]
    ];
    for (const [label, rStor, rTerm, sStor, sTerm] of nopongPairs) {
      const res = planDarkPool([
        makeRoom("W1N1", { energy: rTerm }, { rcl: 6, storageStore: { energy: rStor }, uses: { energy: rcl6Curve }, account: acct }),
        makeRoom("W1N2", { energy: sTerm }, { rcl: 6, storageStore: { energy: sStor }, uses: { energy: rcl6Curve }, account: acct })
      ]);
      assert.isEmpty(res.sends, `${label}: near-equal RCL6 pair must not waste tax sending energy across 200k step`);
    }
  });

  it("still clears energy between same-curve RCL6 rooms when one is genuinely starving", () => {
    const rcl6Curve = [
      { worth: 1.4, amount: 20_000 },
      { worth: 1.0, amount: 180_000 },
      { worth: 0.4, amount: 1_500_000 }
    ];
    const acct = { balance: 0, floor: -500_000, target: 100_000, ceiling: 0, dripWeight: 1 };
    const wideAcct = { balance: 0, floor: -50_000_000, target: 100_000, ceiling: 0, dripWeight: 1 };
    const starving = planDarkPool([
      makeRoom("W1N1", { energy: 0 }, { rcl: 6, storageStore: { energy: 10_000 }, uses: { energy: rcl6Curve }, account: wideAcct }),
      makeRoom("W1N2", { energy: 100_000 }, { rcl: 6, storageStore: { energy: 150_000 }, uses: { energy: rcl6Curve }, account: acct })
    ]);
    assert.lengthOf(starving.sends, 1);
    assert.equal(starving.sends[0].fromRoom, "W1N2");
    assert.equal(starving.sends[0].toRoom, "W1N1");
    assert.equal(starving.sends[0].resource, "energy");
    assert.isAtLeast(starving.sends[0].amount, 20_000, "rich RCL6 must feed starving sibling");

    const starvingClamped = planDarkPool([
      makeRoom("W1N1", { energy: 0 }, { rcl: 6, storageStore: { energy: 10_000 }, uses: { energy: rcl6Curve }, account: acct }),
      makeRoom("W1N2", { energy: 100_000 }, { rcl: 6, storageStore: { energy: 150_000 }, uses: { energy: rcl6Curve }, account: acct })
    ]);
    assert.lengthOf(starvingClamped.sends, 1);
    assert.equal(starvingClamped.sends[0].fromRoom, "W1N2");
    assert.equal(starvingClamped.sends[0].toRoom, "W1N1");
    assert.isAbove(starvingClamped.sends[0].amount, 2_000, "rich RCL6 feeds starving sibling even under 500k overdraft");

    const singleBucket = planDarkPool([
      makeRoom("W1N1", { energy: 10_000 }, { rcl: 6, uses: { energy: [{ worth: 1.0, amount: 50_000 }] }, account: acct }),
      makeRoom("W1N2", { energy: 60_000 }, { rcl: 6, uses: { energy: [{ worth: 1.0, amount: 50_000 }] }, account: acct })
    ]);
    assert.lengthOf(singleBucket.sends, 1);
    assert.equal(singleBucket.sends[0].fromRoom, "W1N2");
    assert.equal(singleBucket.sends[0].toRoom, "W1N1");
  });
});
