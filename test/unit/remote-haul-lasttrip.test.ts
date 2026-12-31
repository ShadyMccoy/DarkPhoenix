import { assert } from "chai";
import { haulRun } from "../../src/ops/defs/haul";
import { loadedTripTicks } from "../../src/primitives";
import type { NodeEdge, NodeGraph, WorldNode } from "../../src/ops/types";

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
  findClosestByPath<T extends { pos: FakeRoomPosition }>(items: T[]): T | null {
    return items[0] ?? null;
  }
}

function withFakeEnv(fn: () => void): void {
  const prevGame = (global as any).Game;
  const prevPos = (global as any).RoomPosition;
  (global as any).Game = {
    time: 100,
    cpu: { getUsed: () => 1 },
    rooms: {},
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

function makeGraph(edge?: NodeEdge): NodeGraph {
  const from: WorldNode = {
    id: "src:s0",
    kind: "source",
    room: "W5S25",
    x: 38,
    y: 14,
    spots: 3,
    edges: edge ? { "ctrl:c0": edge } : {},
    bufferedEnergy: 2000,
    piles: [
      {
        id: "p0",
        amount: 2000,
        resourceType: RESOURCE_ENERGY,
        pos: new FakeRoomPosition(38, 15, "W5S25")
      } as any
    ]
  } as unknown as WorldNode;
  const to: WorldNode = {
    id: "ctrl:c0",
    kind: "controller",
    room: "W7S25",
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    piles: []
  } as unknown as WorldNode;
  return {
    tick: 100,
    roomName: "W7S25",
    nodes: { [from.id]: from, [to.id]: to },
    sourceNodes: [from],
    controllerNodes: [to],
    controllerNode: to,
    spawnNode: null,
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    labNode: null,
    banks: [],
    terminalTargets: [],
    rooms: { W7S25: { rcl: 7, controllerId: "c0", energyAvailable: 0, energyCapacityAvailable: 0 } },
    roadPositions: new Set(),
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    openSites: [],
    miningRoomOf: {},
    raids: {},
    safe: false,
    cores: {},
    hostiles: {},
    dens: {},
    towers: [],
    unseen: []
  } as unknown as NodeGraph;
}

function makeHauler(opts: {
  room: string;
  x: number;
  y: number;
  ttl: number;
  energy: number;
  carry: number;
  move: number;
  d?: boolean;
}) {
  const pickups: any[] = [];
  const moves: any[] = [];
  const cap = opts.carry * 50;
  const creep: any = {
    id: "h1",
    name: "h1",
    my: true,
    room: {
      name: opts.room,
      find: () => [],
      lookForAt: () => [],
      lookForAtArea: () => []
    },
    pos: new FakeRoomPosition(opts.x, opts.y, opts.room),
    ticksToLive: opts.ttl,
    fatigue: 0,
    memory: { job: "haul:src:s0->ctrl:c0", d: opts.d ?? false },
    store: {
      [RESOURCE_ENERGY]: opts.energy,
      getCapacity: () => cap,
      getFreeCapacity: () => Math.max(0, cap - opts.energy)
    },
    getActiveBodyparts: (t: BodyPartConstant) => (t === CARRY ? opts.carry : t === MOVE ? opts.move : 0),
    pickup: (p: any) => {
      pickups.push(p);
      return OK;
    },
    moveTo: (t: any) => {
      moves.push(t);
      return OK;
    },
    move: () => OK,
    transfer: () => OK,
    withdraw: () => OK,
    drop: () => OK,
    suicide: () => OK
  };
  return { creep, pickups, moves };
}

describe("remote haul last-trip and round-trip distance split", () => {
  it("retires empty at a swamped remote source when ttl covers average dist but not real loaded ticks", () => {
    withFakeEnv(() => {
      // 117 steps + 3 swamps (4 extra ticks each) => raw loaded 129, haulDist avg = Math.ceil((129+117)/2) = 123.
      const graph = makeGraph({ to: "ctrl:c0", dist: 123, steps: 117 });
      const h = makeHauler({ room: "W5S25", x: 38, y: 15, ttl: 126, energy: 0, carry: 21, move: 21 });
      haulRun(graph, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 123 }, h.creep, false, 0);
      assert.isTrue(Boolean(h.creep.memory.retired), "expected retirement when ttl=126 <= loaded=130");
      assert.lengthOf(h.pickups, 0, "must not load energy it cannot carry home across swamps");
    });
  });

  it("uses edge.steps for empty return leg on swamped unroaded routes instead of overstating empty walk", () => {
    withFakeEnv(() => {
      // loaded = 2*123 - 117 = 129 (loadedTicks = 130), empty = 117 - 1 = 116 => roundTrip = 246.
      const graph = makeGraph({ to: "ctrl:c0", dist: 123, steps: 117 });
      const h = makeHauler({ room: "W7S25", x: 25, y: 11, ttl: 245, energy: 0, carry: 21, move: 21 });
      haulRun(graph, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 123 }, h.creep, false, 0);
      assert.isTrue(Boolean(h.creep.memory.retired), "expected retirement when ttl=245 <= roundTrip=246");
    });
  });

  it("departs early when already part-loaded and ttl falls below real loaded ticks on a swamped route", () => {
    withFakeEnv(() => {
      const graph = makeGraph({ to: "ctrl:c0", dist: 123, steps: 117 });
      const h = makeHauler({ room: "W5S25", x: 38, y: 15, ttl: 128, energy: 500, carry: 21, move: 21 });
      haulRun(graph, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 123 }, h.creep, false, 0);
      assert.isTrue(Boolean(h.creep.memory.d), "expected early departure with partial load when ttl=128 <= loaded=130");
      assert.lengthOf(h.pickups, 0);
    });
  });

  it("accounts for unpaved gap ticks on partially paved roadHaul corridors", () => {
    withFakeEnv(() => {
      // 100 steps, 10 unpaved plain tiles => loaded = 110, haulDist avg = 105.
      const graph = makeGraph({ to: "ctrl:c0", dist: 105, steps: 100, roaded: true });
      const baseLoaded = loadedTripTicks(0, 6, 3, 100, true);
      const h = makeHauler({ room: "W5S25", x: 38, y: 15, ttl: baseLoaded + 5, energy: 0, carry: 6, move: 3 });
      haulRun(graph, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 105 }, h.creep, true, 100);
      assert.isTrue(
        Boolean(h.creep.memory.retired),
        `expected retirement when ttl=${baseLoaded + 5} <= ${baseLoaded + 10}`
      );
      assert.lengthOf(h.pickups, 0);
    });
  });

  it("preserves existing behavior when edge has no swamps (edge.dist === edge.steps) or is missing", () => {
    withFakeEnv(() => {
      const flat = makeGraph({ to: "ctrl:c0", dist: 100, steps: 100 });
      const h1 = makeHauler({ room: "W5S25", x: 38, y: 15, ttl: 102, energy: 0, carry: 10, move: 10 });
      haulRun(flat, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 100 }, h1.creep, false, 0);
      assert.isUndefined(h1.creep.memory.retired);
      assert.lengthOf(h1.pickups, 1);

      const missing = makeGraph(undefined);
      const h2 = makeHauler({ room: "W5S25", x: 38, y: 15, ttl: 102, energy: 0, carry: 10, move: 10 });
      haulRun(missing, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 100 }, h2.creep, false, 0);
      assert.isUndefined(h2.creep.memory.retired);
      assert.lengthOf(h2.pickups, 1);
    });
  });

  it("preserves storeExcess added on top of edge.dist", () => {
    withFakeEnv(() => {
      // edge.dist=123, edge.steps=117 => loadedEdge=129; i.dist=128 => excess=5 => loadedSteps=133 => loadedTicks=135.
      const graph = makeGraph({ to: "ctrl:c0", dist: 123, steps: 117 });
      const h = makeHauler({ room: "W5S25", x: 38, y: 15, ttl: 133, energy: 0, carry: 21, move: 21 });
      haulRun(graph, { supply: { at: "src:s0" }, toNodeId: "ctrl:c0", dist: 128 }, h.creep, false, 0);
      assert.isTrue(Boolean(h.creep.memory.retired));
      assert.lengthOf(h.pickups, 0);
    });
  });
});
