import { assert } from "chai";
import { makeOp } from "../../src/ops/kinds";
import type { Home } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";

describe("global op-to-creep dispatch (runHomes)", () => {
  const prev: Record<string, any> = {};
  const globals = [
    "Game",
    "Memory",
    "Creep",
    "RoomPosition",
    "BOOSTS",
    "WORK",
    "CARRY",
    "MOVE",
    "CLAIM",
    "RANGED_ATTACK",
    "ATTACK",
    "HEAL",
    "RESOURCE_ENERGY",
    "STRUCTURE_STORAGE",
    "OBSTACLE_OBJECT_TYPES",
    "FIND_EXIT_TOP",
    "FIND_EXIT_RIGHT",
    "FIND_EXIT_BOTTOM",
    "FIND_EXIT_LEFT",
    "ERR_NO_PATH",
    "OK"
  ];

  beforeEach(() => {
    for (const k of globals) prev[k] = (global as any)[k];
    (global as any).Creep = function Creep() {};
    (global as any).RoomPosition = class {
      constructor(public x: number, public y: number, public roomName: string) {}
      isEqualTo(ox: number, oy: number) {
        return ox === this.x && oy === this.y;
      }
      getRangeTo(t: any) {
        return Math.max(Math.abs(this.x - t.x), Math.abs(this.y - t.y));
      }
      inRangeTo(t: any, r: number) {
        return this.getRangeTo(t) <= r;
      }
    };
    (global as any).BOOSTS = {};
    (global as any).FIND_EXIT_TOP = 1;
    (global as any).FIND_EXIT_RIGHT = 3;
    (global as any).FIND_EXIT_BOTTOM = 5;
    (global as any).FIND_EXIT_LEFT = 7;
    (global as any).ERR_NO_PATH = -2;
    (global as any).WORK = "work";
    (global as any).CARRY = "carry";
    (global as any).MOVE = "move";
    (global as any).CLAIM = "claim";
    (global as any).RANGED_ATTACK = "ranged_attack";
    (global as any).ATTACK = "attack";
    (global as any).HEAL = "heal";
    (global as any).RESOURCE_ENERGY = "energy";
    (global as any).STRUCTURE_STORAGE = "storage";
    (global as any).OBSTACLE_OBJECT_TYPES = ["spawn", "wall"];
    (global as any).OK = 0;
  });

  afterEach(() => {
    for (const k of globals) {
      if (prev[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = prev[k];
    }
  });

  it("dispatches a creep bucketed under hub A to its matching op owned by hub B instead of idling it", () => {
    const moved: string[] = [];
    const pos = (x: number, y: number, roomName: string): any => ({
      x,
      y,
      roomName,
      isEqualTo: (ox: number, oy: number) => ox === x && oy === y,
      getRangeTo: (t: any) => Math.max(Math.abs(x - t.x), Math.abs(y - t.y)),
      inRangeTo: (t: any, r: number) => Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) <= r
    });

    const creep: any = {
      name: "scout_stray",
      id: "id_scout_stray",
      room: { name: "W8S26" },
      pos: pos(5, 21, "W8S26"),
      spawning: false,
      fatigue: 0,
      hits: 100,
      hitsMax: 100,
      body: [{ type: "move", hits: 100 }],
      store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 0 },
      memory: { job: "scout:W7S25", opRoom: "W8S26" },
      getActiveBodyparts: (t: string) => (t === "move" ? 1 : 0),
      moveTo: () => {
        moved.push("moveTo");
        return 0;
      },
      say: () => 0
    };

    const roomA: any = {
      name: "W8S26",
      find: (type: number) => (type === 1 ? [pos(25, 0, "W8S26")] : []),
      controller: { my: true, level: 4, progress: 0, progressTotal: 1000 }
    };
    const roomB: any = {
      name: "W7S25",
      find: () => [],
      controller: { my: true, level: 4, progress: 0, progressTotal: 1000 }
    };

    const spawnNodeA: WorldNode = {
      id: "spawn:W8S26",
      kind: "spawn",
      room: "W8S26",
      x: 25,
      y: 25,
      spots: 8,
      edges: {},
      bufferedEnergy: 300,
      spawns: [],
      stores: []
    };
    const spawnNodeB: WorldNode = {
      id: "spawn:W7S25",
      kind: "spawn",
      room: "W7S25",
      x: 25,
      y: 25,
      spots: 8,
      edges: {},
      bufferedEnergy: 300,
      spawns: [],
      stores: []
    };

    const makeGraph = (roomName: string, spawnNode: WorldNode, creeps: any[], unseen: string[]): NodeGraph => ({
      tick: 100,
      roomName,
      miningRoomOf: {},
      raids: {},
      hostiles: {},
      towers: [],
      unseen,
      rooms: {
        [roomName]: {
          rcl: 4,
          rclProgress: 0,
          rclProgressTotal: 1000,
          energyAvailable: 300,
          energyCapacityAvailable: 300,
          creeps
        }
      },
      nodes: { [spawnNode.id]: spawnNode },
      spawnNode,
      controllerNode: null,
      controllerNodes: [],
      sourceNodes: [],
      relayNodes: [],
      mineralNode: null,
      terminalNode: null,
      labNode: null,
      openSites: [],
      sitesById: {},
      built: {},
      hasStorage: false,
      containerPositions: new Set(),
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      damagedRoads: []
    });

    const graphA = makeGraph("W8S26", spawnNodeA, [creep], []);
    const graphB = makeGraph("W7S25", spawnNodeB, [], ["W7S24"]);

    const scoutOp = makeOp(
      "scout",
      "W7S25",
      {
        spawnNodeId: spawnNodeB.id,
        homeNodeId: spawnNodeB.id,
        crew: {
          good: "crew",
          at: spawnNodeB.id,
          rate: 1,
          body: { work: 0, carry: 0, move: 1 },
          walk: 0,
          arrivalTtl: 1500,
          deliveryTicks: 3
        } as any
      },
      { priority: 390, replaceLead: 0 }
    );

    const planA: OpPlan = { tick: 100, room: "W8S26", ops: [], expectedCpEt: 0, notes: [] };
    const planB: OpPlan = { tick: 100, room: "W7S25", ops: [scoutOp], expectedCpEt: 0, notes: [] };

    const homeA = { graph: graphA, plan: planA, idle: [], room: roomA } as unknown as Home & { room: Room };
    const homeB = { graph: graphB, plan: planB, idle: [], room: roomB } as unknown as Home & { room: Room };

    (global as any).Memory = { opsLedger: {}, opsRooms: {}, opsWorld: {} };
    (global as any).Game = {
      time: 100,
      rooms: { W8S26: roomA, W7S25: roomB },
      creeps: { scout_stray: creep },
      cpu: { getUsed: () => 0, bucket: 10000 },
      map: {
        describeExits: () => ({}),
        findRoute: () => [{ exit: 1, room: "W7S24" }],
        getRoomStatus: () => ({ status: "normal" }),
        getRoomTerrain: () => ({ get: () => 0 })
      }
    };

    const { runHomes } = require("../../src/ops/main");
    assert.isFunction(runHomes, "src/ops/main must export runHomes");

    runHomes([homeA, homeB], []);

    assert.isUndefined(
      creep.memory.idleSince,
      "creep with active op in another hub must not be marked idle"
    );
    assert.strictEqual(
      creep.memory.look,
      "W7S24",
      "creep must receive scout orders from hub B's scout op"
    );
    assert.isAbove(moved.length, 0, "scout op must issue a move order");
  });
});
