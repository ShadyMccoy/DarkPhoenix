/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { runHauling } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, FIND_DROPPED_RESOURCES, FIND_MY_SPAWNS, FIND_MY_STRUCTURES, FIND_SOURCES, FIND_STRUCTURES, MOVE, OK, RESOURCE_ENERGY, STRUCTURE_LINK, STRUCTURE_SPAWN } =
  constants;

const savedGlobals: Record<string, any> = {};

function installGlobals(): void {
  const g = global as any;
  for (const key of [...Object.keys(constants), "Game", "Memory", "RoomPosition"]) {
    if (!(key in savedGlobals)) savedGlobals[key] = g[key];
  }
  Object.assign(g, constants);
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
    getRangeTo(t: any): number {
      const tx = t.pos ? t.pos.x : t.x;
      const ty = t.pos ? t.pos.y : t.y;
      return Math.max(Math.abs(this.x - tx), Math.abs(this.y - ty));
    }
    isNearTo(t: any): boolean {
      return this.getRangeTo(t) <= 1;
    }
  };
  g.Memory = {};
  g.Game = {
    time: 200,
    rooms: { W1N1: { controller: { level: 8 } } },
    creeps: {},
    map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] },
    cpu: { getUsed: () => 0 }
  };
}

function restoreGlobals(): void {
  const g = global as any;
  for (const [k, v] of Object.entries(savedGlobals)) {
    if (v === undefined) delete g[k];
    else g[k] = v;
  }
}

function makePos(x: number, y: number, roomName = "W1N1"): any {
  return new (global as any).RoomPosition(x, y, roomName);
}

function makePile(id: string, x: number, y: number, amount: number, roomName = "W1N1"): any {
  return { id, resourceType: RESOURCE_ENERGY, amount, pos: makePos(x, y, roomName) };
}

function makeLink(id: string, x: number, y: number, energy: number, roomName = "W1N1"): any {
  return {
    id,
    structureType: STRUCTURE_LINK,
    pos: makePos(x, y, roomName),
    isActive: () => true,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 800 - energy,
      getCapacity: () => 800
    }
  };
}

function makeCreep(opts: {
  x: number;
  y: number;
  energy?: number;
  ttl?: number;
  d?: boolean;
  roomLevel?: number;
}): {
  creep: any;
  pickups: any[];
  moves: any[];
  transfers: any[];
} {
  const pickups: any[] = [];
  const moves: any[] = [];
  const transfers: any[] = [];
  const energy = opts.energy ?? 0;
  const capacity = 200;
  const room: any = {
    name: "W1N1",
    controller: { level: opts.roomLevel ?? 8 },
    lookForAt: () => [],
    lookForAtArea: () => [],
    find: () => []
  };
  const pos = makePos(opts.x, opts.y, "W1N1");
  pos.findClosestByPath = () => null;
  const creep: any = {
    id: "c1",
    name: "h1",
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl ?? 1000,
    pos,
    room,
    memory: { job: "haul:src:r->relay:lk1", arrived: true, ...(opts.d !== undefined ? { d: opts.d } : {}) },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => capacity - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => capacity
    },
    getActiveBodyparts: (t: string) => (t === CARRY || t === MOVE ? 4 : 0),
    pickup: (target: any) => {
      pickups.push(target);
      return OK;
    },
    transfer: (target: any) => {
      transfers.push(target);
      return OK;
    },
    withdraw: () => OK,
    moveTo: (target: any) => {
      moves.push(target);
      return OK;
    },
    move: (dir: any) => {
      moves.push(dir);
      return OK;
    },
    suicide: () => OK
  };
  return { creep, pickups, moves, transfers };
}

describe("RELAY-SCAVENGE-R2", () => {
  before(() => installGlobals());
  after(() => restoreGlobals());
  beforeEach(() => {
    (global as any).Memory = {};
    (global as any).Game = {
      time: (global as any).Game.time + 1,
      gcl: { level: 1, progress: 0, progressTotal: 1000000 },
      rooms: { W1N1: { controller: { level: 8 } } },
      spawns: {},
      creeps: {},
      map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [], describeExits: () => ({}) },
      cpu: { getUsed: () => 0 }
    };
  });

  it("attaches piles within range 2 on relayNodes without inflating bufferedEnergy", () => {
    const spawn = {
      id: "sp1",
      name: "Spawn1",
      my: true,
      owner: { username: "me" },
      structureType: STRUCTURE_SPAWN,
      pos: makePos(25, 25),
      isActive: () => true,
      store: { [RESOURCE_ENERGY]: 300, getFreeCapacity: () => 0 }
    };
    const relayLink = makeLink("lk-relay", 5, 25, 120);
    const pR1 = makePile("p1", 6, 25, 300);
    const pR2 = makePile("p2", 7, 27, 150);
    const pR3 = makePile("p3", 8, 25, 500);
    const room: any = {
      name: "W1N1",
      controller: { id: "c1", my: true, level: 8, progress: 0, progressTotal: 0, pos: makePos(35, 25) },
      energyAvailable: 300,
      energyCapacityAvailable: 12900,
      findExitTo: () => -2,
      findPath: () => [],
      find: (type: number) => {
        if (type === FIND_MY_SPAWNS) return [spawn];
        if (type === FIND_MY_STRUCTURES) return [spawn, relayLink];
        if (type === FIND_STRUCTURES) return [spawn, relayLink];
        if (type === FIND_SOURCES) return [];
        if (type === FIND_DROPPED_RESOURCES) return [pR1, pR2, pR3];
        return [];
      },
      lookForAt: () => []
    };
    (global as any).Game.rooms = { W1N1: room };
    (global as any).Game.spawns = { Spawn1: spawn };
    const graph = buildNodeGraph(room, {});
    assert.lengthOf(graph.relayNodes, 1);
    const rn = graph.relayNodes[0];
    assert.equal(rn.bufferedEnergy, 120);
    assert.sameMembers(
      (rn.piles ?? []).map(p => p.id),
      ["p1", "p2"]
    );
  });

  it("RCL8 hauler scavenges biggest >= 20 pile within range 2 once and sets d=true", () => {
    const fromNode = { id: "src:r", kind: "source", room: "W2N1", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const link = makeLink("lk-relay", 5, 25, 200);
    const small = makePile("small", 5, 24, 19);
    const adj = makePile("adj", 6, 25, 180);
    const bigR2 = makePile("bigR2", 7, 25, 400);
    const tooFar = makePile("far", 8, 25, 999);
    const toNode = {
      id: "relay:lk-relay",
      kind: "relay",
      room: "W1N1",
      x: 5,
      y: 25,
      bufferedEnergy: 200,
      edges: {},
      link,
      piles: [small, adj, tooFar]
    } as WorldNode;

    const c = makeCreep({ x: 5, y: 24, energy: 0, ttl: 500, d: false, roomLevel: 8 });
    runHauling(fromNode, toNode, c.creep, 20, 40);
    assert.lengthOf(c.pickups, 1);
    assert.equal(c.pickups[0].id, "adj");
    assert.lengthOf(c.moves, 0);
    assert.isTrue(c.creep.memory.d);

    toNode.piles = [small, adj, bigR2, tooFar];
    const c2 = makeCreep({ x: 5, y: 24, energy: 0, ttl: 500, d: false, roomLevel: 8 });
    runHauling(fromNode, toNode, c2.creep, 20, 40);
    assert.lengthOf(c2.pickups, 0);
    assert.lengthOf(c2.moves, 1);
    assert.equal(c2.moves[0].id, "bigR2");
    assert.isFalse(c2.creep.memory.d);

    const cDeliver = makeCreep({ x: 5, y: 24, energy: 200, ttl: 500, d: true, roomLevel: 8 });
    runHauling(fromNode, toNode, cDeliver.creep, 20, 40);
    assert.lengthOf(cDeliver.transfers, 1);
    assert.lengthOf(cDeliver.pickups, 0);
    assert.lengthOf(cDeliver.moves, 0);

    toNode.piles = [small, adj];
    const cAdjDeliver = makeCreep({ x: 5, y: 24, energy: 200, ttl: 500, d: true, roomLevel: 8 });
    runHauling(fromNode, toNode, cAdjDeliver.creep, 20, 40);
    assert.lengthOf(cAdjDeliver.transfers, 1);
    assert.lengthOf(cAdjDeliver.pickups, 0);
    assert.lengthOf(cAdjDeliver.moves, 0);

    const cLast = makeCreep({ x: 5, y: 24, energy: 0, ttl: 15, d: false, roomLevel: 8 });
    runHauling(fromNode, toNode, cLast.creep, 20, 40);
    assert.lengthOf(cLast.pickups, 0);

    const cNoRt = makeCreep({ x: 5, y: 24, energy: 0, ttl: 35, d: false, roomLevel: 8 });
    runHauling(fromNode, toNode, cNoRt.creep, 20, 40);
    assert.lengthOf(cNoRt.pickups, 0);

    toNode.link = makeLink("lk-relay", 5, 25, 800);
    const cFull = makeCreep({ x: 5, y: 24, energy: 0, ttl: 500, d: false, roomLevel: 8 });
    runHauling(fromNode, toNode, cFull.creep, 20, 40);
    assert.lengthOf(cFull.pickups, 0);
    assert.lengthOf(cFull.moves, 1);
  });

  it("RCL7 hauler scavenges relay piles while RCL6 does NOT", () => {
    (global as any).Game.rooms = { W1N1: { controller: { level: 7 } } };
    const fromNode = { id: "src:r", kind: "source", room: "W2N1", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const link = makeLink("lk-relay", 5, 25, 200);
    const adj = makePile("adj", 6, 25, 300);
    const toNode = {
      id: "relay:lk-relay",
      kind: "relay",
      room: "W1N1",
      x: 5,
      y: 25,
      bufferedEnergy: 200,
      edges: {},
      link,
      piles: [adj]
    } as WorldNode;

    const c7 = makeCreep({ x: 5, y: 24, energy: 0, ttl: 500, d: false, roomLevel: 7 });
    runHauling(fromNode, toNode, c7.creep, 20, 40);
    assert.lengthOf(c7.pickups, 1);
    assert.equal(c7.pickups[0].id, "adj");
    assert.isTrue(c7.creep.memory.d);
    assert.lengthOf(c7.moves, 0);

    (global as any).Game.rooms = { W1N1: { controller: { level: 6 } } };
    const c6 = makeCreep({ x: 5, y: 24, energy: 0, ttl: 500, d: false, roomLevel: 6 });
    runHauling(fromNode, toNode, c6.creep, 20, 40);
    assert.lengthOf(c6.pickups, 0);
    assert.isFalse(c6.creep.memory.d);
    assert.lengthOf(c6.moves, 1);

    const cDeliver = makeCreep({ x: 5, y: 24, energy: 200, ttl: 500, d: true, roomLevel: 6 });
    runHauling(fromNode, toNode, cDeliver.creep, 20, 40);
    assert.lengthOf(cDeliver.transfers, 1);
    assert.lengthOf(cDeliver.pickups, 0);
    assert.lengthOf(cDeliver.moves, 1);
    assert.notEqual(cDeliver.moves[0].id, "adj");
  });
});
