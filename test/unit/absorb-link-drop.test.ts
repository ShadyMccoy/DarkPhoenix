/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { runHauling, runUpgrading } from "../../src/ops/ops";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  LOOK_CONSTRUCTION_SITES,
  LOOK_CREEPS,
  LOOK_STRUCTURES,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_LINK,
  STRUCTURE_STORAGE,
  WORK
} = constants;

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
    cpu: { getUsed: () => 0 },
    creeps: {},
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      }),
      findRoute: () => []
    }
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
  const p = new (global as any).RoomPosition(x, y, roomName);
  p.findClosestByPath = () => null;
  return p;
}

function makeStore(type: string, id: string, x: number, y: number, energy: number, cap: number): any {
  return {
    id,
    structureType: type,
    pos: makePos(x, y),
    cooldown: 0,
    isActive: () => true,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => cap - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => cap
    }
  };
}

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: "W1N1" },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return { id, kind, room: "W1N1", x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function makePlanGraph(rcl: number, budget: number, storageEnergy: number): NodeGraph {
  const spawn = makeNode("spawn:W1N1", "spawn", 25, 25, {
    link: { pos: makePos(25, 23) } as any,
    spawns: Array.from({ length: rcl >= 7 ? 2 : 1 }, (_, i) => ({ pos: makePos(25 - i * 2, 25) }) as any),
    stores: [makeStore(STRUCTURE_STORAGE, "st0", 26, 26, storageEnergy, 1000000)],
    bufferedEnergy: storageEnergy
  });
  const ctrl = makeNode("ctrl:c0", "controller", 25, 10, {
    owned: true,
    link: { pos: makePos(23, 12) } as any,
    stores: [makeStore(STRUCTURE_CONTAINER, "cc0", 25, 12, 1000, 2000)],
    bufferedEnergy: 1000,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const s0 = makeNode("src:s0", "source", 14, 21, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s1 = makeNode("src:s1", "source", 36, 36, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  spawn.edges[ctrl.id] = { to: ctrl.id, dist: 13, steps: 13, roaded: true, swampTiles: 0 };
  ctrl.edges[spawn.id] = { to: spawn.id, dist: 13, steps: 13, roaded: true, swampTiles: 0 };
  for (const s of [s0, s1]) {
    s.edges[spawn.id] = { to: spawn.id, dist: 12, steps: 12, roaded: true, swampTiles: 0 };
    spawn.edges[s.id] = { to: s.id, dist: 12, steps: 12, roaded: true, swampTiles: 0 };
    s.edges[ctrl.id] = { to: ctrl.id, dist: 24, steps: 24, roaded: false, swampTiles: 0 };
    ctrl.edges[s.id] = { to: ctrl.id, dist: 24, steps: 24, roaded: false, swampTiles: 0 };
  }
  const creeps = [
    makeCreep("mine:src:s0", { work: 5, move: 3 }),
    makeCreep("mine:src:s1", { work: 5, move: 3 }),
    makeCreep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
    makeCreep("roadHaul:src:s1->spawn:W1N1", { carry: 8, move: 4 }),
    makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
    ...Array.from({ length: 12 }, () => makeCreep(`upgrade:${ctrl.id}`, { work: 15, carry: 1, move: 1 })),
    makeCreep(`roadHaul:${spawn.id}->${ctrl.id}`, { carry: 30, move: 15 }),
    makeCreep(`roadHaul:${spawn.id}->${ctrl.id}`, { carry: 30, move: 15 })
  ];
  return {
    tick: 1000,
    roomName: "W1N1",
    rooms: { W1N1: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps } },
    nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [s0.id]: s0, [s1.id]: s1 },
    sourceNodes: [s0, s1],
    miningRoomOf: { [s0.id]: "W1N1", [s1.id]: "W1N1" },
    controllerNodes: [ctrl],
    relayNodes: [],
    spawnNode: spawn,
    controllerNode: ctrl,
    hasStorage: true,
    built: { extension: rcl >= 7 ? 50 : 40, link: 2, storage: 1, spawn: rcl >= 7 ? 2 : 1 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>()
  } as unknown as NodeGraph;
}

function makeRoomCreep(opts: {
  id: string;
  x: number;
  y: number;
  work?: number;
  carry?: number;
  move?: number;
  energy: number;
  job: string;
  d?: boolean;
  ttl?: number;
  creepsAt?: (x: number, y: number) => any[];
}): { creep: any; moves: any[]; transfers: any[]; withdraws: any[]; upgrades: number } {
  const moves: any[] = [];
  const transfers: any[] = [];
  const withdraws: any[] = [];
  let upgrades = 0;
  const work = opts.work ?? 0;
  const carry = opts.carry ?? 1;
  const move = opts.move ?? 1;
  const cap = carry * 50;
  const room = {
    name: "W1N1",
    lookForAt: (kind: string, x: number, y: number) => {
      if (kind === LOOK_CREEPS && opts.creepsAt) return opts.creepsAt(x, y);
      if (kind === LOOK_STRUCTURES || kind === LOOK_CONSTRUCTION_SITES) return [];
      return [];
    },
    lookForAtArea: (kind: string, top: number, left: number, bottom: number, right: number) => {
      if (kind !== LOOK_CREEPS || !opts.creepsAt) return [];
      const out: any[] = [];
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          for (const c of opts.creepsAt(x, y)) out.push({ x, y, creep: c });
        }
      }
      return out;
    },
    find: () => []
  };
  const creep: any = {
    id: opts.id,
    name: opts.id,
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl ?? 1000,
    pos: makePos(opts.x, opts.y),
    room,
    memory: { job: opts.job, arrived: true, d: opts.d ?? false },
    store: {
      [RESOURCE_ENERGY]: opts.energy,
      getFreeCapacity: () => cap - opts.energy,
      getUsedCapacity: () => opts.energy,
      getCapacity: () => cap
    },
    getActiveBodyparts: (t: string) => (t === WORK ? work : t === CARRY ? carry : t === MOVE ? move : 0),
    moveTo: (target: any) => {
      moves.push(target.pos ? target.pos : target);
      return OK;
    },
    move: (dir: any) => {
      moves.push(dir);
      return OK;
    },
    transfer: (target: any) => {
      transfers.push(target);
      return OK;
    },
    withdraw: (target: any) => {
      withdraws.push(target);
      return OK;
    },
    pickup: () => OK,
    drop: () => OK,
    upgradeController: () => {
      upgrades += 1;
      return OK;
    }
  };
  return { creep, moves, transfers, withdraws, upgrades };
}

describe("absorb link drop: planner keeps spawn->ctrl wire and ops spreads upgraders/haulers", () => {
  before(() => installGlobals());
  after(() => restoreGlobals());
  beforeEach(() => {
    (global as any).Game.time += 1;
  });

  for (const [rcl, budget, stock] of [
    [6, 2300, 185000],
    [7, 5600, 200000]
  ] as const) {
    it(`RCL ${rcl} stock=${stock}: keeps spawn->ctrl link wire with a balanced roadHaul top-up`, () => {
      const plan = planRoom(makePlanGraph(rcl, budget, stock));
      const linkOp = plan.ops.find(
        o => o.kind === "link" && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "ctrl:c0"
      );
      const haulOp = plan.ops.find(
        o =>
          (o.kind === "haul" || o.kind === "roadHaul") &&
          o.inputs.supply.at === "spawn:W1N1" &&
          o.inputs.toNodeId === "ctrl:c0"
      );
      assert.isDefined(linkOp, `expected spawn->ctrl link op at RCL ${rcl} stock=${stock}`);
      assert.isDefined(haulOp, `expected supplemental bridge haul op at RCL ${rcl} stock=${stock}`);
      if (haulOp && haulOp.kind === "roadHaul" && haulOp.target >= 2) {
        assert.isBelow(
          haulOp.inputs.crew.body.carry,
          30,
          `expected balanced top-up body (<30C) rather than maxed 30C+ hauler`
        );
      }
    });
  }

  it("parks an arriving upgrader beside fed ctrlCont when ctrlLink already has enough WORK", () => {
    const link = makeStore(STRUCTURE_LINK, "ctrl-link", 23, 12, 400, 800);
    const cont = makeStore(STRUCTURE_CONTAINER, "ctrl-cont", 25, 12, 1600, 2000);
    const staffed = [
      [22, 11],
      [23, 11],
      [24, 11],
      [22, 12],
      [24, 12],
      [22, 13]
    ].map(([x, y], i) => ({
      id: `u_${i}`,
      my: true,
      spawning: false,
      fatigue: 0,
      getActiveBodyparts: (t: string) => (t === WORK ? 15 : t === MOVE ? 1 : 0),
      memory: { job: "upgrade:ctrl:c0", arrived: true },
      pos: makePos(x, y)
    }));
    const u = makeRoomCreep({
      id: "u_new",
      x: 24,
      y: 14,
      work: 15,
      carry: 1,
      move: 1,
      energy: 0,
      job: "upgrade:ctrl:c0",
      creepsAt: (x, y) => staffed.filter(c => c.pos.x === x && c.pos.y === y)
    });
    const ctrlNode = makeNode("ctrl:c0", "controller", 25, 10, {
      link,
      linkFed: true,
      linkInflowEt: 70.5,
      stores: [cont],
      piles: [],
      bufferedEnergy: 2000,
      controller: { pos: makePos(25, 10), level: 6 } as any
    });
    link.room = u.creep.room;
    runUpgrading(ctrlNode, ctrlNode, u.creep);
    assert.isNotEmpty(u.moves, "expected unparked upgrader to move toward an open ctrlCont slot");
    const target = u.moves[0];
    assert.isAtMost(Math.max(Math.abs(target.x - 25), Math.abs(target.y - 12)), 1, "expected target adjacent to ctrlCont");
    assert.isAtMost(Math.max(Math.abs(target.x - 25), Math.abs(target.y - 10)), 3, "expected target within upgrade range");
    assert.isAbove(target.x, 24, `expected exclusive ctrlCont side (x>=25), got (${target.x},${target.y})`);
  });

  it("keeps a parked ctrlCont upgrader drawing from ctrlCont instead of abandoning it for non-adjacent ctrlLink", () => {
    const link = makeStore(STRUCTURE_LINK, "ctrl-link", 23, 12, 400, 800);
    const cont = makeStore(STRUCTURE_CONTAINER, "ctrl-cont", 25, 12, 1600, 2000);
    const u = makeRoomCreep({
      id: "u_cont",
      x: 25,
      y: 13,
      work: 15,
      carry: 1,
      move: 1,
      energy: 0,
      job: "upgrade:ctrl:c0"
    });
    const ctrlNode = makeNode("ctrl:c0", "controller", 25, 10, {
      link,
      linkFed: true,
      linkInflowEt: 70.5,
      stores: [cont],
      piles: [],
      bufferedEnergy: 2000,
      controller: { pos: makePos(25, 10), level: 6 } as any
    });
    runUpgrading(ctrlNode, ctrlNode, u.creep);
    assert.lengthOf(u.withdraws, 1, "expected parked upgrader to withdraw from adjacent ctrlCont");
    assert.equal(u.withdraws[0].id, "ctrl-cont");
    assert.lengthOf(u.moves, 0, "expected parked upgrader to stay put instead of walking to ctrlLink");
  });

  it("skips tiny ctrlLink nibbles when a non-linkFed controller also has a container with space", () => {
    const link = makeStore(STRUCTURE_LINK, "ctrl-link", 23, 12, 785, 800);
    const cont = makeStore(STRUCTURE_CONTAINER, "ctrl-cont", 25, 12, 500, 2000);
    const st = makeStore(STRUCTURE_STORAGE, "st0", 26, 26, 50000, 1000000);
    const spawnNode = makeNode("spawn:W1N1", "spawn", 25, 25, { stores: [st], piles: [], bufferedEnergy: 50000 });
    const ctrlNode = makeNode("ctrl:c0", "controller", 25, 10, {
      link,
      linkFed: false,
      stores: [cont],
      piles: [],
      bufferedEnergy: 1285
    });
    const h = makeRoomCreep({
      id: "h1",
      x: 24,
      y: 12,
      carry: 30,
      move: 15,
      energy: 1500,
      d: true,
      job: "roadHaul:spawn:W1N1->ctrl:c0"
    });
    runHauling(spawnNode, ctrlNode, h.creep, 13, 30);
    assert.lengthOf(h.transfers, 1, "expected hauler to transfer into ctrlCont instead of nibbling 15e into ctrlLink");
    assert.equal(h.transfers[0].id, "ctrl-cont");
  });
});
