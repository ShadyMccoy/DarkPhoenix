/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  RoomDarkState,
  electRawMineralBuyers,
  getDarkPoolRawBuyers,
  planDarkPool,
  resetDarkPoolRawBuyers,
  setDarkPoolRawBuyers
} from "../../src/ops/darkPool";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

function makeRoom(room: string, term: Record<string, number>, opts: Partial<RoomDarkState> = {}): RoomDarkState {
  return {
    room,
    rcl: 6,
    terminalNodeId: `term:${room}`,
    terminalStore: { energy: 30000, ...term },
    terminalFree: 150000,
    terminalCooldown: 0,
    hasTerminal: true,
    allowSend: true,
    allowReceive: true,
    account: { balance: 200_000, floor: -500_000, target: 100_000 },
    ...opts
  };
}

describe("darkPool: BUY-U-EMPIRE Phase 1 raw transfer cap and single-buyer election", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
    resetDarkPoolRawBuyers();
  });

  afterEach(() => {
    resetDarkPoolRawBuyers();
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  describe("rawTransferCap sub-lot dust vs at/above minLot", () => {
    it("removes the (sender - receiver) / 2 cap when receiver holds sub-lot dust (< minLot) and sender has uses", () => {
      const sender = makeRoom("W2N2", { U: 302 }, { uses: { U: [{ worth: 4.87, amount: 1000 }] } });
      const receiver = makeRoom("W1N1", { U: 1 }, { uses: { U: [{ worth: 49.33, amount: 400 }] } });
      const res = planDarkPool([sender, receiver], { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(res.sends, 1);
      assert.equal(res.sends[0].fromRoom, "W2N2");
      assert.equal(res.sends[0].toRoom, "W1N1");
      assert.equal(res.sends[0].resource, "U");
      assert.equal(res.sends[0].amount, 302, "sub-lot receiver must receive full available 302 U instead of halving to 150");
    });

    it("preserves the (sender - receiver) / 2 equalization cap when receiverTotal >= minLot", () => {
      const sameTierSender = makeRoom("W2N2", { U: 500 }, { uses: { U: [{ worth: 20, amount: 250 }] } });
      const sameTierReceiver = makeRoom("W1N1", { U: 100 }, { uses: { U: [{ worth: 20, amount: 1000 }] } });
      const sameTier = planDarkPool([sameTierSender, sameTierReceiver], { soldAt: 85, boughtAt: 140 });
      assert.lengthOf(sameTier.sends, 1);
      assert.equal(
        sameTier.sends[0].amount,
        200,
        "at minLot (100), transfer must cap at floor((500 - 100) / 2) = 200 instead of sending all 250 surplus"
      );

      const crossTierSender = makeRoom("W2N2", { U: 500 }, { uses: { U: [{ worth: 4.87, amount: 1000 }] } });
      const crossTierReceiver = makeRoom("W1N1", { U: 100 }, { uses: { U: [{ worth: 49.33, amount: 1000 }] } });
      const crossTier = planDarkPool([crossTierSender, crossTierReceiver], { soldAt: 85, boughtAt: 140, minLot: 100 });
      assert.lengthOf(crossTier.sends, 1);
      assert.equal(
        crossTier.sends[0].amount,
        200,
        "even cross-tier, receiverTotal >= minLot (100) preserves midpoint equalization cap (200)"
      );
    });
  });

  describe("electRawMineralBuyers", () => {
    it("elects the single room with highest positive needWorth per raw mineral and ignores non-raw resources", () => {
      const res = electRawMineralBuyers([
        { room: "W2N0", needWorth: { U: 12, H: 5, UH: 99 } as any, hasActiveOrder: { U: true } },
        { room: "W1N1", needWorth: { U: 49, H: 0, energy: 50 } as any, hasActiveOrder: { U: true } },
        { room: "W1N2", needWorth: { U: 30, H: 8 }, hasActiveOrder: { U: false } }
      ]);
      assert.deepEqual(res.buyers, { H: "W1N2", U: "W1N1" });
      assert.deepEqual(res.displaced, [{ room: "W2N0", resource: "U" }]);
    });

    it("applies 1.2x hysteresis to keep an incumbent at 1.19x/1.20x and displace at 1.21x", () => {
      const keep119 = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 100 }, hasActiveOrder: { U: true } },
          { room: "W1N0", needWorth: { U: 119 }, hasActiveOrder: { U: true } }
        ],
        { U: "W1N1" }
      );
      assert.equal(keep119.buyers.U, "W1N1");
      assert.deepEqual(keep119.displaced, [{ room: "W1N0", resource: "U" }]);

      const keep120 = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 100 }, hasActiveOrder: { U: true } },
          { room: "W1N0", needWorth: { U: 120 }, hasActiveOrder: { U: true } }
        ],
        { U: "W1N1" }
      );
      assert.equal(keep120.buyers.U, "W1N1");
      assert.deepEqual(keep120.displaced, [{ room: "W1N0", resource: "U" }]);

      const displace121 = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 100 }, hasActiveOrder: { U: true } },
          { room: "W1N0", needWorth: { U: 121 }, hasActiveOrder: { U: true } }
        ],
        { U: "W1N1" }
      );
      assert.equal(displace121.buyers.U, "W1N0");
      assert.deepEqual(displace121.displaced, [{ room: "W1N1", resource: "U" }]);
    });

    it("immediately replaces an incumbent whose needWorth falls to <= 0 and breaks ties deterministically by room name", () => {
      const dropped = electRawMineralBuyers(
        [
          { room: "W1N1", needWorth: { U: 0 }, hasActiveOrder: { U: true } },
          { room: "W2N2", needWorth: { U: 1 } }
        ],
        { U: "W1N1" }
      );
      assert.equal(dropped.buyers.U, "W2N2");
      assert.deepEqual(dropped.displaced, [{ room: "W1N1", resource: "U" }]);

      const noneLeft = electRawMineralBuyers(
        [{ room: "W1N1", needWorth: { U: -5 }, hasActiveOrder: { U: true } }],
        { U: "W1N1" }
      );
      assert.deepEqual(noneLeft.buyers, {});
      assert.deepEqual(noneLeft.displaced, [{ room: "W1N1", resource: "U" }]);

      const tieA = electRawMineralBuyers([
        { room: "W2N2", needWorth: { U: 10 } },
        { room: "W1N0", needWorth: { U: 10 } }
      ]);
      const tieB = electRawMineralBuyers([
        { room: "W1N0", needWorth: { U: 10 } },
        { room: "W2N2", needWorth: { U: 10 } }
      ]);
      assert.equal(tieA.buyers.U, "W1N0");
      assert.equal(tieB.buyers.U, "W1N0");
    });

    it("reports displaced only for non-winning rooms with hasActiveOrder[r]", () => {
      const res = electRawMineralBuyers([
        { room: "W1N0", needWorth: { U: 50 }, hasActiveOrder: { U: true } },
        { room: "W1N1", needWorth: { U: 20 } },
        { room: "W2N0", needWorth: { U: 10 }, hasActiveOrder: { U: true } },
        { room: "W2N1", needWorth: {}, hasActiveOrder: { U: true } }
      ]);
      assert.equal(res.buyers.U, "W1N0");
      assert.deepEqual(res.displaced, [
        { room: "W2N0", resource: "U" },
        { room: "W2N1", resource: "U" }
      ]);
    });
  });

  describe("ephemeral heap registry for raw mineral buyers", () => {
    it("gets, sets (defensively copied), and resets without touching Memory", () => {
      assert.deepEqual(getDarkPoolRawBuyers(), {});
      const input = { U: "W1N1", H: "W2N0" };
      setDarkPoolRawBuyers(input);
      input.U = "W9N9";
      const read = getDarkPoolRawBuyers();
      assert.deepEqual(read, { U: "W1N1", H: "W2N0" });
      read.H = "W8N8";
      assert.deepEqual(getDarkPoolRawBuyers(), { U: "W1N1", H: "W2N0" });
      resetDarkPoolRawBuyers();
      assert.deepEqual(getDarkPoolRawBuyers(), {});
    });
  });
});

describe("main: BUY-U-EMPIRE Phase 2 runtime wiring", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  function makeStore(data: Record<string, number>, cap = 300000): any {
    const store: Record<string, any> = { ...data };
    store.getUsedCapacity = (r?: string) =>
      r ? (typeof store[r] === "number" ? store[r] : 0) : Object.keys(data).reduce((s, k) => s + (store[k] || 0), 0);
    store.getFreeCapacity = () => Math.max(0, cap - store.getUsedCapacity());
    store.getCapacity = () => cap;
    return store;
  }

  function makeRoomObj(
    name: string,
    opts: {
      rcl?: number;
      terminal?: Record<string, number>;
      storage?: Record<string, number>;
      labs?: number;
      sent?: [ResourceConstant, number, string][];
    } = {}
  ): any {
    const rcl = opts.rcl ?? 6;
    const desk: any = {
      id: `term:${name}`,
      structureType: constants.STRUCTURE_TERMINAL,
      pos: { x: 26, y: 25, roomName: name },
      room: { name },
      cooldown: 0,
      isActive: () => true,
      store: makeStore({ ...(opts.terminal ?? {}) }, 300000),
      send: (resource: ResourceConstant, amount: number, destination: string): ScreepsReturnCode => {
        opts.sent?.push([resource, amount, destination]);
        desk.store[resource] = (desk.store[resource] ?? 0) - amount;
        desk.cooldown = 10;
        return constants.OK;
      }
    };
    const storage: any = {
      id: `stor:${name}`,
      structureType: constants.STRUCTURE_STORAGE,
      pos: { x: 25, y: 24, roomName: name },
      room: { name },
      isActive: () => true,
      store: makeStore({ ...(opts.storage ?? {}) }, 1000000)
    };
    const spawn: any = {
      id: `spawn:${name}`,
      structureType: constants.STRUCTURE_SPAWN,
      name: `Spawn_${name}`,
      pos: { x: 25, y: 25, roomName: name },
      room: { name },
      isActive: () => true,
      spawning: null,
      store: makeStore({ energy: 300 }, 300)
    };
    const labs: any[] = [];
    const labCoords: [number, number][] = [
      [25, 23],
      [26, 23],
      [27, 23],
      [28, 24],
      [28, 25],
      [28, 26]
    ];
    for (let i = 0; i < (opts.labs ?? 0); i++) {
      const [x, y] = labCoords[i];
      labs.push({
        id: `lab:${name}:${i}`,
        structureType: constants.STRUCTURE_LAB,
        pos: { x, y, roomName: name },
        room: { name },
        isActive: () => true,
        store: makeStore({}, 5000)
      });
    }
    const ctrl: any = {
      id: `ctrl:${name}`,
      my: true,
      level: rcl,
      progress: 0,
      progressTotal: 100000,
      pos: { x: 25, y: 10, roomName: name },
      room: { name }
    };
    const structures = [spawn, storage, desk, ...labs];
    const terrain = { get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) };
    const room: any = {
      name,
      controller: ctrl,
      storage,
      terminal: desk,
      energyAvailable: 300,
      energyCapacityAvailable: rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : 2300,
      getTerrain: () => terrain,
      find: (type: number) => {
        if (type === constants.FIND_MY_SPAWNS) return [spawn];
        if (type === constants.FIND_STRUCTURES || type === constants.FIND_MY_STRUCTURES) return structures;
        if (type === constants.FIND_MY_CREEPS) return [];
        return [];
      },
      lookForAtArea: () => []
    };
    return { room, desk, storage, labs, spawn };
  }

  function makePlannedHome(built: any, ops: any[] = []): any {
    const name = built.room.name;
    const termNode = {
      id: `term:${name}`,
      kind: "terminal",
      room: name,
      x: 26,
      y: 25,
      spots: 8,
      edges: {},
      bufferedEnergy: built.desk.store.energy ?? 0,
      terminal: built.desk
    };
    const spawnNode = {
      id: `spawn:${name}`,
      kind: "spawn",
      room: name,
      x: 25,
      y: 25,
      spots: 8,
      edges: {},
      bufferedEnergy: built.storage.store.energy ?? 0,
      stores: [built.storage],
      spawns: [built.spawn]
    };
    const labNode =
      built.labs.length > 0
        ? {
            id: `lab:${name}`,
            kind: "lab",
            room: name,
            x: 27,
            y: 25,
            spots: 8,
            edges: {},
            labs: built.labs,
            terminal: built.desk
          }
        : null;
    const nodes: Record<string, any> = { [termNode.id]: termNode, [spawnNode.id]: spawnNode };
    if (labNode) nodes[labNode.id] = labNode;
    return {
      room: built.room,
      placement: null,
      graph: {
        roomName: name,
        tick: 100,
        rooms: {
          [name]: {
            rcl: built.room.controller.level,
            rclProgress: 0,
            rclProgressTotal: 100000,
            energyAvailable: 300,
            energyCapacityAvailable: built.room.energyCapacityAvailable,
            creeps: []
          }
        },
        nodes,
        spawnNode,
        terminalNode: termNode,
        labNode,
        sourceNodes: [],
        relayNodes: [],
        damagedRoads: [],
        controllerNode: null,
        openSites: [],
        raids: {}
      },
      plan: { room: name, tick: 100, ops, expectedCpEt: 0 },
      idle: []
    };
  }

  function loadMain(): any {
    const g = globalThis as any;
    if (g.Creep === undefined) {
      g.Creep = class MockCreep {
        public move() {
          return 0;
        }
        public moveTo() {
          return 0;
        }
      };
    }
    if (g.RoomPosition === undefined) {
      g.RoomPosition = class MockPos {
        public x: number;
        public y: number;
        public roomName: string;
        public constructor(x: number, y: number, roomName: string) {
          this.x = x;
          this.y = y;
          this.roomName = roomName;
        }
      };
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("../../src/ops/main");
  }

  function makeBidOp(room: string, resource: string, amount: number, price: number): any {
    return {
      id: `bid:${room}:${resource}`,
      kind: "bid",
      room,
      priority: 50,
      replaceLead: 0,
      target: 1,
      body: { work: 0, carry: 0, move: 0 },
      inputs: { terminalNodeId: `term:${room}`, resource, amount, price, rate: amount / 25, planned: 100 },
      score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0 }
    };
  }

  function makeBuyOp(room: string, resource: string, amount: number, orderId: string): any {
    return {
      id: `buy:${room}:${resource}`,
      kind: "buy",
      room,
      priority: 60,
      replaceLead: 0,
      target: 1,
      body: { work: 0, carry: 0, move: 0 },
      inputs: { terminalNodeId: `term:${room}`, resource, amount, orderId, shipEach: 0, price: 10 },
      score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0 }
    };
  }

  function setupMarketAndGame(
    rooms: Record<string, any>,
    orders: Record<string, any> = {},
    spies?: { cancelled?: string[]; created?: any[]; dealt?: any[] }
  ): void {
    setGlobal("Game", {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms,
      creeps: {},
      spawns: {},
      market: {
        credits: 500_000,
        orders,
        incomingTransactions: [],
        outgoingTransactions: [],
        getHistory: (r: string) =>
          r === "energy"
            ? [{ avgPrice: 100, volume: 100000 }]
            : r === "U"
            ? [{ avgPrice: 20, volume: 100000 }]
            : [],
        getAllOrders: () => [],
        getOrderById: (id: string) => ({
          id,
          type: constants.ORDER_SELL,
          resourceType: "U",
          amount: 1000,
          remainingAmount: 1000,
          price: 10,
          roomName: "W10N10"
        }),
        cancelOrder: (id: string) => {
          spies?.cancelled?.push(id);
          if (orders[id]) orders[id].active = false;
          return constants.OK;
        },
        createOrder: (params: any) => {
          spies?.created?.push(params);
          return constants.OK;
        },
        deal: (orderId: string, amount: number, roomName?: string) => {
          spies?.dealt?.push({ orderId, amount, roomName });
          return constants.OK;
        },
        calcTransactionCost: (amt: number, a: string, b: string) => {
          const ax = Number(a.match(/W(\d+)/)?.[1] ?? 0);
          const bx = Number(b.match(/W(\d+)/)?.[1] ?? 0);
          return Math.ceil(amt * (1 - Math.exp(-Math.abs(ax - bx) / 30)));
        }
      },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
        getRoomLinearDistance: (a: string, b: string) =>
          Math.abs(Number(a.match(/W(\d+)/)?.[1] ?? 0) - Number(b.match(/W(\d+)/)?.[1] ?? 0))
      }
    });
    setGlobal("Memory", { opsRooms: {}, opsWorld: {} });
  }

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
    setGlobal("TERRAIN_MASK_WALL", 1);
    setGlobal("TERRAIN_MASK_SWAMP", 2);
    setGlobal("LAB_BOOST_MINERAL", 30);
    setGlobal("LAB_BOOST_ENERGY", 20);
    resetDarkPoolRawBuyers();
  });

  afterEach(() => {
    resetDarkPoolRawBuyers();
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("does not lock terminalStore[U] into ownReserve for bid:U while keeping needs.U intact", () => {
    const main = loadMain();
    const withLabs = makeRoomObj("W2N2", { rcl: 6, terminal: { energy: 20000, U: 302 }, labs: 3 });
    const noLabs = makeRoomObj("W2N3", { rcl: 6, terminal: { energy: 20000, U: 302 }, labs: 0 });
    setupMarketAndGame({ W2N2: withLabs.room, W2N3: noLabs.room });

    const stWithLabs = main.buildRoomMineralState(
      makePlannedHome(withLabs, [makeBidOp("W2N2", "U", 500, 60)]),
      true,
      {}
    );
    assert.isAbove(stWithLabs.needs.U ?? 0, 0, "bid:U must still emit needs.U");
    assert.equal(stWithLabs.ownReserve.U ?? 0, 0, "bid:U must not lock held terminal U into ownReserve (active labs)");

    const stNoLabs = main.buildRoomMineralState(
      makePlannedHome(noLabs, [makeBidOp("W2N3", "U", 500, 60)]),
      true,
      {}
    );
    assert.isAbove(stNoLabs.needs.U ?? 0, 0, "bid:U must still emit needs.U without active labs");
    assert.equal(stNoLabs.ownReserve.U ?? 0, 0, "bid:U must not lock held terminal U into ownReserve (no labs)");
  });

  it("protects >=half-target UH for unsatisfied skNeed and non-pooling sub-dose UH2O while keeping 1-way stranded pooling", () => {
    const main = loadMain();
    const sentA: [ResourceConstant, number, string][] = [];
    const sentB: [ResourceConstant, number, string][] = [];
    const w1n1 = makeRoomObj("W1N1", {
      rcl: 6,
      terminal: { energy: 30000, UH: 460, UH2O: 35 },
      labs: 3,
      sent: sentA
    });
    const w1n0 = makeRoomObj("W1N0", {
      rcl: 6,
      terminal: { energy: 30000 },
      labs: 3,
      sent: sentB
    });
    setupMarketAndGame({ W1N1: w1n1.room, W1N0: w1n0.room });
    (globalThis as any).Memory.opsRooms = {
      W0N1: { seen: 100, guards: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 20, y: 10 }] }
    };
    (globalThis as any).Memory.opsWorld = {
      s1: { id: "s1", kind: "source", room: "W0N1", x: 10, y: 10, energyCapacity: 4000 },
      s2: { id: "s2", kind: "source", room: "W0N1", x: 15, y: 10, energyCapacity: 4000 },
      s3: { id: "s3", kind: "source", room: "W0N1", x: 20, y: 10, energyCapacity: 4000 }
    };
    const st1 = main.buildRoomMineralState(makePlannedHome(w1n1), true, {});
    assert.isAtLeast(st1.ownReserve.UH ?? 0, 460, "460 UH (>= half 900 target) must stay reserved for unsatisfied skNeed");
    assert.equal(st1.ownReserve.UH2O ?? 0, 0, "sub-dose 35 UH2O stays unreserved in buildRoomMineralState for pooling eligibility");

    const sentAlone: [ResourceConstant, number, string][] = [];
    const sentRecv: [ResourceConstant, number, string][] = [];
    const soloSub = makeRoomObj("W1N1", {
      rcl: 6,
      terminal: { energy: 30000, UH2O: 120 },
      labs: 3,
      sent: sentAlone
    });
    const recvOnly = makeRoomObj("W1N0", {
      rcl: 6,
      terminal: { energy: 30000 },
      labs: 3,
      sent: sentRecv
    });
    setupMarketAndGame({ W1N1: soloSub.room, W1N0: recvOnly.room });
    (globalThis as any).Memory.opsRooms = {
      W0N1: { seen: 100, guards: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 20, y: 10 }] },
      W0N0: { seen: 100, guards: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 20, y: 10 }] }
    };
    (globalThis as any).Memory.opsWorld = {
      s1: { id: "s1", kind: "source", room: "W0N1", x: 10, y: 10, energyCapacity: 4000 },
      s2: { id: "s2", kind: "source", room: "W0N1", x: 15, y: 10, energyCapacity: 4000 },
      s3: { id: "s3", kind: "source", room: "W0N1", x: 20, y: 10, energyCapacity: 4000 },
      t1: { id: "t1", kind: "source", room: "W0N0", x: 10, y: 10, energyCapacity: 4000 },
      t2: { id: "t2", kind: "source", room: "W0N0", x: 15, y: 10, energyCapacity: 4000 },
      t3: { id: "t3", kind: "source", room: "W0N0", x: 20, y: 10, energyCapacity: 4000 }
    };
    main.runMineralSharing([
      makePlannedHome(soloSub, [makeBidOp("W1N1", "UH2O", 300, 100)]),
      makePlannedHome(recvOnly, [makeBidOp("W1N0", "UH2O", 600, 5000)])
    ]);
    assert.isEmpty(
      sentAlone.filter(([res]) => res === "UH2O"),
      "non-pooling room with positive UH2O need must keep its sub-dose UH2O"
    );

    const sentPoolA: [ResourceConstant, number, string][] = [];
    const sentPoolB: [ResourceConstant, number, string][] = [];
    const poolDonor = makeRoomObj("W1N1", {
      rcl: 6,
      terminal: { energy: 30000, UH2O: 200 },
      labs: 3,
      sent: sentPoolA
    });
    const poolKeep = makeRoomObj("W1N0", {
      rcl: 6,
      terminal: { energy: 30000, UH2O: 250 },
      labs: 3,
      sent: sentPoolB
    });
    setupMarketAndGame({ W1N1: poolDonor.room, W1N0: poolKeep.room });
    (globalThis as any).Memory.opsRooms = {
      W0N1: { seen: 100, guards: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 20, y: 10 }] },
      W0N0: { seen: 100, guards: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 20, y: 10 }] }
    };
    (globalThis as any).Memory.opsWorld = {
      s1: { id: "s1", kind: "source", room: "W0N1", x: 10, y: 10, energyCapacity: 4000 },
      s2: { id: "s2", kind: "source", room: "W0N1", x: 15, y: 10, energyCapacity: 4000 },
      s3: { id: "s3", kind: "source", room: "W0N1", x: 20, y: 10, energyCapacity: 4000 },
      t1: { id: "t1", kind: "source", room: "W0N0", x: 10, y: 10, energyCapacity: 4000 },
      t2: { id: "t2", kind: "source", room: "W0N0", x: 15, y: 10, energyCapacity: 4000 },
      t3: { id: "t3", kind: "source", room: "W0N0", x: 20, y: 10, energyCapacity: 4000 }
    };
    main.runMineralSharing([makePlannedHome(poolDonor), makePlannedHome(poolKeep)]);
    assert.isNotEmpty(
      sentPoolA.filter(([res, , to]) => res === "UH2O" && to === "W1N0"),
      "strandedSubDoseSenders must still allow 1-way UH2O pooling into the larger holder"
    );
  });

  it("elects one empire raw buyer, cancels displaced orders, gates runHomes termOps, and resets for single-room empires", () => {
    const main = loadMain();
    const cancelled: string[] = [];
    const created: any[] = [];
    const dealt: any[] = [];
    const orders: Record<string, any> = {
      ordW1N0: { id: "ordW1N0", type: constants.ORDER_BUY, resourceType: "U", roomName: "W1N0", remainingAmount: 500, active: true, price: 60 },
      ordW1N1: { id: "ordW1N1", type: constants.ORDER_BUY, resourceType: "U", roomName: "W1N1", remainingAmount: 500, active: true, price: 60 },
      ordNonRaw: { id: "ordNonRaw", type: constants.ORDER_BUY, resourceType: "UH", roomName: "W1N0", remainingAmount: 300, active: true, price: 80 }
    };
    const w1n0 = makeRoomObj("W1N0", { rcl: 6, terminal: { energy: 30000 }, labs: 3 });
    const w1n1 = makeRoomObj("W1N1", { rcl: 6, terminal: { energy: 30000 }, labs: 3 });
    setupMarketAndGame({ W1N0: w1n0.room, W1N1: w1n1.room }, orders, { cancelled, created, dealt });

    const h0 = makePlannedHome(w1n0, [
      makeBidOp("W1N0", "U", 500, 10),
      makeBuyOp("W1N0", "U", 500, "sellU")
    ]);
    const h1 = makePlannedHome(w1n1, [
      makeBidOp("W1N1", "U", 500, 60),
      makeBuyOp("W1N1", "U", 500, "sellU")
    ]);

    main.runMineralSharing([h0, h1]);
    assert.deepEqual(getDarkPoolRawBuyers(), { U: "W1N1" });
    assert.deepEqual(cancelled, ["ordW1N0"]);
    assert.equal(orders.ordNonRaw.active, true, "non-raw UH buy order must not be cancelled");

    delete orders.ordW1N0;
    delete orders.ordW1N1;
    main.runHomes([h0, h1]);
    assert.deepEqual(created.map(o => o.roomName), ["W1N1"]);
    assert.deepEqual(dealt.map(d => d.roomName), ["W1N1"]);

    created.length = 0;
    dealt.length = 0;
    main.runMineralSharing([h0]);
    assert.deepEqual(getDarkPoolRawBuyers(), {});
    main.runHomes([h0]);
    assert.deepEqual(created.map(o => o.roomName), ["W1N0"]);
    assert.deepEqual(dealt.map(d => d.roomName), ["W1N0"]);
  });
});
