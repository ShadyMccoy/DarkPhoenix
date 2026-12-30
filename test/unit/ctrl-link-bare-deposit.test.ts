/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { noteIncomingLinkShot, runHauling } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, OK, RESOURCE_ENERGY, STRUCTURE_CONTAINER, STRUCTURE_LINK } = constants;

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
    time: 500,
    rooms: { W1N1: { controller: { level: 7 } } },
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

function makeLink(id: string, x: number, y: number, energy: number, cooldown = 0): any {
  return {
    id,
    structureType: STRUCTURE_LINK,
    pos: makePos(x, y),
    cooldown,
    isActive: () => true,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 800 - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => 800
    }
  };
}

function makeContainer(id: string, x: number, y: number, energy: number): any {
  return {
    id,
    structureType: STRUCTURE_CONTAINER,
    pos: makePos(x, y),
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 2000 - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => 2000
    }
  };
}

function makeCreep(opts: { x: number; y: number; energy: number; capacity?: number; job?: string }): {
  creep: any;
  transfers: any[];
  drops: number[];
  moves: any[];
} {
  const transfers: any[] = [];
  const drops: number[] = [];
  const moves: any[] = [];
  const capacity = opts.capacity ?? 700;
  const pos = makePos(opts.x, opts.y);
  pos.findClosestByPath = () => null;
  const room: any = {
    name: "W1N1",
    controller: { level: 7 },
    lookForAt: () => [],
    lookForAtArea: () => [],
    find: () => []
  };
  const creep: any = {
    id: "c1",
    name: "h1",
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: 1000,
    pos,
    room,
    memory: { job: opts.job ?? "haul:src:k0->ctrl:c0", arrived: true, d: true },
    store: {
      [RESOURCE_ENERGY]: opts.energy,
      getFreeCapacity: () => capacity - opts.energy,
      getUsedCapacity: () => opts.energy,
      getCapacity: () => capacity
    },
    getActiveBodyparts: (t: string) => (t === CARRY || t === MOVE ? Math.ceil(capacity / 50) : 0),
    transfer: (target: any) => {
      transfers.push(target);
      return OK;
    },
    drop: (res: any) => {
      if (res === RESOURCE_ENERGY) drops.push(opts.energy);
      return OK;
    },
    withdraw: () => OK,
    pickup: () => OK,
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
  return { creep, transfers, drops, moves };
}

function makeCtrl(opts: { linkEnergy: number; linkFed: boolean; stores?: any[] }): WorldNode {
  return {
    id: "ctrl:c0",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    spots: 3,
    edges: {},
    bufferedEnergy: opts.linkEnergy,
    linkFed: opts.linkFed,
    link: makeLink("ctrl-link", 25, 12, opts.linkEnergy),
    stores: opts.stores ?? [],
    piles: []
  } as WorldNode;
}

describe("bare-ground linkFed controller link deposit", () => {
  before(() => installGlobals());
  after(() => restoreGlobals());
  beforeEach(() => {
    (global as any).Game.time += 1;
  });

  it("allows source->ctrl hauler to deposit into bare-ground linkFed ctrl.link when linkFree >= min(carried, 200)", () => {
    const fromNode = { id: "src:k0", kind: "source", room: "W6S25", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const toNode = makeCtrl({ linkEnergy: 100, linkFed: true, stores: [] });
    const h = makeCreep({ x: 25, y: 11, energy: 700 });
    runHauling(fromNode, toNode, h.creep, 40, 80);
    assert.lengthOf(h.transfers, 1);
    assert.equal(h.transfers[0].id, "ctrl-link");
    assert.lengthOf(h.drops, 0);
  });

  it("does NOT allow spawn->ctrl bridge hauler to deposit into linkFed ctrl.link", () => {
    const fromNode = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, bufferedEnergy: 5000, edges: {} } as WorldNode;
    const toNode = makeCtrl({ linkEnergy: 100, linkFed: true, stores: [] });
    const h = makeCreep({ x: 25, y: 11, energy: 700, job: "haul:spawn:W1N1->ctrl:c0" });
    runHauling(fromNode, toNode, h.creep, 15, 30);
    assert.lengthOf(h.transfers, 0);
  });

  it("prefers ctrl container over linkFed ctrl.link when a ctrl store exists", () => {
    const fromNode = { id: "src:k0", kind: "source", room: "W6S25", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const cont = makeContainer("ctrl-cont", 24, 11, 200);
    const toNode = makeCtrl({ linkEnergy: 100, linkFed: true, stores: [cont] });
    const h = makeCreep({ x: 25, y: 11, energy: 700 });
    runHauling(fromNode, toNode, h.creep, 40, 80);
    assert.lengthOf(h.transfers, 1);
    assert.equal(h.transfers[0].id, "ctrl-cont");
  });

  it("does NOT deposit into linkFed ctrl.link when linkFree < min(carried, 200)", () => {
    const fromNode = { id: "src:k0", kind: "source", room: "W6S25", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const toNode = makeCtrl({ linkEnergy: 650, linkFed: true, stores: [] });
    const h = makeCreep({ x: 25, y: 11, energy: 700 });
    runHauling(fromNode, toNode, h.creep, 40, 80);
    assert.lengthOf(h.transfers, 0);
  });

  it("holds instead of transferring or dropping when relay or spawn link is about to shoot ctrl.link", () => {
    const fromNode = { id: "src:k0", kind: "source", room: "W6S25", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const toNode = makeCtrl({ linkEnergy: 0, linkFed: true, stores: [] });
    const spawnNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      bufferedEnergy: 5000,
      edges: {},
      link: makeLink("spawn-link", 27, 25, 800, 0)
    } as WorldNode;
    noteIncomingLinkShot(spawnNode, toNode);
    const h = makeCreep({ x: 25, y: 11, energy: 700 });
    runHauling(fromNode, toNode, h.creep, 40, 80);
    assert.lengthOf(h.transfers, 0);
    assert.lengthOf(h.drops, 0);
  });

  it("still allows small remaining cargo (<=200e) to top up bare-ground linkFed ctrl.link if it fits", () => {
    const fromNode = { id: "src:k0", kind: "source", room: "W6S25", x: 10, y: 10, bufferedEnergy: 0, edges: {} } as WorldNode;
    const toNode = makeCtrl({ linkEnergy: 700, linkFed: true, stores: [] });
    const h = makeCreep({ x: 25, y: 11, energy: 100 });
    runHauling(fromNode, toNode, h.creep, 40, 80);
    assert.lengthOf(h.transfers, 1);
    assert.equal(h.transfers[0].id, "ctrl-link");
    assert.lengthOf(h.drops, 0);
  });
});
