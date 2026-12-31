import { assert } from "chai";
import { haulMineralOp, runMineralHauling } from "../../src/ops/defs/haulMineral";
import { loadedTripTicks } from "../../src/primitives";
import type { NodeEdge, NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";

Object.assign(global, require("@screeps/common/lib/constants"));

class FakeRoomPosition {
  x: number;
  y: number;
  roomName: string;
  constructor(x: number, y: number, roomName: string) {
    this.x = x;
    this.y = y;
    this.roomName = roomName;
  }
  getDirectionTo(target: number | { x: number; y: number }, y?: number): DirectionConstant {
    const tx = typeof target === "number" ? target : target.x;
    const ty = typeof target === "number" ? y! : target.y;
    const dx = Math.sign(tx - this.x);
    const dy = Math.sign(ty - this.y);
    if (dx === 0 && dy === -1) return TOP;
    if (dx === 1 && dy === -1) return TOP_RIGHT;
    if (dx === 1 && dy === 0) return RIGHT;
    if (dx === 1 && dy === 1) return BOTTOM_RIGHT;
    if (dx === 0 && dy === 1) return BOTTOM;
    if (dx === -1 && dy === 1) return BOTTOM_LEFT;
    if (dx === -1 && dy === 0) return LEFT;
    return TOP_LEFT;
  }
  getRangeTo(target: { x: number; y: number }): number {
    return Math.max(Math.abs(this.x - target.x), Math.abs(this.y - target.y));
  }
}

function withFakeEnv(levels: Record<string, number>, fn: () => void): void {
  const prevGame = (global as any).Game;
  const prevPos = (global as any).RoomPosition;
  const rooms: Record<string, any> = {};
  for (const [name, level] of Object.entries(levels)) {
    rooms[name] = { controller: { level } };
  }
  (global as any).Game = {
    time: 100,
    cpu: { getUsed: () => 1 },
    rooms,
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      findRoute: () => []
    }
  };
  (global as any).RoomPosition = FakeRoomPosition;
  try {
    fn();
  } finally {
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
    if (prevPos === undefined) delete (global as any).RoomPosition;
    else (global as any).RoomPosition = prevPos;
  }
}

function makeMineralGraph(opts: {
  edge?: NodeEdge;
  fromRoom?: string;
  toRoom?: string;
  storageEnergy?: number;
  withTerminal?: boolean;
}): NodeGraph {
  const fromRoom = opts.fromRoom ?? "W1N1";
  const toRoom = opts.toRoom ?? "W1N1";
  const toId = opts.withTerminal ? "terminal:t0" : "spawn:s0";
  const storage: any = {
    id: "st0",
    structureType: STRUCTURE_STORAGE,
    pos: new FakeRoomPosition(25, 25, toRoom),
    store: {
      [RESOURCE_ENERGY]: opts.storageEnergy ?? 50000,
      getFreeCapacity: () => 500000
    }
  };
  const terminal: any = {
    id: "t0",
    structureType: STRUCTURE_TERMINAL,
    pos: new FakeRoomPosition(26, 25, toRoom),
    store: {
      [RESOURCE_ENERGY]: 5000,
      getFreeCapacity: () => 200000
    }
  };
  const pile: any = {
    id: "mp0",
    amount: 500,
    resourceType: RESOURCE_HYDROGEN,
    pos: new FakeRoomPosition(37, 14, fromRoom)
  };
  const from: WorldNode = {
    id: "min:m0",
    kind: "mineral",
    room: fromRoom,
    x: 37,
    y: 13,
    spots: 3,
    edges: opts.edge ? { [toId]: opts.edge } : {},
    bufferedEnergy: 0,
    bufferedMineral: 500,
    mineralType: RESOURCE_HYDROGEN,
    mineralAmount: 50000,
    mineralPiles: [pile],
    stores: []
  } as unknown as WorldNode;
  const spawnNode: WorldNode = {
    id: "spawn:s0",
    kind: "spawn",
    room: toRoom,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: storage.store[RESOURCE_ENERGY],
    stores: [storage]
  } as unknown as WorldNode;
  const to: WorldNode = opts.withTerminal
    ? ({
        id: "terminal:t0",
        kind: "terminal",
        room: toRoom,
        x: 26,
        y: 25,
        spots: 8,
        edges: {},
        bufferedEnergy: 5000,
        stores: [terminal],
        terminal
      } as unknown as WorldNode)
    : spawnNode;
  return {
    tick: 100,
    roomName: toRoom,
    rooms: { [toRoom]: { rcl: 8, energyAvailable: 300, energyCapacityAvailable: 12900 } },
    nodes: { [from.id]: from, [spawnNode.id]: spawnNode, [to.id]: to },
    spawnNode,
    mineralNode: from,
    terminalNode: opts.withTerminal ? to : null
  } as unknown as NodeGraph;
}

function makeMineralHauler(opts: {
  room: string;
  x: number;
  y: number;
  ttl: number;
  ore: number;
  carry: number;
  move: number;
  d?: boolean;
  retired?: boolean;
}) {
  const pickups: any[] = [];
  const moves: any[] = [];
  let suicided = false;
  const cap = opts.carry * 50;
  const storeObj: Record<string, number> = opts.ore > 0 ? { [RESOURCE_HYDROGEN]: opts.ore } : {};
  const creep: any = {
    id: "mh1",
    name: "mh1",
    my: true,
    room: {
      name: opts.room,
      find: () => [],
      lookForAt: () => []
    },
    pos: new FakeRoomPosition(opts.x, opts.y, opts.room),
    ticksToLive: opts.ttl,
    fatigue: 0,
    memory: {
      job: "haulMineral:min:m0->spawn:s0",
      d: opts.d ?? false,
      ...(opts.retired ? { retired: true } : {})
    },
    store: {
      ...storeObj,
      getCapacity: () => cap,
      getUsedCapacity: () => opts.ore,
      getFreeCapacity: () => Math.max(0, cap - opts.ore)
    },
    getActiveBodyparts: (t: BodyPartConstant) => (t === CARRY ? opts.carry : t === MOVE ? opts.move : 0),
    pickup: (p: any) => {
      pickups.push(p);
      return OK;
    },
    withdraw: () => OK,
    transfer: () => OK,
    moveTo: (t: any) => {
      moves.push(t);
      return OK;
    },
    move: () => OK,
    suicide: () => {
      suicided = true;
      return OK;
    }
  };
  return { creep, pickups, moves, wasSuicided: () => suicided };
}

describe("haulMineral last-trip distance split and retirement safety", () => {
  it("retires empty at a swamped mineral when ttl covers averaged dist but not real loaded ticks", () => {
    withFakeEnv({ W1N1: 8 }, () => {
      // 20 steps + 5 swamps (+20 loaded ticks) => loaded = 40, haulDist avg = Math.ceil((40+20)/2) = 30.
      // planMineral passes dist = edge.dist + 1 = 31.
      const graph = makeMineralGraph({
        edge: { to: "terminal:t0", dist: 30, steps: 20 },
        withTerminal: true
      });
      const h = makeMineralHauler({ room: "W1N1", x: 37, y: 14, ttl: 35, ore: 0, carry: 10, move: 10 });
      const loadedTicks = loadedTripTicks(0, 10, 10, 40, false);
      assert.isBelow(35, loadedTicks);
      const inputs: OpOf<"haulMineral">["inputs"] = {
        spawnNodeId: "spawn:s0",
        supply: { good: "mineral", at: "min:m0", rate: 2 },
        toNodeId: "terminal:t0",
        dist: 31,
        fuel: 0,
        crew: { at: "min:m0", body: { work: 0, carry: 10, move: 10 }, rate: 1, walk: 20, arrivalTtl: 1480 }
      };
      haulMineralOp.run({ graph } as any, inputs, h.creep);
      assert.isTrue(Boolean(h.creep.memory.retired), "expected retirement when ttl=35 <= loadedTicks");
      assert.lengthOf(h.pickups, 0, "must not pick up ore it cannot deliver before dying");
    });
  });

  it("departs early when part-loaded and ttl falls below real loaded ticks on a swamped mineral route", () => {
    withFakeEnv({ W1N1: 8 }, () => {
      const graph = makeMineralGraph({
        edge: { to: "terminal:t0", dist: 30, steps: 20 },
        withTerminal: true
      });
      const h = makeMineralHauler({ room: "W1N1", x: 37, y: 14, ttl: 35, ore: 100, carry: 10, move: 10 });
      const inputs: OpOf<"haulMineral">["inputs"] = {
        spawnNodeId: "spawn:s0",
        supply: { good: "mineral", at: "min:m0", rate: 2 },
        toNodeId: "terminal:t0",
        dist: 31,
        fuel: 0,
        crew: { at: "min:m0", body: { work: 0, carry: 10, move: 10 }, rate: 1, walk: 20, arrivalTtl: 1480 }
      };
      haulMineralOp.run({ graph } as any, inputs, h.creep);
      assert.isTrue(Boolean(h.creep.memory.d), "expected early departure when ttl=35 <= loadedTicks");
      assert.lengthOf(h.pickups, 0);
    });
  });

  it("does not pick up ore on the first retiring tick even on a flat route (prevents stranded ore and skipped suicide)", () => {
    withFakeEnv({ W1N1: 7 }, () => {
      const graph = makeMineralGraph({
        edge: { to: "spawn:s0", dist: 15, steps: 15 },
        storageEnergy: 50000
      });
      const h = makeMineralHauler({ room: "W1N1", x: 37, y: 14, ttl: 10, ore: 0, carry: 10, move: 10 });
      runMineralHauling(graph.nodes["min:m0"], graph.nodes["spawn:s0"], h.creep, 16);
      assert.isTrue(Boolean(h.creep.memory.retired));
      assert.lengthOf(h.pickups, 0, "empty retiring hauler must not pick up ore it cannot carry home");
    });
  });

  it("asks the recycler to end a retired empty terminal hauler once already retired", () => {
    withFakeEnv({ W1N1: 8 }, () => {
      const graph = makeMineralGraph({
        edge: { to: "terminal:t0", dist: 15, steps: 15 },
        storageEnergy: 50000,
        withTerminal: true
      });
      const h = makeMineralHauler({
        room: "W1N1",
        x: 37,
        y: 14,
        ttl: 10,
        ore: 0,
        carry: 10,
        move: 10,
        retired: true
      });
      const inputs: OpOf<"haulMineral">["inputs"] = {
        spawnNodeId: "spawn:s0",
        supply: { good: "mineral", at: "min:m0", rate: 2 },
        toNodeId: "terminal:t0",
        dist: 16,
        fuel: 0,
        crew: { at: "min:m0", body: { work: 0, carry: 10, move: 10 }, rate: 1, walk: 15, arrivalTtl: 1485 }
      };
      haulMineralOp.run({ graph } as any, inputs, h.creep);
      assert.isTrue(Boolean(h.creep.memory.recycle), "expected retired empty terminal hauler to ask the recycler");
      assert.isFalse(h.wasSuicided(), "only the recycler calls suicide()");
      assert.lengthOf(h.pickups, 0);
    });
  });

  it("preserves flat-route behavior when edge.dist === edge.steps or edge is missing", () => {
    withFakeEnv({ W1N1: 8 }, () => {
      const flat = makeMineralGraph({ edge: { to: "terminal:t0", dist: 20, steps: 20 }, withTerminal: true });
      const h1 = makeMineralHauler({ room: "W1N1", x: 37, y: 14, ttl: 25, ore: 0, carry: 10, move: 10 });
      const inputs: OpOf<"haulMineral">["inputs"] = {
        spawnNodeId: "spawn:s0",
        supply: { good: "mineral", at: "min:m0", rate: 2 },
        toNodeId: "terminal:t0",
        dist: 21,
        fuel: 0,
        crew: { at: "min:m0", body: { work: 0, carry: 10, move: 10 }, rate: 1, walk: 20, arrivalTtl: 1480 }
      };
      haulMineralOp.run({ graph: flat } as any, inputs, h1.creep);
      assert.isUndefined(h1.creep.memory.retired);
      assert.lengthOf(h1.pickups, 1);

      const missing = makeMineralGraph({ withTerminal: true });
      const h2 = makeMineralHauler({ room: "W1N1", x: 37, y: 14, ttl: 25, ore: 0, carry: 10, move: 10 });
      haulMineralOp.run({ graph: missing } as any, inputs, h2.creep);
      assert.isUndefined(h2.creep.memory.retired);
      assert.lengthOf(h2.pickups, 1);
    });
  });
});
