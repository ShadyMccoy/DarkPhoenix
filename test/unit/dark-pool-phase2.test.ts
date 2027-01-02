/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import * as darkPool from "../../src/ops/darkPool";
import { buildNodeGraph } from "../../src/ops/nodes";
import { planDarkPool } from "../../src/ops/darkPool";

const GLOBALS: Record<string, any> = {
  ...C,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  LAB_BOOST_MINERAL: 30,
  LAB_BOOST_ENERGY: 20
};

function makeStore(data: Record<string, number>, cap = 300000): any {
  const store: Record<string, any> = { ...data };
  store.getUsedCapacity = (r?: string) =>
    r ? (typeof store[r] === "number" ? store[r] : 0) : Object.keys(data).reduce((s, k) => s + (store[k] || 0), 0);
  store.getFreeCapacity = () => Math.max(0, cap - store.getUsedCapacity());
  store.getCapacity = () => cap;
  return store;
}

function makeRoom(
  name: string,
  opts: {
    rcl?: number;
    terminal?: Record<string, number>;
    storage?: Record<string, number>;
    labs?: number;
    sendResult?: ScreepsReturnCode;
    sent?: [ResourceConstant, number, string][];
  } = {}
): { room: any; desk: any; storage: any; labs: any[] } {
  const rcl = opts.rcl ?? 6;
  const termData = { ...(opts.terminal ?? {}) };
  const storData = { ...(opts.storage ?? {}) };
  const desk: any = {
    id: `term:${name}`,
    structureType: C.STRUCTURE_TERMINAL,
    pos: { x: 26, y: 25, roomName: name },
    room: { name },
    cooldown: 0,
    isActive: () => true,
    store: makeStore(termData, 300000),
    send: (resource: ResourceConstant, amount: number, destination: string): ScreepsReturnCode => {
      const res = opts.sendResult ?? C.OK;
      if (res === C.OK) {
        opts.sent?.push([resource, amount, destination]);
        desk.store[resource] = (desk.store[resource] ?? 0) - amount;
        desk.cooldown = 10;
      }
      return res;
    }
  };
  const storage: any = {
    id: `stor:${name}`,
    structureType: C.STRUCTURE_STORAGE,
    pos: { x: 25, y: 24, roomName: name },
    room: { name },
    isActive: () => true,
    store: makeStore(storData, 1000000)
  };
  const spawn: any = {
    id: `spawn:${name}`,
    structureType: C.STRUCTURE_SPAWN,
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
      structureType: C.STRUCTURE_LAB,
      pos: { x, y, roomName: name },
      room: { name },
      isActive: () => true,
      store: makeStore({}, 5000)
    });
  }
  const src: any = {
    id: `src:${name}`,
    pos: { x: 10, y: 25, roomName: name },
    room: { name },
    energy: 3000,
    energyCapacity: 3000
  };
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
      if (type === C.FIND_SOURCES) return [src];
      if (type === C.FIND_MY_SPAWNS) return [spawn];
      if (type === C.FIND_STRUCTURES || type === C.FIND_MY_STRUCTURES) return structures;
      if (type === C.FIND_MY_CREEPS) return [];
      return [];
    },
    lookForAtArea: () => []
  };
  return { room, desk, storage, labs };
}

function makeHomeFromRoom(built: ReturnType<typeof makeRoom>, opts: { ops?: any[]; creeps?: any[]; rcl?: number; focus?: string } = {}): any {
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
    stores: [built.storage]
  };
  const labNode =
    built.labs.length > 0
      ? { id: `lab:${name}`, kind: "lab", room: name, x: 27, y: 25, spots: 8, edges: {}, labs: built.labs, terminal: built.desk }
      : null;
  const nodes: Record<string, any> = { [termNode.id]: termNode, [spawnNode.id]: spawnNode };
  if (labNode) nodes[labNode.id] = labNode;
  return {
    graph: {
      roomName: name,
      tick: 100,
      rooms: {
        [name]: {
          rcl: opts.rcl ?? built.room.controller.level,
          rclProgress: 0,
          rclProgressTotal: 100000,
          energyAvailable: 300,
          energyCapacityAvailable: built.room.energyCapacityAvailable,
          creeps: opts.creeps ?? []
        }
      },
      nodes,
      spawnNode,
      terminalNode: termNode,
      labNode,
      sourceNodes: [],
      controllerNode: null,
      openSites: [],
      raids: {},
      ...(opts.focus ? { focus: opts.focus } : {})
    },
    plan: { room: name, tick: 100, ops: opts.ops ?? [], expectedCpEt: 0 },
    idle: []
  };
}

function loadMain(): any {
  const g = globalThis as any;
  const prevCreep = g.Creep;
  const prevPos = g.RoomPosition;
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
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("../../src/ops/main");
  } finally {
    if (prevCreep === undefined) delete g.Creep;
    else g.Creep = prevCreep;
    if (prevPos === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevPos;
  }
}

describe("dark-pool-phase2: heap accessors, roomBudget wiring, energy-send lock, and raw reserve thresholds", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(GLOBALS)) setGlobal(k, v);
    if ((globalThis as any).RoomPosition === undefined) {
      setGlobal(
        "RoomPosition",
        class MockPos {
          public x: number;
          public y: number;
          public roomName: string;
          public constructor(x: number, y: number, roomName: string) {
            this.x = x;
            this.y = y;
            this.roomName = roomName;
          }
        }
      );
    }
    setGlobal("RawMemory", { get: () => "{}" });
    setGlobal("Memory", { opsRooms: {}, opsWorld: {} });
  });

  afterEach(() => {
    const dp = darkPool as any;
    if (typeof dp.setDarkPoolExternalBudgets === "function") dp.setDarkPoolExternalBudgets({});
    if (typeof dp.setDarkPoolResidualUses === "function") dp.setDarkPoolResidualUses({});
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("hosts dark-pool heap state accessors in src/ops/darkPool.ts and re-exports them from main.ts", () => {
    const dp = darkPool as any;
    const main = loadMain();
    assert.isFunction(dp.setDarkPoolExternalBudgets);
    assert.isFunction(dp.getDarkPoolExternalBudgets);
    assert.isFunction(dp.setDarkPoolResidualUses);
    assert.isFunction(dp.getDarkPoolResidualUses);
    assert.strictEqual(main.getDarkPoolExternalBudgets, dp.getDarkPoolExternalBudgets);
    assert.strictEqual(main.getDarkPoolResidualUses, dp.getDarkPoolResidualUses);

    dp.setDarkPoolExternalBudgets({ W1N0: 12345 });
    dp.setDarkPoolResidualUses({ W1N0: { H: [{ worth: 4, amount: 500 }] } });
    assert.equal(dp.getDarkPoolExternalBudgets().W1N0, 12345);
    assert.equal(main.getDarkPoolExternalBudgets().W1N0, 12345);
    assert.equal(dp.getDarkPoolResidualUses().W1N0.H[0].amount, 500);
    assert.equal(main.getDarkPoolResidualUses().W1N0.H[0].amount, 500);
  });

  it("wires roomBudget into nodes.ts marketFor only when market is active and ledger covers the room", () => {
    const dp = darkPool as any;
    const donor = makeRoom("W8N0", { rcl: 8, terminal: { energy: 50000 }, storage: { energy: 250000 }, labs: 3 });
    const growth = makeRoom("W9N0", { rcl: 6, terminal: { energy: 20000 }, storage: { energy: 200000 }, labs: 3 });
    let energyHist: any[] = [{ avgPrice: 100, volume: 100000 }];
    setGlobal("Game", {
      time: 10,
      cpu: { getUsed: () => 0 },
      gcl: { level: 2 },
      spawns: {},
      flags: {},
      rooms: { W8N0: donor.room, W9N0: growth.room },
      creeps: {},
      map: {
        describeExits: () => ({}),
        getWorldSize: () => 20,
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
        getRoomLinearDistance: (a: string, b: string) => Math.abs(Number(a[1]) - Number(b[1]))
      },
      market: {
        credits: 200_000,
        orders: {},
        getHistory: (r: string) => (r === "energy" ? energyHist : []),
        getAllOrders: () => [],
        calcTransactionCost: (amt: number) => Math.ceil(amt * 0.05)
      }
    });

    const coldGraph = buildNodeGraph(growth.room);
    assert.isUndefined((coldGraph.market as any).roomBudget, "cold tick without ledger preserves buyingRooms fallback");

    dp.setDarkPoolExternalBudgets({ W8N0: 0, W9N0: 200_000 });
    (globalThis as any).Game.time = 11;
    const noLedgerGraph = buildNodeGraph(growth.room);
    assert.isUndefined((noLedgerGraph.market as any).roomBudget, "missing ledger account preserves buyingRooms fallback");

    (globalThis as any).Memory.opsCredits = {
      treasury: 0,
      accounts: { W8N0: { balance: 0, floor: 500_000 }, W9N0: { balance: 200_000, floor: -500_000 } }
    };
    (globalThis as any).Game.time = 12;
    const growthGraph = buildNodeGraph(growth.room);
    const donorGraph = buildNodeGraph(donor.room);
    assert.equal((growthGraph.market as any).roomBudget, 200_000);
    assert.equal((donorGraph.market as any).roomBudget, 0, "0 roomBudget must be passed through, not dropped as falsy");

    energyHist = [];
    (globalThis as any).Game.time = 13;
    const noMarketGraph = buildNodeGraph(growth.room);
    assert.isUndefined((noMarketGraph.market as any).roomBudget, "inactive market omits roomBudget");
  });

  it("allows higher-surplus mineral/boost dark-pool sends past an executable energy send op while blocking competing energy sends", () => {
    const sent: [ResourceConstant, number, string][] = [];
    const donor = makeRoom("W0N0", {
      rcl: 8,
      terminal: { energy: 50000, GH: 3000 },
      storage: { energy: 250000 },
      sent
    });
    const growth = makeRoom("W1N0", {
      rcl: 6,
      terminal: { energy: 5000 },
      storage: { energy: 5000 },
      labs: 3
    });
    setGlobal("Game", {
      time: 50,
      cpu: { getUsed: () => 0 },
      rooms: { W0N0: donor.room, W1N0: growth.room },
      market: {
        credits: 200_000,
        orders: {},
        incomingTransactions: [],
        outgoingTransactions: [],
        getHistory: (r: string) => (r === "energy" ? [{ avgPrice: 100, volume: 100000 }] : []),
        getAllOrders: () => [],
        getOrderById: () => ({ id: "o1", price: 100, amount: 1000, type: C.ORDER_BUY }),
        calcTransactionCost: (amt: number, a: string, b: string) =>
          Math.ceil(amt * (1 - Math.exp(-Math.abs(Number(a[1]) - Number(b[1])) / 30)))
      },
      map: {
        getRoomLinearDistance: (a: string, b: string) => Math.abs(Number(a[1]) - Number(b[1]))
      }
    });
    const main = loadMain();
    const donorHome = makeHomeFromRoom(donor, {
      ops: [{ kind: "send", inputs: { terminalNodeId: "term:W0N0", toRoom: "W1N0", amount: 5000, cost: 200, range: 1 } }]
    });
    const growthHome = makeHomeFromRoom(growth, {
      creeps: [
        {
          name: "u1",
          spawning: false,
          memory: { job: "upgrade:ctrl:W1N0" },
          body: Array.from({ length: 12 }, () => ({ type: C.WORK, hits: 100 }))
        }
      ]
    });

    const donorState = main.buildRoomMineralState(donorHome);
    assert.isTrue(donorState.allowSend, "energy send op must not lock out higher-surplus mineral/boost dark-pool send");
    assert.equal(
      donorState.allowOnlyBoostSend,
      true,
      "energy send op must restrict dark-pool sends to boost compounds only"
    );

    const plans = main.runMineralSharing([donorHome, growthHome]);
    const ghSend = plans.find((s: any) => s.fromRoom === "W0N0" && s.resource === "GH");
    assert.isOk(ghSend, `expected GH send past energy send op, got ${JSON.stringify(plans)}`);

    const sellHome = makeHomeFromRoom(donor, {
      ops: [
        {
          kind: "sell",
          inputs: {
            terminalNodeId: "term:W0N0",
            orderId: "o1",
            resource: C.RESOURCE_ENERGY,
            price: 90,
            amount: 1000,
            leave: 0,
            shipEach: 0.05
          }
        }
      ]
    });
    assert.isFalse(main.buildRoomMineralState(sellHome).allowSend, "executable sell op must still lock terminal");

    const energyRes = planDarkPool(
      [
        {
          room: "W0N0",
          rcl: 8,
          terminalNodeId: "t0",
          terminalStore: { energy: 50000, X: 2000 },
          allowSend: true,
          allowOnlyBoostSend: true,
          account: { balance: 0, floor: 500_000 },
          uses: {}
        } as any,
        {
          room: "W1N0",
          rcl: 6,
          terminalNodeId: "t1",
          terminalStore: { energy: 5000 },
          account: { balance: 200_000, floor: -500_000 },
          uses: { energy: [{ worth: 2, amount: 20000 }], X: [{ worth: 5, amount: 500 }] }
        }
      ],
      { soldAt: 85, boughtAt: 140, liquidCredits: 200_000 }
    );
    assert.isEmpty(energyRes.sends, "allowOnlyBoostSend=true suppresses energy and raw mineral sends");
  });

  it("reserves already-held raw reactants across stock thresholds in addMissingRawReactantNeeds and huntBoostNeeds", () => {
    const main = loadMain();
    const roomA = makeRoom("W1N0", {
      rcl: 6,
      terminal: { energy: 15000, L: 1260 },
      storage: {},
      labs: 3
    });
    const roomB = makeRoom("W1N2", {
      rcl: 6,
      terminal: { energy: 15000, U: 2000, K: 2000, Z: 2000, H: 2000 },
      storage: {},
      labs: 3
    });
    setGlobal("Game", {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: { W1N0: roomA.room, W1N2: roomB.room },
      market: {
        credits: 100_000,
        orders: {},
        incomingTransactions: [],
        outgoingTransactions: [],
        getHistory: (r: string) => (r === "energy" ? [{ avgPrice: 100, volume: 100000 }] : []),
        getAllOrders: () => [],
        calcTransactionCost: (amt: number, a: string, b: string) =>
          Math.ceil(amt * (1 - Math.exp(-Math.abs(Number(a[1]) - Number(b[1])) / 30)))
      },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
        getRoomLinearDistance: (a: string, b: string) => Math.abs(Number(a[1]) - Number(b[1]))
      }
    });
    const homeA = makeHomeFromRoom(roomA, {
      creeps: [
        {
          name: "uA",
          spawning: false,
          memory: { job: "upgrade:ctrl:W1N0" },
          body: Array.from({ length: 12 }, () => ({ type: C.WORK, hits: 100 }))
        }
      ]
    });
    const stA = main.buildRoomMineralState(homeA, true, { U: 2000, K: 2000, Z: 2000, H: 2000, L: 500 });
    assert.isAtLeast(stA.ownReserve.L ?? 0, 360, "already-held raw leaf L must stay reserved across threshold");
    assert.isUndefined(stA.needs.L, "already-held raw leaf L must not become a spurious need");

    (globalThis as any).Memory.opsRooms = {
      W0N0: { seen: 100, guards: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 20, y: 10 }] }
    };
    (globalThis as any).Memory.opsWorld = {
      s1: { id: "s1", kind: "source", room: "W0N0", x: 10, y: 10, energyCapacity: 4000 },
      s2: { id: "s2", kind: "source", room: "W0N0", x: 15, y: 10, energyCapacity: 4000 },
      s3: { id: "s3", kind: "source", room: "W0N0", x: 20, y: 10, energyCapacity: 4000 }
    };
    const skRoom = makeRoom("W1N0", {
      rcl: 6,
      terminal: { energy: 15000, U: 1000, H: 100 },
      storage: {},
      labs: 3
    });
    (globalThis as any).Game.rooms.W1N0 = skRoom.room;
    const skHome = makeHomeFromRoom(skRoom);
    const skState = main.buildRoomMineralState(skHome, true, { H: 2000 });
    assert.isAtLeast(skState.ownReserve.U ?? 0, 100, "already-held raw U for SK hunt UH must stay reserved");
    assert.isUndefined(skState.needs.U, "already-held raw U for SK hunt UH must not become a spurious need");
  });

  it("caps raw mineral dark-pool settlement price to max(ask, usual) when live asks are absent", () => {
    const market = {
      credits: 100_000,
      usual: (r: string) => (r === "energy" ? 100 : r === "L" ? 20 : null),
      bids: () => [],
      asks: () => []
    };
    const res = planDarkPool(
      [
        {
          room: "W1N2",
          rcl: 6,
          terminalNodeId: "t1",
          terminalStore: { energy: 20000, L: 2000 },
          account: { balance: 16_667, floor: -500_000 },
          uses: {}
        },
        {
          room: "W1N0",
          rcl: 6,
          terminalNodeId: "t2",
          terminalStore: { energy: 20000 },
          account: { balance: 16_667, floor: -500_000 },
          uses: { L: [{ worth: 5, amount: 1000 }] }
        }
      ],
      { market, soldAt: 85, boughtAt: 140, liquidCredits: 100_000 }
    );
    assert.lengthOf(res.sends, 1);
    assert.equal(res.sends[0].resource, "L");
    assert.isAtMost(
      res.sends[0].unitPrice,
      40,
      `internal L price (${res.sends[0].unitPrice}) must stay near usual (20), not split 20x boost surplus`
    );
    assert.isAbove(
      res.accounts.W1N0.balance,
      -50_000,
      "receiver must not be drained into deep overdraft by one raw L transfer"
    );
  });

  it("caps non-focus peer climbing rooms at ceil(credits / climbingCount) in settleEmpireCredits", () => {
    const main = loadMain();
    const rA = makeRoom("W1N1", { rcl: 6, terminal: { energy: 15000 } });
    const rB = makeRoom("W2N2", { rcl: 6, terminal: { energy: 15000 } });
    const mem: any = {
      opsCredits: {
        treasury: 0,
        settledTick: 99,
        accounts: {
          W1N1: { balance: -100_000, floor: -500_000, target: 100_000, dripWeight: 1 },
          W2N2: { balance: 300_000, floor: -500_000, target: 100_000, dripWeight: 1 }
        }
      }
    };
    setGlobal("Memory", mem);
    setGlobal("Game", {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: rA.room, W2N2: rB.room },
      market: {
        credits: 200_000,
        incomingTransactions: [],
        outgoingTransactions: []
      }
    });
    const led = main.settleEmpireCredits([rA.room, rB.room], []);
    assert.equal(led.accounts.W2N2.ceiling, 100_000);
    assert.equal(led.accounts.W1N1.ceiling, 100_000);
    assert.equal(led.accounts.W2N2.balance, 100_000, "windfall above equal share must sweep out of W2N2");
    assert.equal(led.accounts.W1N1.balance, 100_000, "treasury must drip swept excess to peer climbing room W1N1");
    assert.equal(led.treasury, 0);
  });
});
