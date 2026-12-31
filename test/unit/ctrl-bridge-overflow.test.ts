/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, LOOK_CREEPS, MOVE, OK, RESOURCE_ENERGY, STRUCTURE_CONTAINER, STRUCTURE_LINK } = constants;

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
    time: 1000,
    rooms: { W0N0: { controller: { level: 7 } } },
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

function makePos(x: number, y: number, roomName = "W0N0"): any {
  const p = new (global as any).RoomPosition(x, y, roomName);
  p.findClosestByPath = () => null;
  return p;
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

function makeStorage(id: string, x: number, y: number, energy: number): any {
  return {
    id,
    structureType: "storage",
    pos: makePos(x, y),
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 1000000 - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => 1000000
    }
  };
}

function makeLink(id: string, x: number, y: number, energy: number): any {
  return {
    id,
    structureType: STRUCTURE_LINK,
    pos: makePos(x, y),
    cooldown: 0,
    isActive: () => true,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 800 - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => 800
    }
  };
}

function makeCreep(opts: {
  x: number;
  y: number;
  energy: number;
  capacity?: number;
  ttl?: number;
  d?: boolean;
  job?: string;
  creepsAt?: (x: number, y: number) => any[];
}): {
  creep: any;
  transfers: any[];
  withdraws: any[];
  drops: number[];
  moves: any[];
} {
  const transfers: any[] = [];
  const withdraws: any[] = [];
  const drops: number[] = [];
  const moves: any[] = [];
  const capacity = opts.capacity ?? 900;
  const room: any = {
    name: "W0N0",
    controller: { level: 7 },
    lookForAt: (kind: string, x: number, y: number) =>
      kind === LOOK_CREEPS && opts.creepsAt ? opts.creepsAt(x, y) : [],
    lookForAtArea: () => [],
    find: () => []
  };
  const creep: any = {
    id: "h1",
    name: "bridge_1",
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl ?? 1000,
    pos: makePos(opts.x, opts.y),
    room,
    memory: {
      job: opts.job ?? "roadHaul:spawn:W0N0->ctrl:c0",
      arrived: true,
      d: opts.d ?? opts.energy > 0
    },
    store: {
      [RESOURCE_ENERGY]: opts.energy,
      getFreeCapacity: () => capacity - opts.energy,
      getUsedCapacity: () => opts.energy,
      getCapacity: () => capacity
    },
    getActiveBodyparts: (t: string) =>
      t === CARRY ? Math.ceil(capacity / 50) : t === MOVE ? Math.ceil(capacity / 100) : 0,
    transfer: (target: any) => {
      transfers.push(target);
      return OK;
    },
    withdraw: (target: any) => {
      withdraws.push(target);
      return OK;
    },
    drop: (res: any) => {
      if (res === RESOURCE_ENERGY) drops.push(opts.energy);
      return OK;
    },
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
  return { creep, transfers, withdraws, drops, moves };
}

function makeSpawnNode(storageEnergy = 50000): WorldNode {
  const st = makeStorage("st0", 16, 22, storageEnergy);
  return {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 17,
    y: 22,
    bufferedEnergy: storageEnergy,
    stores: [st],
    piles: [],
    edges: {}
  } as unknown as WorldNode;
}

function makeCtrlNode(opts: { contEnergy?: number; linkFed?: boolean; withLink?: boolean }): WorldNode {
  const cont = opts.contEnergy !== undefined ? makeContainer("ctrl-cont", 34, 34, opts.contEnergy) : undefined;
  return {
    id: "ctrl:c0",
    kind: "controller",
    room: "W0N0",
    x: 34,
    y: 35,
    spots: 5,
    bufferedEnergy: (opts.contEnergy ?? 0) + (opts.withLink ? 400 : 0),
    linkFed: Boolean(opts.linkFed),
    link: opts.withLink ? makeLink("ctrl-link", 34, 36, 400) : undefined,
    stores: cont ? [cont] : [],
    piles: [],
    edges: {}
  } as unknown as WorldNode;
}

describe("ctrl bridge overflow (no dumping onto full ctrlCont)", () => {
  before(() => installGlobals());
  after(() => restoreGlobals());
  beforeEach(() => {
    (global as any).Game.time += 1;
  });

  it("holds beside a full ctrlCont instead of dropping 900e on top of it", () => {
    const h = makeCreep({ x: 33, y: 34, energy: 900, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 2000, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 0);
    assert.lengthOf(h.moves, 0);
  });

  it("moves adjacent to a full ctrlCont and holds without dropping when arriving from range 2", () => {
    const h = makeCreep({ x: 32, y: 34, energy: 900, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 2000, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 0);
    assert.lengthOf(h.moves, 1);
    assert.equal(h.moves[0].id, "ctrl-cont");
  });

  it("transfers partial 500e into ctrlCont when free=500 instead of skipping minFree=600 and dropping 900e", () => {
    const h = makeCreep({ x: 33, y: 34, energy: 900, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 1500, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 1);
    assert.equal(h.transfers[0].id, "ctrl-cont");
  });

  it("holds beside ctrlCont when free=100 (<200) and ttl is healthy instead of dropping or micro-transferring", () => {
    const h = makeCreep({ x: 33, y: 34, energy: 900, ttl: 1000, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 1900, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 0);
  });

  it("transfers remaining free=100 into ctrlCont when ttl <= 5", () => {
    const h = makeCreep({ x: 33, y: 34, energy: 900, ttl: 3, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 1900, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 1);
    assert.equal(h.transfers[0].id, "ctrl-cont");
  });

  it("waits empty at spawnNode without withdrawing when linkFed ctrlCont has free < min(cap, 600)", () => {
    const h = makeCreep({ x: 16, y: 21, energy: 0, capacity: 900, d: false });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 1600, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.withdraws, 0);
    assert.lengthOf(h.moves, 0);
    assert.isFalse(h.creep.memory.d);
  });

  it("withdraws normally at spawnNode when linkFed ctrlCont has free >= min(cap, 600)", () => {
    const h = makeCreep({ x: 16, y: 21, energy: 0, capacity: 900, d: false });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 1300, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.withdraws, 1);
  });

  it("still withdraws at source node even when non-linkFed ctrlCont is full", () => {
    const srcStore = makeContainer("src-cont", 10, 10, 1500);
    const srcNode = {
      id: "src:s0",
      kind: "source",
      room: "W0N0",
      x: 10,
      y: 11,
      bufferedEnergy: 1500,
      stores: [srcStore],
      piles: [],
      edges: {}
    } as unknown as WorldNode;
    const h = makeCreep({
      x: 10,
      y: 9,
      energy: 0,
      capacity: 500,
      d: false,
      job: "roadHaul:src:s0->ctrl:c0"
    });
    runHauling(srcNode, makeCtrlNode({ contEnergy: 2000, linkFed: false, withLink: false }), h.creep, 20, 40);
    assert.lengthOf(h.withdraws, 1);
  });

  it("still drops outside when linkFed ctrlCont ring is completely full and hauler is at range 2", () => {
    const upgrader = { id: "u", my: true, fatigue: 0, getActiveBodyparts: () => 1, memory: { arrived: true, job: "upgrade:ctrl:c0" } };
    const h = makeCreep({
      x: 32,
      y: 34,
      energy: 900,
      d: true,
      creepsAt: (x, y) => (Math.max(Math.abs(x - 34), Math.abs(y - 34)) === 1 ? [upgrader] : [])
    });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 2000, linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 1);
    assert.lengthOf(h.transfers, 0);
  });

  it("holds beside a full non-linkFed ctrlCont for source->ctrl haulers instead of dumping", () => {
    const srcStore = makeContainer("src-cont", 10, 10, 1500);
    const srcNode = {
      id: "src:s0",
      kind: "source",
      room: "W0N0",
      x: 10,
      y: 11,
      bufferedEnergy: 1500,
      stores: [srcStore],
      piles: [],
      edges: {}
    } as unknown as WorldNode;
    const h = makeCreep({
      x: 33,
      y: 34,
      energy: 500,
      capacity: 500,
      d: true,
      job: "roadHaul:src:s0->ctrl:c0"
    });
    runHauling(srcNode, makeCtrlNode({ contEnergy: 2000, linkFed: false, withLink: false }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 0);
    assert.lengthOf(h.moves, 0);
  });

  it("keeps overflow drop behavior for high-throughput non-linkFed spawn->ctrl haulers", () => {
    const h = makeCreep({ x: 34, y: 34, energy: 900, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ contEnergy: 2000, linkFed: false, withLink: false }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 1);
  });

  it("keeps existing drop behavior for a link-only controller with no container", () => {
    const h = makeCreep({ x: 34, y: 36, energy: 900, d: true });
    runHauling(makeSpawnNode(), makeCtrlNode({ linkFed: true, withLink: true }), h.creep, 20, 40);
    assert.lengthOf(h.drops, 1);
  });

  it("drops overflow for cross-room source->ctrl haulers when linkFed ctrlCont is full instead of stalling", () => {
    const remoteSrc = {
      id: "src:r0",
      kind: "source",
      room: "W5S25",
      x: 38,
      y: 14,
      bufferedEnergy: 2000,
      stores: [],
      piles: [],
      edges: {}
    } as unknown as WorldNode;
    const hAdj = makeCreep({ x: 33, y: 34, energy: 900, capacity: 900, d: true, job: "haul:src:r0->ctrl:c0" });
    runHauling(remoteSrc, makeCtrlNode({ contEnergy: 2000, linkFed: true, withLink: true }), hAdj.creep, 120, 240);
    assert.lengthOf(hAdj.transfers, 0);
    assert.lengthOf(hAdj.moves, 1);

    const hOn = makeCreep({ x: 34, y: 34, energy: 900, capacity: 900, d: true, job: "haul:src:r0->ctrl:c0" });
    runHauling(remoteSrc, makeCtrlNode({ contEnergy: 2000, linkFed: true, withLink: true }), hOn.creep, 120, 240);
    assert.lengthOf(hOn.drops, 1);
    assert.lengthOf(hOn.transfers, 0);
  });

  it("still transfers into linkFed ctrlCont for cross-room source->ctrl haulers when room exists", () => {
    const remoteSrc = {
      id: "src:r0",
      kind: "source",
      room: "W5S25",
      x: 38,
      y: 14,
      bufferedEnergy: 2000,
      stores: [],
      piles: [],
      edges: {}
    } as unknown as WorldNode;
    const h = makeCreep({ x: 33, y: 34, energy: 900, capacity: 900, d: true, job: "haul:src:r0->ctrl:c0" });
    runHauling(remoteSrc, makeCtrlNode({ contEnergy: 1500, linkFed: true, withLink: true }), h.creep, 120, 240);
    assert.lengthOf(h.drops, 0);
    assert.lengthOf(h.transfers, 1);
    assert.equal(h.transfers[0].id, "ctrl-cont");
  });
});
