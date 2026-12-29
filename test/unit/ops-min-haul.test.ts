/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BODILESS, OP_TYPES } from "../../src/ops/kinds";
import { INTENT_CPU, opsBodyCost, opsPartCount, runMinHaul, scoreMinHaul } from "../../src/ops/ops";
import { bankReserve, bankSpare } from "../../src/ops/stock";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";

const posAt = (x: number, y: number, roomName = ROOM): any => ({
  x,
  y,
  roomName,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r,
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1
});

const makeStore = (contents: Record<string, number>, capacity = 100000): any => {
  const used = Object.values(contents).reduce((s, v) => s + v, 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, capacity - used),
    getCapacity: () => capacity,
    getUsedCapacity: () => used
  };
};

const makeBody = (work: number, carry: number, move: number): any[] => [
  ...Array.from({ length: work }, () => ({ type: "work", hits: 100 })),
  ...Array.from({ length: carry }, () => ({ type: "carry", hits: 100 })),
  ...Array.from({ length: move }, () => ({ type: "move", hits: 100 }))
];

const makeCreep = (
  x: number,
  y: number,
  opts: {
    store?: Record<string, number>;
    capacity?: number;
    ttl?: number | undefined;
    work?: number;
    carry?: number;
    move?: number;
    memory?: Record<string, any>;
  } = {}
): { creep: any; moves: any[]; withdraws: any[]; transfers: any[] } => {
  const moves: any[] = [];
  const withdraws: any[] = [];
  const transfers: any[] = [];
  const body = makeBody(opts.work ?? 0, opts.carry ?? 4, opts.move ?? 4);
  const contents = opts.store ?? {};
  const capacity = opts.capacity ?? (opts.carry ?? 4) * 50;
  const creep: any = {
    id: "mh1",
    name: "mh1",
    my: true,
    spawning: false,
    fatigue: 0,
    memory: opts.memory ?? {},
    pos: posAt(x, y),
    room: { name: ROOM },
    body,
    store: makeStore(contents, capacity),
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    moveTo: (target: any, moveOpts?: any) => {
      moves.push({ target, moveOpts });
      return C.OK;
    },
    withdraw: (target: any, resource: string, amount?: number) => {
      withdraws.push({ target, resource, amount });
      return C.OK;
    },
    transfer: (target: any, resource: string, amount?: number) => {
      transfers.push({ target, resource, amount });
      return C.OK;
    }
  };
  if ("ttl" in opts) creep.ticksToLive = opts.ttl;
  else creep.ticksToLive = 1000;
  return { creep, moves, withdraws, transfers };
};

const makeNodes = (
  bankContents: Record<string, number>,
  termContents: Record<string, number>,
  opts: { bankPos?: [number, number]; termPos?: [number, number]; bankCap?: number; termCap?: number } = {}
): { hub: any; to: any; bank: any; term: any } => {
  const [bx, by] = opts.bankPos ?? [10, 10];
  const [tx, ty] = opts.termPos ?? [14, 10];
  const bank: any = {
    id: "storage1",
    structureType: C.STRUCTURE_STORAGE,
    pos: posAt(bx, by),
    store: makeStore(bankContents, opts.bankCap ?? 1000000)
  };
  const term: any = {
    id: "term1",
    structureType: C.STRUCTURE_TERMINAL,
    pos: posAt(tx, ty),
    store: makeStore(termContents, opts.termCap ?? 300000)
  };
  const hub: any = {
    id: "spawn1",
    kind: "spawn",
    room: ROOM,
    x: bx,
    y: by,
    stores: [bank],
    filler: true
  };
  const to: any = {
    id: "term:W0N0",
    kind: "terminal",
    room: ROOM,
    x: tx,
    y: ty,
    terminal: term
  };
  return { hub, to, bank, term };
};

describe("ops minHaul (MIN-HAUL PR1a)", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const constantKeys = Object.keys(C);

  before(() => {
    for (const k of constantKeys) saved[k] = g[k];
    saved.Game = g.Game;
  });

  beforeEach(() => {
    Object.assign(g, C);
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {}
    };
  });

  afterEach(() => {
    for (const k of constantKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    if (saved.Game === undefined) delete g.Game;
    else g.Game = saved.Game;
  });

  describe("scoreMinHaul", () => {
    it("computes capacity-capped and amount-capped rates with amortized INTENT_CPU", () => {
      const body = { work: 0, carry: 4, move: 4 };
      const capacity = scoreMinHaul(body, 5, 1000, 100000);
      assert.isTrue(capacity.ok);
      assert.equal(capacity.outputEt, (4 * 50) / (2 * 5));
      assert.equal(capacity.arrivalTtl, 1000);
      assert.closeTo(capacity.consumes.energyEt, opsBodyCost(body) / 1000, 1e-9);
      assert.closeTo(capacity.consumes.spawnPartsEt, opsPartCount(body) / 1000, 1e-9);
      assert.closeTo(capacity.consumes.cpuPerTick, INTENT_CPU + 0.02, 1e-9);

      const limited = scoreMinHaul(body, 5, 1000, 10000);
      assert.isTrue(limited.ok);
      assert.equal(limited.outputEt, 10);
      assert.closeTo(limited.consumes.cpuPerTick, INTENT_CPU * 0.5 + 0.02, 1e-9);

      const zeroDist = scoreMinHaul(body, 0, 1000, Infinity);
      assert.isTrue(zeroDist.ok);
      assert.equal(zeroDist.outputEt, (4 * 50) / 2);
    });

    it("returns ok=false for zero/negative amount and invalid body/ttl", () => {
      const body = { work: 0, carry: 4, move: 4 };
      const zero = scoreMinHaul(body, 4, 1000, 0);
      assert.isFalse(zero.ok);
      assert.equal(zero.outputEt, 0);
      assert.closeTo(zero.consumes.cpuPerTick, 0.02, 1e-9);

      const neg = scoreMinHaul(body, 4, 1000, -50);
      assert.isFalse(neg.ok);
      assert.equal(neg.outputEt, 0);

      assert.isFalse(scoreMinHaul(body, 4, 0, 1000).ok);
      assert.isFalse(scoreMinHaul({ work: 0, carry: 0, move: 2 }, 4, 1000, 1000).ok);
      assert.isFalse(scoreMinHaul({ work: 0, carry: 4, move: 0 }, 4, 1000, 1000).ok);
    });
  });

  describe("runMinHaul", () => {
    it("returns null when storage or terminal is missing", () => {
      const { hub, to } = makeNodes({ O: 500 }, {});
      const { creep } = makeCreep(10, 10);
      assert.isNull(
        runMinHaul({ hub: { ...hub, stores: [] }, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, creep)
      );
      assert.isNull(
        runMinHaul({ hub, to: { ...to, terminal: undefined }, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, creep)
      );
    });

    it("delivers existing cargo first even when homeward, reporting mineral output only for non-energy", () => {
      const { hub, to, term } = makeNodes({ O: 500 }, {});
      const far = makeCreep(11, 10, { store: { O: 150 }, ttl: 5 });
      const rFar = runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, far.creep);
      assert.isNotNull(rFar);
      assert.equal(far.moves.length, 1);
      assert.equal(far.moves[0].target, term);
      assert.equal(far.withdraws.length, 0);
      assert.equal(rFar!.gave[0].amount, 0);

      const nearMineral = makeCreep(13, 10, { store: { O: 150 }, ttl: 5 });
      const rMin = runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, nearMineral.creep);
      assert.equal(nearMineral.transfers.length, 1);
      assert.deepEqual(nearMineral.transfers[0], { target: term, resource: "O", amount: undefined });
      assert.equal(rMin!.gave[0].amount, 150);
      assert.equal(rMin!.deliveredTtl, 5);

      const nearEnergy = makeCreep(13, 10, { store: { energy: 100 }, ttl: 5 });
      const rEng = runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, nearEnergy.creep);
      assert.equal(nearEnergy.transfers.length, 1);
      assert.deepEqual(nearEnergy.transfers[0], { target: term, resource: "energy", amount: undefined });
      assert.equal(rEng!.gave[0].amount, 0);
    });

    it("refuses to start a new load when ttl <= dist * pace + HOMEWARD_SPARE or ttl is undefined", () => {
      const { hub, to } = makeNodes({ O: 500, energy: 5000 }, {});
      const atBoundary = makeCreep(10, 11, { ttl: 14, carry: 4, move: 4 });
      runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, atBoundary.creep);
      assert.equal(atBoundary.withdraws.length, 0);
      assert.equal(atBoundary.moves.length, 0);

      const slowPace = makeCreep(10, 11, { ttl: 18, carry: 4, move: 2 });
      runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, slowPace.creep);
      assert.equal(slowPace.withdraws.length, 0);
      assert.equal(slowPace.moves.length, 0);

      const noTtl = makeCreep(10, 11, { ttl: undefined, carry: 4, move: 4 });
      runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, noTtl.creep);
      assert.equal(noTtl.withdraws.length, 0);
      assert.equal(noTtl.moves.length, 0);

      const enoughTtl = makeCreep(10, 11, { ttl: 15, carry: 4, move: 4 });
      runMinHaul({ hub, to, dist: 4, resources: ["O"], fuel: 5000, spare: 5000 }, enoughTtl.creep);
      assert.equal(enoughTtl.withdraws.length, 1);
    });

    it("prioritizes minerals in resources order ahead of fuel energy and clamps to free/bank/deskFree", () => {
      const { hub, to, bank } = makeNodes({ O: 0, H: 120, GH: 500, energy: 10000 }, { energy: 0 });
      const near = makeCreep(10, 11, { carry: 4, move: 4 });
      runMinHaul({ hub, to, dist: 4, resources: ["O", "H", "GH"], fuel: 5000, spare: 5000 }, near.creep);
      assert.deepEqual(near.withdraws, [{ target: bank, resource: "H", amount: 120 }]);

      const clamped = makeNodes({ H: 500, energy: 10000 }, { energy: 299920 }, { termCap: 300000 });
      const near2 = makeCreep(10, 11, { carry: 4, move: 4 });
      runMinHaul(
        { hub: clamped.hub, to: clamped.to, dist: 4, resources: ["H"], fuel: 5000, spare: 5000 },
        near2.creep
      );
      assert.deepEqual(near2.withdraws, [{ target: clamped.bank, resource: "H", amount: 80 }]);

      const far = makeCreep(13, 10, { carry: 4, move: 4 });
      runMinHaul({ hub, to, dist: 4, resources: ["O", "H"], fuel: 5000, spare: 5000 }, far.creep);
      assert.equal(far.moves.length, 1);
      assert.equal(far.moves[0].target, bank);
      assert.equal(far.withdraws.length, 0);
    });

    it("skips resources when terminal is full and withdraws fuel energy clamped to spare with FUEL_LOAD floor", () => {
      const fullTerm = makeNodes({ H: 500, energy: 10000 }, { energy: 300000 }, { termCap: 300000 });
      const cFull = makeCreep(10, 11);
      runMinHaul(
        { hub: fullTerm.hub, to: fullTerm.to, dist: 4, resources: ["H"], fuel: 5000, spare: 5000 },
        cFull.creep
      );
      assert.equal(cFull.withdraws.length, 0);

      const needFuel = makeNodes({ energy: 10000 }, { energy: 4880 });
      const cClamped = makeCreep(10, 11, { carry: 4, move: 4 });
      runMinHaul(
        { hub: needFuel.hub, to: needFuel.to, dist: 4, resources: [], fuel: 5000, spare: 90 },
        cClamped.creep
      );
      assert.deepEqual(cClamped.withdraws, [{ target: needFuel.bank, resource: "energy", amount: 90 }]);

      const cLowSpare = makeCreep(10, 11, { carry: 4, move: 4 });
      runMinHaul(
        { hub: needFuel.hub, to: needFuel.to, dist: 4, resources: [], fuel: 5000, spare: 49 },
        cLowSpare.creep
      );
      assert.equal(cLowSpare.withdraws.length, 0);

      const almostFull = makeNodes({ energy: 10000 }, { energy: 4951 });
      const cLowMissing = makeCreep(10, 11, { carry: 4, move: 4 });
      runMinHaul(
        { hub: almostFull.hub, to: almostFull.to, dist: 4, resources: [], fuel: 5000, spare: 5000 },
        cLowMissing.creep
      );
      assert.equal(cLowMissing.withdraws.length, 0);

      const cFuelFar = makeCreep(13, 10, { carry: 4, move: 4 });
      runMinHaul(
        { hub: needFuel.hub, to: needFuel.to, dist: 4, resources: [], fuel: 5000, spare: 5000 },
        cFuelFar.creep
      );
      assert.equal(cFuelFar.moves.length, 1);
      assert.equal(cFuelFar.moves[0].target, needFuel.bank);
      assert.equal(cFuelFar.withdraws.length, 0);

      const cCappedByCarry = makeCreep(10, 11, { carry: 2, move: 2 });
      runMinHaul(
        { hub: needFuel.hub, to: needFuel.to, dist: 4, resources: [], fuel: 5000, spare: 500 },
        cCappedByCarry.creep
      );
      assert.deepEqual(cCappedByCarry.withdraws, [{ target: needFuel.bank, resource: "energy", amount: 100 }]);
    });
  });

  describe("OP_TYPES.minHaul registration", () => {
    it("registers minHaul as a creep op stationed at terminalNodeId with id minHaul:<terminalNodeId>", () => {
      const def = OP_TYPES.minHaul;
      assert.equal(def.actor, "creep");
      assert.notInclude(BODILESS, "minHaul");
      const inputs: any = {
        terminalNodeId: "term:W0N0",
        dist: 4,
        resources: ["O"],
        fuel: 5000,
        crew: {
          good: "crew",
          at: "term:W0N0",
          rate: 1,
          body: { work: 0, carry: 4, move: 4 },
          walk: 4,
          arrivalTtl: 1000,
          deliveryTicks: 28,
          spawnNodeId: "spawn1"
        }
      };
      assert.equal(def.id(inputs, ROOM), "minHaul:term:W0N0");
      assert.equal((def as any).station(inputs), "term:W0N0");

      const score = def.score(inputs);
      assert.equal(score.gives[0].good, "mineral");
      assert.equal(score.gives[0].at, "term:W0N0");
      assert.equal(score.gives[0].rate, (4 * 50) / (2 * 4));
    });

    it("clamps energy spare using Math.max(0, bankSpare(graph) - bankReserve(graph))", () => {
      const { hub, to, bank } = makeNodes({ energy: 1040 }, { energy: 0 });
      const graph: any = {
        roomName: ROOM,
        rooms: {
          [ROOM]: {
            rcl: 6,
            energyAvailable: 2000,
            energyCapacityAvailable: 2000
          }
        },
        spawnNode: hub,
        nodes: { [hub.id]: hub, [to.id]: to }
      };
      assert.equal(bankSpare(graph), 1040);
      assert.equal(bankReserve(graph), 1000);

      const inputs: any = {
        terminalNodeId: to.id,
        dist: 4,
        resources: [],
        fuel: 5000,
        crew: {
          good: "crew",
          at: to.id,
          rate: 1,
          body: { work: 0, carry: 4, move: 4 },
          walk: 4,
          arrivalTtl: 1000,
          deliveryTicks: 28,
          spawnNodeId: hub.id
        }
      };

      const blocked = makeCreep(10, 11);
      (OP_TYPES.minHaul as any).run({ graph, sacs: [], onStation: new Map() }, inputs, blocked.creep);
      assert.equal(blocked.withdraws.length, 0);

      bank.store = makeStore({ energy: 1080 }, 1000000);
      const allowed = makeCreep(10, 11);
      (OP_TYPES.minHaul as any).run({ graph, sacs: [], onStation: new Map() }, inputs, allowed.creep);
      assert.deepEqual(allowed.withdraws, [{ target: bank, resource: "energy", amount: 80 }]);
    });
  });
});
