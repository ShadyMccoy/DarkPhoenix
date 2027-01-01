/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BUILD_POWER } from "../../src/primitives";
import { boostWorth, effectiveWorth, gainOf, MARKET_CUT } from "../../src/ops/trade";
import { creditWorth, shipShare } from "../../src/ops/worth";

let buildRoomMineralState: any;
let runMineralSharing: any;

function loadModules() {
  if (!buildRoomMineralState) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const main = require("../../src/ops/main");
    buildRoomMineralState = main.buildRoomMineralState;
    runMineralSharing = main.runMineralSharing;
  }
}

function makeStore(data: Record<string, number>) {
  return {
    ...data,
    getFreeCapacity: () => 200000,
    getUsedCapacity: (r?: string) => (r ? data[r] ?? 0 : Object.values(data).reduce((a, b) => a + b, 0))
  };
}

function makeHome(
  roomName: string,
  rcl: number,
  opts: {
    term?: Record<string, number>;
    stor?: Record<string, number>;
    labs?: number;
    ops?: any[];
    creeps?: any[];
    energyCap?: number;
  } = {}
) {
  const term = {
    id: `term_${roomName}`,
    structureType: C.STRUCTURE_TERMINAL,
    room: { name: roomName },
    pos: { x: 34, y: 29, roomName },
    store: makeStore(opts.term ?? { energy: 25000 }),
    cooldown: 0,
    isActive: () => true,
    send: () => C.OK
  };
  const stor = opts.stor
    ? {
        id: `stor_${roomName}`,
        structureType: C.STRUCTURE_STORAGE,
        pos: { x: 25, y: 23, roomName },
        store: makeStore(opts.stor),
        isActive: () => true
      }
    : undefined;
  const labCoords: [number, number][] = [
    [33, 27],
    [34, 27],
    [33, 29],
    [35, 29],
    [35, 30],
    [35, 31]
  ];
  const labs = Array.from({ length: opts.labs ?? 0 }, (_, i) => {
    const [x, y] = labCoords[i] ?? [32 + (i % 3), 27 + Math.floor(i / 3)];
    return {
      id: `lab_${roomName}_${i}`,
      structureType: C.STRUCTURE_LAB,
      pos: { x, y, roomName },
      store: makeStore({ energy: 2000 }),
      isActive: () => true
    };
  });
  const structures: any[] = [term, ...labs];
  if (stor) structures.push(stor);
  const ops = (opts.ops ?? []).map(op => ({ inputs: {}, ...op }));
  const home = {
    room: { name: roomName, energyCapacityAvailable: opts.energyCap ?? 2300 },
    graph: {
      roomName,
      tick: 100,
      rooms: { [roomName]: { rcl, creeps: opts.creeps ?? [] } },
      terminalNode: { id: `terminal:${term.id}`, room: roomName, terminal: term },
      spawnNode: stor ? { id: `spawn:${roomName}`, room: roomName, stores: [stor] } : undefined,
      labNode: labs.length > 0 ? { id: `lab:${roomName}`, room: roomName, labs } : undefined,
      nodes: {}
    },
    plan: { ops }
  };
  const gameRoom = {
    name: roomName,
    controller: { my: true, level: rcl, pos: { x: 25, y: 10, roomName } },
    energyCapacityAvailable: opts.energyCap ?? 2300,
    terminal: term,
    storage: stor,
    find: (t: number) => {
      if (t === C.FIND_MY_STRUCTURES || t === C.FIND_STRUCTURES) return structures;
      return [];
    },
    getTerrain: () => ({ get: () => 0 })
  };
  return { home, term, gameRoom };
}

function parseDist(a: string, b: string): number {
  const parse = (r: string) => {
    const m = /^([WE])(\d+)([NS])(\d+)$/.exec(r)!;
    return {
      x: m[1] === "E" ? Number(m[2]) : -Number(m[2]) - 1,
      y: m[3] === "S" ? Number(m[4]) : -Number(m[4]) - 1
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  return Math.max(Math.abs(pa.x - pb.x), Math.abs(pa.y - pb.y));
}

function makeHistory(prices: Record<string, number>) {
  return (res: string) => {
    const p = prices[res];
    return p !== undefined ? [{ avgPrice: p, volume: 200000 }] : [];
  };
}

describe("MAIN-VC-WIRING: runMineralSharing & buildRoomMineralState pass V/c valuation to planMineralSends", () => {
  const scope = global as any;
  const saved: Record<string, any> = {};
  let getAllOrdersCalls = 0;

  beforeEach(() => {
    getAllOrdersCalls = 0;
    for (const [k, v] of Object.entries(C as Record<string, any>)) {
      saved[k] = scope[k];
      scope[k] = v;
    }
    saved.Creep = scope.Creep;
    saved.Memory = scope.Memory;
    saved.Game = scope.Game;
    scope.Creep = { prototype: { move: () => 0, moveTo: () => 0 } };
    scope.Memory = {};
    scope.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        getRoomLinearDistance: parseDist,
        getRoomTerrain: () => ({ get: () => 0 })
      },
      market: {
        calcTransactionCost: (amt: number, a: string, b: string) => Math.ceil(amt * shipShare(parseDist(a, b))),
        getHistory: () => [],
        getAllOrders: () => {
          getAllOrdersCalls++;
          return [];
        }
      }
    };
    loadModules();
  });

  afterEach(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete scope[k];
      else scope[k] = saved[k];
    }
  });

  it("populates needWorth and passes marketHistory without calling getAllOrders", () => {
    const prices = { energy: 140, U: 53, H: 414, X: 794, GH: 2800 };
    scope.Game.market.getHistory = makeHistory(prices);
    const credit = creditWorth({ usual: r => (prices as Record<string, number>)[r] ?? null })!;

    const donor = makeHome("W0N0", 6, { term: { energy: 25000, GH: 3000 } });
    const recv = makeHome("W1N0", 6, {
      term: { energy: 25000 },
      labs: 3,
      ops: [{ kind: "upgrade", target: 1, body: { work: 10, carry: 1, move: 5 } }]
    });

    const plans = runMineralSharing([donor.home, recv.home]);
    assert.equal(getAllOrdersCalls, 0, "runMineralSharing must not call Game.market.getAllOrders");
    assert.lengthOf(plans, 1);
    assert.equal(plans[0].resource, "GH");
    const expectedHere = effectiveWorth("GH", { usual: r => (prices as Record<string, number>)[r] ?? null, bids: () => [] });
    const expectedThere = boostWorth(1.5, 1);
    assert.closeTo(
      plans[0].unitGain,
      gainOf("send", { price: 0, credit, range: 1, here: expectedHere, there: expectedThere }),
      1e-6
    );
  });

  it("blocks negative-gain long-range raw bid sends when shipping exceeds gain, allows short-range", () => {
    const prices = { energy: 140, U: 53, X: 794 };
    scope.Game.market.getHistory = makeHistory(prices);

    const donor = makeHome("W0N0", 8, { term: { energy: 50000, U: 5000 } });
    const farRecv = makeHome("W30N0", 8, {
      term: { energy: 50000 },
      ops: [{ kind: "bid", inputs: { resource: "U", price: 50, amount: 1000 } }]
    });
    const farPlans = runMineralSharing([donor.home, farRecv.home]);
    assert.deepEqual(farPlans, [], "range-30 raw bid worth 0.375 e/u must be blocked against shipShare(30)=0.632");

    const nearRecv = makeHome("W1N0", 8, {
      term: { energy: 50000 },
      ops: [{ kind: "bid", inputs: { resource: "U", price: 50, amount: 1000 } }]
    });
    const nearPlans = runMineralSharing([donor.home, nearRecv.home]);
    assert.lengthOf(nearPlans, 1);
    assert.equal(nearPlans[0].resource, "U");
    assert.isAbove(nearPlans[0].unitGain, 0);
  });

  it("blocks unprofitable long-range raw reactant send for low-value KH boost when shipping + here > KH worth", () => {
    const prices = { energy: 140, H: 414, K: 20 };
    scope.Game.market.getHistory = makeHistory(prices);

    const donor = makeHome("W0N0", 8, { term: { energy: 50000, H: 5000 } });
    const farRecv = makeHome("W30N0", 8, {
      term: { energy: 50000, K: 1000 },
      labs: 3,
      ops: [{ kind: "haul", target: 1, body: { work: 0, carry: 10, move: 5 } }]
    });
    const farPlans = runMineralSharing([donor.home, farRecv.home]);
    assert.deepEqual(farPlans, [], "H (effectiveWorth=2.325) sent 30 rooms for KH (2.67) has negative gain");

    const nearRecv = makeHome("W1N0", 8, {
      term: { energy: 50000, K: 1000 },
      labs: 3,
      ops: [{ kind: "haul", target: 1, body: { work: 0, carry: 10, move: 5 } }]
    });
    const nearPlans = runMineralSharing([donor.home, nearRecv.home]);
    assert.lengthOf(nearPlans, 1);
    assert.equal(nearPlans[0].resource, "H");
    assert.isAbove(nearPlans[0].unitGain, 0);
  });

  it("gates catalyst X sends by T2->T3 marginal worth against market effectiveWorth", () => {
    const affordable = { energy: 140, X: 794 };
    scope.Game.market.getHistory = makeHistory(affordable);
    const donor = makeHome("W0N0", 7, { term: { energy: 25000, X: 3000 }, labs: 6 });
    const recv = makeHome("W1N0", 7, { term: { energy: 25000, GH2O: 1000 }, labs: 6 });
    const okPlans = runMineralSharing([donor.home, recv.home]);
    assert.lengthOf(okPlans, 1);
    assert.equal(okPlans[0].resource, "X");
    assert.isAbove(okPlans[0].unitGain, 0);

    const pricey = { energy: 140, X: 2000 };
    scope.Game.market.getHistory = makeHistory(pricey);
    const blockedPlans = runMineralSharing([donor.home, recv.home]);
    assert.deepEqual(blockedPlans, [], "X worth 13.65 e/u must not be sent for GH2O->XGH2O gain of 10 e/u");
  });

  it("allows high-gain GH, UH, X, and UH2O consolidation sends in both market and no-market worlds", () => {
    const skRoom = "W20N1";
    const roomA = makeHome("W21N1", 6, {
      term: { energy: 20000, UH2O: 245 },
      stor: { energy: 80000 },
      labs: 3
    });
    const roomB = makeHome("W22N1", 6, {
      term: { energy: 20000, UH2O: 155 },
      stor: { energy: 80000 },
      labs: 3
    });
    scope.Game.rooms = { W21N1: roomA.gameRoom, W22N1: roomB.gameRoom };
    scope.Memory = {
      opsRooms: {
        [skRoom]: { guards: [{ x: 15, y: 9 }] },
        W23N1: { guards: [{ x: 15, y: 9 }] }
      },
      opsWorld: {
        s1: { kind: "source", room: skRoom, x: 12, y: 12 },
        s2: { kind: "source", room: skRoom, x: 12, y: 25 },
        s3: { kind: "source", room: skRoom, x: 12, y: 38 },
        s4: { kind: "source", room: "W23N1", x: 12, y: 12 },
        s5: { kind: "source", room: "W23N1", x: 12, y: 25 },
        s6: { kind: "source", room: "W23N1", x: 12, y: 38 }
      }
    };

    scope.Game.market.getHistory = makeHistory({ energy: 140, UH2O: 3000 });
    const mktConsol = runMineralSharing([roomA.home, roomB.home]);
    assert.lengthOf(mktConsol, 1);
    assert.equal(mktConsol[0].fromRoom, "W22N1");
    assert.equal(mktConsol[0].toRoom, "W21N1");
    assert.equal(mktConsol[0].resource, "UH2O");
    assert.equal(mktConsol[0].amount, 155);
    assert.isAbove(mktConsol[0].unitGain, 0);

    scope.Game.market.getHistory = () => [];
    const roomA2 = makeHome("W21N1", 6, {
      term: { energy: 20000, UH2O: 245 },
      stor: { energy: 80000 },
      labs: 3
    });
    const roomB2 = makeHome("W22N1", 6, {
      term: { energy: 20000, UH2O: 155 },
      stor: { energy: 80000 },
      labs: 3
    });
    scope.Game.rooms = { W21N1: roomA2.gameRoom, W22N1: roomB2.gameRoom };
    const nomktConsol = runMineralSharing([roomA2.home, roomB2.home]);
    assert.lengthOf(nomktConsol, 1);
    assert.equal(nomktConsol[0].fromRoom, "W22N1");
    assert.equal(nomktConsol[0].toRoom, "W21N1");
    assert.equal(nomktConsol[0].resource, "UH2O");
    assert.isAbove(nomktConsol[0].unitGain, 0);

    const xDonor = makeHome("W41N1", 7, { term: { energy: 25000, X: 3000 }, labs: 6 });
    const xRecv = makeHome("W42N1", 7, { term: { energy: 25000, GH2O: 1000 }, labs: 6 });
    const xNomkt = runMineralSharing([xDonor.home, xRecv.home]);
    assert.lengthOf(xNomkt, 1);
    assert.equal(xNomkt[0].resource, "X");
    assert.closeTo(xNomkt[0].unitGain, 10 - shipShare(1), 1e-6);

    const ghDonor = makeHome("W0N0", 6, { term: { energy: 25000, GH: 3000 } });
    const ghRecv = makeHome("W1N0", 6, {
      term: { energy: 25000 },
      labs: 3,
      ops: [{ kind: "upgrade", target: 1, body: { work: 10, carry: 1, move: 5 } }]
    });
    const ghNomkt = runMineralSharing([ghDonor.home, ghRecv.home]);
    assert.lengthOf(ghNomkt, 1);
    assert.equal(ghNomkt[0].resource, "GH");
    assert.closeTo(ghNomkt[0].unitGain, boostWorth(1.5, 1) - shipShare(1), 1e-6);
  });

  it("buildRoomMineralState assigns expected needWorth for build, upgrade, bid, and react goal boosts", () => {
    const prices = { energy: 140, U: 53 };
    const market = { usual: (r: string) => (prices as Record<string, number>)[r] ?? null, bids: () => [] };
    const credit = creditWorth(market)!;
    const home = makeHome("W1N1", 8, {
      term: { energy: 25000 },
      labs: 6,
      ops: [
        { kind: "build", target: 1, body: { work: 5, carry: 5, move: 5 }, inputs: { boost: { mineral: "LH" } } },
        { kind: "bid", inputs: { resource: "U", price: 50, amount: 1000 } },
        { kind: "react", inputs: { goal: { target: "GH2O", batch: 300 } } }
      ]
    });
    const state = buildRoomMineralState(home.home, true, {}, market);
    assert.closeTo(state.needWorth.LH, boostWorth(1.5, BUILD_POWER), 1e-6);
    assert.closeTo(state.needWorth.GH2O, boostWorth(1.8, 1), 1e-6);
    assert.isAtLeast(state.needWorth.U, 50 * credit * (1 + MARKET_CUT));
  });
});
