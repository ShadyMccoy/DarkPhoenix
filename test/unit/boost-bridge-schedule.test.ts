/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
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

const bodyOf = (parts: Record<string, number>): any[] => {
  const out: any[] = [];
  for (const [type, count] of Object.entries(parts)) {
    for (let i = 0; i < count; i++) out.push({ type, hits: 100 });
  }
  return out;
};

const makeStore = (contents: Record<string, number>, cap = 1000000): any => {
  const used = Object.values(contents).reduce((s, v) => s + (v || 0), 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getCapacity: () => cap,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used)
  };
};

const makeCreep = (
  id: string,
  job: string,
  body: any[],
  opts: { x: number; y: number; ttl?: number }
): any => ({
  id,
  name: id,
  my: true,
  spawning: false,
  ticksToLive: opts.ttl ?? 1200,
  fatigue: 0,
  memory: { job },
  pos: posAt(opts.x, opts.y, ROOM),
  room: { name: ROOM, lookForAt: () => [], lookForAtArea: () => [] },
  body,
  store: makeStore({ energy: 0 }, 1100),
  getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
  withdraw: () => C.OK,
  transfer: () => C.OK,
  upgradeController: () => C.OK,
  moveTo: () => C.OK
});

const makeLab = (id: string, x: number, y: number): any => ({
  id,
  pos: posAt(x, y),
  mineralType: null,
  store: makeStore({ energy: 2000 }, 5000),
  cooldown: 0,
  boostCreep: () => C.OK,
  runReaction: () => C.OK
});

function makeGraph(bridgeKind: "haul" | "roadHaul"): any {
  const bridgeId = `${bridgeKind}:spawn:${ROOM}->ctrl:${ROOM}`;
  const remoteId = `haul:source:s0->spawn:${ROOM}`;
  const storage = {
    id: "storage:1",
    structureType: C.STRUCTURE_STORAGE,
    pos: posAt(25, 23),
    store: makeStore({ energy: 100000 })
  };
  const terminal = {
    id: "term:1",
    structureType: C.STRUCTURE_TERMINAL,
    pos: posAt(27, 23),
    store: makeStore({ energy: 20000, KH: 6000, ZO: 6000, UO: 6000, GH: 6000 }, 300000)
  };
  const labs = [
    makeLab("lab0", 28, 22),
    makeLab("lab1", 29, 22),
    makeLab("lab2", 28, 24),
    makeLab("lab3", 29, 24),
    makeLab("lab4", 30, 22),
    makeLab("lab5", 30, 24)
  ];
  const spawns = [
    { id: "sp1", pos: posAt(25, 25), spawning: null, store: makeStore({ energy: 300 }, 300) },
    { id: "sp2", pos: posAt(23, 25), spawning: null, store: makeStore({ energy: 300 }, 300) }
  ];
  const walks: Record<string, Record<string, number>> = {};
  for (const sp of spawns) {
    walks[sp.id] = {
      [`spawn:${ROOM}`]: 1,
      [`ctrl:${ROOM}`]: 15,
      "source:s0": 25,
      [`term:${ROOM}`]: 2,
      [`lab:${ROOM}`]: 3
    };
  }
  const spawnNode: any = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    spots: 8,
    edges: {
      [`ctrl:${ROOM}`]: { to: `ctrl:${ROOM}`, dist: 15, steps: 15, roaded: bridgeKind === "roadHaul", swampTiles: 0 },
      "source:s0": { to: "source:s0", dist: 25, steps: 25, roaded: false, swampTiles: 0 },
      [`term:${ROOM}`]: { to: `term:${ROOM}`, dist: 2, steps: 2 },
      [`lab:${ROOM}`]: { to: `lab:${ROOM}`, dist: 3, steps: 3 }
    },
    bufferedEnergy: 100000,
    live: true,
    stores: [storage],
    spawns,
    walks,
    refills: []
  };
  const ctrlNode: any = {
    id: `ctrl:${ROOM}`,
    kind: "controller",
    room: ROOM,
    x: 25,
    y: 10,
    spots: 8,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 15, steps: 15, roaded: bridgeKind === "roadHaul" } },
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: 7, my: true, ticksToDowngrade: 20000, pos: posAt(25, 10) }
  };
  const sourceNode: any = {
    id: "source:s0",
    kind: "source",
    room: ROOM,
    x: 45,
    y: 25,
    spots: 3,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 25, steps: 25, roaded: false, swampTiles: 0 } },
    bufferedEnergy: 0,
    live: true,
    controllerNodeId: `ctrl:${ROOM}`,
    sourceCapEt: 10,
    source: { id: "s0", energyCapacity: 3000, pos: posAt(45, 25) }
  };
  const terminalNode: any = {
    id: `term:${ROOM}`,
    kind: "terminal",
    room: ROOM,
    x: 27,
    y: 23,
    spots: 8,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 2, steps: 2 } },
    bufferedEnergy: 20000,
    live: true,
    terminal
  };
  const labNode: any = {
    id: `lab:${ROOM}`,
    kind: "lab",
    room: ROOM,
    x: 28,
    y: 23,
    spots: 2,
    edges: { [`spawn:${ROOM}`]: { to: `spawn:${ROOM}`, dist: 3, steps: 3 } },
    bufferedEnergy: 0,
    live: true,
    terminal,
    labs,
    posts: [
      { x: 28, y: 23 },
      { x: 29, y: 23 }
    ]
  };
  const bridgeHauler = makeCreep("bridge_h", bridgeId, bodyOf({ carry: 22, move: 11 }), { x: 27, y: 21, ttl: 1200 });
  const remoteHauler = makeCreep("remote_h", remoteId, bodyOf({ carry: 11, move: 6 }), { x: 42, y: 19, ttl: 1350 });
  const prior = {
    tick: 100,
    room: ROOM,
    ops: [
      {
        id: bridgeId,
        kind: bridgeKind,
        room: ROOM,
        priority: 200,
        replaceLead: 20,
        target: 1,
        body: { work: 0, carry: 22, move: 11 },
        inputs: {
          spawnNodeId: spawnNode.id,
          supply: { good: "energy", at: spawnNode.id, rate: 10 },
          toNodeId: ctrlNode.id,
          dist: 15,
          walk: 15,
          boost: { minerals: ["KH", "ZO"], labNodeId: labNode.id }
        },
        score: {
          ok: true,
          outputEt: 10,
          cpEt: 0,
          energyEt: 0.5,
          spawnPartsEt: 0.02,
          value: 10,
          gives: [],
          takes: [],
          consumes: { energyEt: 0.5, spawnPartsEt: 0.02, cpuPerTick: 0.4 },
          note: ""
        }
      },
      {
        id: remoteId,
        kind: "haul",
        room: ROOM,
        priority: 380,
        replaceLead: 20,
        target: 1,
        body: { work: 0, carry: 11, move: 6 },
        inputs: {
          spawnNodeId: spawnNode.id,
          supply: { good: "energy", at: sourceNode.id, rate: 10 },
          toNodeId: spawnNode.id,
          dist: 25,
          walk: 25,
          boost: { minerals: ["KH", "ZO"], labNodeId: labNode.id }
        },
        score: {
          ok: true,
          outputEt: 10,
          cpEt: 0,
          energyEt: 0.5,
          spawnPartsEt: 0.02,
          value: 10,
          gives: [],
          takes: [],
          consumes: { energyEt: 0.5, spawnPartsEt: 0.02, cpuPerTick: 0.4 },
          note: ""
        }
      }
    ]
  };
  return {
    tick: 120,
    roomName: ROOM,
    miningRoomOf: { "source:s0": ROOM },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      [ROOM]: {
        name: ROOM,
        rcl: 7,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        controller: ctrlNode.controller,
        energyCapacityAvailable: 5600,
        energyAvailable: 5600,
        creeps: [bridgeHauler, remoteHauler],
        storage,
        terminal,
        spawns,
        structures: [...spawns, storage, terminal, ...labs]
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [sourceNode.id]: sourceNode,
      [terminalNode.id]: terminalNode,
      [labNode.id]: labNode
    },
    sourceNodes: [sourceNode],
    controllerNodes: [ctrlNode],
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: null,
    terminalNode,
    labNode,
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: { spawn: 2, storage: 1, terminal: 1, lab: labs.length },
    hasStorage: true,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: [],
    prior
  };
}

describe("boostState bridge hauler scheduling", () => {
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
      time: 120,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        getRoomTerrain: () => ({ get: () => 0 }),
        findRoute: () => []
      }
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

  for (const kind of ["haul", "roadHaul"] as const) {
    it(`upgraders get the legs for the walk round by far labs (${kind})`, () => {
      const planned = (labX: number, labWalk: number): OpOf<"upgrade"> => {
        const graph = makeGraph(kind);
        graph.labNode.x = labX;
        for (const walks of Object.values<any>(graph.spawnNode.walks)) {
          walks[`lab:${ROOM}`] = labWalk;
          walks[`ctrl:${ROOM}`] = 10;
        }
        return planRoom(graph, graph.prior).ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")!;
      };
      const near = planned(28, 3);
      const far = planned(45, 20);
      assert.isAbove(far.body.move, near.body.move);
      assert.isAtLeast((far.inputs as any).crew.walk, 35);
      assert.isAbove(far.body.work, 1);
    });

    it(`schedules a waiting boosted ${kind} bridge hauler ahead of a distant remote hauler`, () => {
      const graph = makeGraph(kind);
      const plan = planRoom(graph, graph.prior);
      const react = plan.ops.find((o): o is OpOf<"react"> => o.kind === "react");
      assert.exists(react, "expected react op to be emitted");
      assert.deepEqual(react!.inputs.boost, {
        mineral: "KH",
        creepId: "bridge_h",
        parts: 22
      });
    });
  }
});
