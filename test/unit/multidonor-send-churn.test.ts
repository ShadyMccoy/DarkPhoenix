import { assert } from "chai";
import { assignCreeps, keepCrews, pickSpawn, planRoom } from "../../src/ops/planner";
import { buildNodeGraph } from "../../src/ops/nodes";
import { haulRate } from "../../src/primitives";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = {
    Game: g.Game,
    Memory: g.Memory,
    RoomPosition: g.RoomPosition
  };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.RoomPosition = class {
    public x: number;
    public y: number;
    public roomName: string;
    public constructor(x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    }
    public getRangeTo(o: { x: number; y: number }): number {
      return Math.max(Math.abs(this.x - o.x), Math.abs(this.y - o.y));
    }
    public inRangeTo(o: { x: number; y: number }, r: number): boolean {
      return this.getRangeTo(o) <= r;
    }
    public isEqualTo(o: { x: number; y: number; roomName?: string }): boolean {
      return this.x === o.x && this.y === o.y && (!o.roomName || this.roomName === o.roomName);
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeCreep(name: string, job: string, carry: number, move: number, ttl = 1400, roomName = "W2N2"): any {
  return {
    name,
    spawning: false,
    ticksToLive: ttl,
    room: { name: roomName },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => carry * 50 },
    body: [...Array(carry).fill({ type: C.CARRY, hits: 100 }), ...Array(move).fill({ type: C.MOVE, hits: 100 })],
    getActiveBodyparts: (type: string) => (type === C.CARRY ? carry : type === C.MOVE ? move : 0),
    memory: { job }
  };
}

describe("FIX-MULTIDONOR-SEND-CHURN", () => {
  let restore: (() => void) | null = null;
  beforeEach(() => {
    restore = installConstants();
    (global as any).Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {},
      creeps: {},
      spawns: {},
      gcl: { level: 8 },
      market: { getAllOrders: () => [], getHistory: () => [] },
      map: {
        describeExits: () => ({}),
        getRoomStatus: () => ({ status: "normal" }),
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) })
      }
    };
  });
  afterEach(() => {
    restore?.();
  });

  describe("keepCrews cross-room send retention", () => {
    const makeKeepGraph = (creeps: any[]): NodeGraph =>
      ({
        roomName: "W2N2",
        tick: 1000,
        raids: {},
        hostiles: {},
        towers: [],
        unseen: [],
        openSites: [],
        damagedRoads: [],
        sourceNodes: [],
        relayNodes: [],
        miningRoomOf: {},
        rooms: {
          W2N2: { creeps, energyAvailable: 12900, energyCapacityAvailable: 12900, rcl: 8 }
        },
        spawnNode: { id: "spawn:W2N2", kind: "spawn", room: "W2N2", bufferedEnergy: 200000, stores: [], edges: {} },
        controllerNode: { id: "ctrl:W2N2", kind: "controller", room: "W2N2", bufferedEnergy: 0, edges: {} },
        nodes: {
          "spawn:W2N2": { id: "spawn:W2N2", kind: "spawn", room: "W2N2", bufferedEnergy: 200000, stores: [], edges: {} },
          "ctrl:W2N2": { id: "ctrl:W2N2", kind: "controller", room: "W2N2", bufferedEnergy: 0, edges: {} },
          "spawn:W1N2": { id: "spawn:W1N2", kind: "spawn", room: "W1N2", bufferedEnergy: 6000, stores: [], edges: {} },
          "bank:W1N2": { id: "bank:W1N2", kind: "bank", room: "W1N2", bufferedEnergy: 60000, stores: [], edges: {} },
          "terminal:t1": { id: "terminal:t1", kind: "terminal", room: "W2N2", bufferedEnergy: 0, stores: [], edges: {} }
        }
      } as unknown as NodeGraph);

    const tellerOp: any = {
      id: "haul:spawn:W2N2->spawn:W2N2",
      kind: "haul",
      room: "W2N2",
      target: 1,
      priority: 300,
      inputs: {
        spawnNodeId: "spawn:W2N2",
        supply: { good: "energy", at: "spawn:W2N2", rate: 20 },
        toNodeId: "spawn:W2N2",
        body: { work: 0, carry: 8, move: 4 },
        count: 1,
        walk: 1,
        dist: 1
      },
      score: { gives: [{ good: "energy", at: "spawn:W2N2", rate: 20 }] }
    };

    const crossSpawnOp: any = {
      id: "haul:spawn:W2N2->spawn:W1N2",
      kind: "haul",
      room: "W2N2",
      target: 2,
      priority: 70,
      inputs: {
        spawnNodeId: "spawn:W2N2",
        supply: { good: "energy", at: "spawn:W2N2", rate: 20 },
        toNodeId: "spawn:W1N2",
        body: { work: 0, carry: 20, move: 20 },
        count: 2,
        walk: 1,
        dist: 42
      },
      score: { gives: [{ good: "energy", at: "spawn:W1N2", rate: 20 }] }
    };

    const crossBankOp: any = {
      ...crossSpawnOp,
      id: "haul:spawn:W2N2->bank:W1N2",
      inputs: { ...crossSpawnOp.inputs, toNodeId: "bank:W1N2" },
      score: { gives: [{ good: "energy", at: "bank:W1N2", rate: 20 }] }
    };

    const termLoadOp: any = {
      ...crossSpawnOp,
      id: "haul:spawn:W2N2->terminal:t1",
      target: 1,
      inputs: { ...crossSpawnOp.inputs, toNodeId: "terminal:t1", dist: 2 },
      score: { gives: [{ good: "energy", at: "terminal:t1", rate: 20 }] }
    };

    it("retains paused cross-room spawn->spawn and spawn->bank sends as retiring even when teller shares spawn:W2N2", () => {
      const h1 = makeCreep("h1", crossSpawnOp.id, 20, 20);
      const h2 = makeCreep("h2", crossBankOp.id, 20, 20);
      const graph = makeKeepGraph([h1, h2]);
      const prior: OpPlan = { tick: 975, room: "W2N2", ops: [tellerOp, crossSpawnOp, crossBankOp], chains: [] };
      const next: OpPlan = { tick: 1000, room: "W2N2", ops: [tellerOp], chains: [] };
      const merged = keepCrews(graph, next, prior);

      const retSpawn = merged.ops.find(o => o.id === crossSpawnOp.id);
      const retBank = merged.ops.find(o => o.id === crossBankOp.id);
      assert.isTrue(Boolean(retSpawn?.retiring), "cross-room spawn->spawn send must retire cleanly instead of dropping");
      assert.isTrue(Boolean(retBank?.retiring), "cross-room spawn->bank send must retire cleanly instead of dropping");

      const idle: Creep[] = [];
      const moves = assignCreeps(graph, merged, idle);
      assert.isFalse(moves.has(h1), "assignCreeps must keep retiring cross-room spawn->spawn hauler on its job");
      assert.isFalse(moves.has(h2), "assignCreeps must keep retiring cross-room spawn->bank hauler on its job");
      assert.deepEqual(idle, []);
    });

    it("still drops term-load when teller shares spawn:W2N2", () => {
      const loader = makeCreep("l1", termLoadOp.id, 2, 2);
      const graph = makeKeepGraph([loader]);
      const prior: OpPlan = { tick: 975, room: "W2N2", ops: [tellerOp, termLoadOp], chains: [] };
      const next: OpPlan = { tick: 1000, room: "W2N2", ops: [tellerOp], chains: [] };
      const merged = keepCrews(graph, next, prior);
      assert.isUndefined(
        merged.ops.find(o => o.id === termLoadOp.id),
        "term-load must still be dropped in keepCrews when teller shares spawn:W2N2"
      );
    });
  });

  describe("getSentIndex retiring and live-carry flow", () => {
    const mkStore = (energy: number, free: number) => ({
      energy,
      getUsedCapacity: (r?: string) => (!r || r === "energy" ? energy : 0),
      getFreeCapacity: () => free
    });
    const mkOwned = (name: string, spId: string, stId: string, ctrlId: string): any => {
      const sp: any = {
        id: spId,
        name: `Sp_${spId}`,
        structureType: "spawn",
        pos: new (global as any).RoomPosition(25, 20, name),
        store: mkStore(300, 0)
      };
      const st: any = {
        id: stId,
        structureType: "storage",
        pos: new (global as any).RoomPosition(25, 21, name),
        store: mkStore(200000, 800000)
      };
      const ctrl: any = {
        id: ctrlId,
        my: true,
        level: 6,
        progress: 0,
        progressTotal: 1000000,
        pos: new (global as any).RoomPosition(25, 10, name)
      };
      const all = [sp, st];
      return {
        name,
        controller: ctrl,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [sp];
          if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return all;
          return [];
        }
      };
    };

    it("counts live carry haulRate of retiring cross-room hauls so peer donors do not over-spawn", () => {
      const r1 = mkOwned("W65N65", "sp_65", "st_65", "ctrl_65");
      const r2 = mkOwned("W66N65", "sp_66", "st_66", "ctrl_66");
      const r3 = mkOwned("W67N65", "sp_67", "st_67", "ctrl_67");
      const exits: Record<string, Record<string, string>> = {
        W65N65: { "3": "W66N65" },
        W66N65: { "7": "W65N65", "3": "W67N65" },
        W67N65: { "7": "W66N65" }
      };
      const creeps: Record<string, any> = {};
      for (let i = 0; i < 5; i++) {
        creeps[`h_${i}`] = {
          ...makeCreep(`h_${i}`, "haul:spawn:W65N65->spawn:W66N65", 24, 24, 1200, "W65N65"),
          memory: { job: "haul:spawn:W65N65->spawn:W66N65", opRoom: "W65N65" }
        };
      }
      const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
      resetEphemeralMemory();
      getOpsPlans().W65N65 = {
          ops: [
            {
              id: "haul:spawn:W65N65->spawn:W66N65",
              kind: "haul",
              retiring: true,
              target: 1,
              inputs: { toNodeId: "spawn:W66N65", dist: 42 },
              score: { gives: [{ rate: 1.6 }] }
            },
            {
              id: "send_retiring",
              kind: "send",
              retiring: true,
              target: 1,
              inputs: { toRoom: "W66N65" },
              score: { gives: [{ rate: 99 }] }
            }
          ]
      };
      (global as any).Game = {
        time: 700,
        rooms: { W65N65: r1, W66N65: r2, W67N65: r3 },
        creeps,
        spawns: {
          Sp_sp_65: { owner: { username: "me" } },
          Sp_sp_66: { owner: { username: "me" } },
          Sp_sp_67: { owner: { username: "me" } }
        },
        gcl: { level: 8 },
        cpu: { bucket: 10000, getUsed: () => 0 },
        map: {
          describeExits: (rn: string) => exits[rn] ?? {},
          getRoomStatus: () => ({ status: "normal" }),
          getRoomTerrain: () => ({ get: () => 0 })
        }
      };

      const expected = haulRate(120, 42);
      const g3 = buildNodeGraph(r3);
      const bank66 = g3.banks.find(b => b.room === "W66N65");
      assert.isDefined(bank66);
      assert.closeTo(bank66!.inflowEt ?? 0, expected, 1e-6);

      const g2 = buildNodeGraph(r2);
      assert.closeTo(g2.spawnNode!.inflowEt ?? 0, expected, 1e-6);
    });
  });

  describe("haulSaturated for op.target === 1", () => {
    it("treats a target=1 haul as saturated when smaller live creeps already cover its energy rate", () => {
      const c1 = makeCreep("h1", "haul:spawn:W2N2->spawn:W1N2", 11, 11);
      const c2 = makeCreep("h2", "haul:spawn:W2N2->spawn:W1N2", 11, 11);
      const op: any = {
        id: "haul:spawn:W2N2->spawn:W1N2",
        kind: "haul",
        room: "W2N2",
        target: 1,
        priority: 70,
        replaceLead: 50,
        body: { work: 0, carry: 24, move: 24 },
        inputs: {
          spawnNodeId: "spawn:W2N2",
          supply: { good: "energy", at: "spawn:W2N2", rate: haulRate(22, 42) },
          toNodeId: "spawn:W1N2",
          body: { work: 0, carry: 24, move: 24 },
          count: 1,
          walk: 1,
          dist: 42
        },
        score: { gives: [{ good: "energy", at: "spawn:W1N2", rate: haulRate(22, 42) }] }
      };
      const graph = {
        roomName: "W2N2",
        tick: 1000,
        raids: {},
        hostiles: {},
        towers: [],
        unseen: [],
        openSites: [],
        damagedRoads: [],
        sourceNodes: [],
        relayNodes: [],
        miningRoomOf: {},
        rooms: {
          W2N2: { creeps: [c1, c2], energyAvailable: 12900, energyCapacityAvailable: 12900, rcl: 8 }
        },
        spawnNode: { id: "spawn:W2N2", kind: "spawn", room: "W2N2", bufferedEnergy: 200000, stores: [], edges: {} },
        controllerNode: { id: "ctrl:W2N2", kind: "controller", room: "W2N2", bufferedEnergy: 0, edges: {} },
        nodes: {
          "spawn:W2N2": { id: "spawn:W2N2", kind: "spawn", room: "W2N2", bufferedEnergy: 200000, stores: [], edges: {} },
          "ctrl:W2N2": { id: "ctrl:W2N2", kind: "controller", room: "W2N2", bufferedEnergy: 0, edges: {} },
          "spawn:W1N2": { id: "spawn:W1N2", kind: "spawn", room: "W1N2", bufferedEnergy: 0, stores: [], edges: {} }
        }
      } as unknown as NodeGraph;
      const plan: OpPlan = { tick: 1000, room: "W2N2", ops: [op], chains: [] };
      const pick = pickSpawn(graph, plan);
      assert.isNull(pick, "two 11C creeps already cover 22C worth of rate for target=1 24C op");
    });
  });

  describe("planSend RCL-scaled unstored targetFloat", () => {
    function unstoredGraphAtRcl(dist: number, childRcl: number, childEnergy: number): NodeGraph {
      const stor = {
        id: "stor_W0N1",
        structureType: "storage",
        pos: { x: 26, y: 26, roomName: "W0N1" },
        store: { energy: 300000, getFreeCapacity: () => 700000, getUsedCapacity: () => 300000 }
      } as unknown as StructureStorage;
      const spawnNode = {
        id: "spawn:W0N1",
        kind: "spawn",
        room: "W0N1",
        x: 25,
        y: 25,
        bufferedEnergy: 300000,
        piles: [],
        stores: [stor],
        walks: {},
        edges: {}
      } as unknown as WorldNode;
      const ctrlNode = {
        id: "ctrl:W0N1",
        kind: "controller",
        room: "W0N1",
        x: 25,
        y: 10,
        owned: true,
        bufferedEnergy: 0,
        piles: [],
        stores: [],
        controller: { level: 8, ticksToDowngrade: 20000 },
        edges: {}
      } as unknown as WorldNode;
      const childSpawn = {
        id: "spawn:W0N2",
        kind: "spawn",
        room: "W0N2",
        x: 25,
        y: 25,
        bufferedEnergy: childEnergy,
        inflowEt: 0,
        piles: [],
        stores: [],
        edges: {}
      } as unknown as WorldNode;
      const childCtrl = {
        id: "ctrl:W0N2",
        kind: "controller",
        room: "W0N2",
        x: 25,
        y: 10,
        owned: true,
        bufferedEnergy: 0,
        controller: { level: childRcl, ticksToDowngrade: 20000 },
        edges: {}
      } as unknown as WorldNode;
      spawnNode.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: true, tiles: 0 } as any;
      ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];
      spawnNode.edges[childSpawn.id] = { dist, steps: dist, roaded: false, tiles: 0 } as any;
      const s1 = {
        id: "src:W0N1:1",
        kind: "source",
        room: "W0N1",
        x: 14,
        y: 21,
        spots: 3,
        bufferedEnergy: 0,
        piles: [],
        stores: [],
        sourceCapEt: 10,
        controllerNodeId: ctrlNode.id,
        edges: {
          [spawnNode.id]: { dist: 11, steps: 11, roaded: true, tiles: 0 },
          [ctrlNode.id]: { dist: 20, steps: 20, roaded: false, tiles: 0 }
        }
      } as unknown as WorldNode;
      spawnNode.edges[s1.id] = s1.edges[spawnNode.id];
      ctrlNode.edges[s1.id] = s1.edges[ctrlNode.id];
      const m1 = {
        name: "m1",
        room: { name: "W0N1" },
        body: [...Array(5).fill({ type: "work", hits: 100 }), { type: "move", hits: 100 }],
        store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 0 },
        spawning: false,
        ticksToLive: 1400,
        getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 1 : 0),
        memory: { job: `mine:${s1.id}` }
      };
      const h1 = makeCreep("h1", `haul:${s1.id}->spawn:W0N1`, 5, 5, 1400, "W0N1");
      return {
        tick: 1000,
        roomName: "W0N1",
        rooms: { W0N1: { rcl: 8, energyAvailable: 12900, energyCapacityAvailable: 12900, creeps: [m1, h1] } },
        spawnNode,
        controllerNode: ctrlNode,
        sourceNodes: [s1],
        miningRoomOf: { [s1.id]: "W0N1" },
        controllerNodes: [ctrlNode, childCtrl],
        relayNodes: [],
        banks: [childSpawn],
        terminalTargets: [],
        nodes: {
          [spawnNode.id]: spawnNode,
          [ctrlNode.id]: ctrlNode,
          [s1.id]: s1,
          [childSpawn.id]: childSpawn,
          [childCtrl.id]: childCtrl
        },
        built: { extension: 60, storage: 1, tower: 6, container: 5, link: 6 },
        openSites: [],
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: [],
        occupiedPositions: new Set(),
        obstaclePositions: new Set(),
        roadPositions: new Set(),
        containerPositions: new Set(),
        hasStorage: true,
        spawnCount: 3
      } as unknown as NodeGraph;
    }

    it("caps RCL2 unstored targetFloat at 3000 while keeping RCL3 at 6000", () => {
      const planRcl2Full = planRoom(unstoredGraphAtRcl(42, 2, 3000));
      assert.isUndefined(
        planRcl2Full.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "spawn:W0N2"),
        "RCL2 unstored room must stop land sends once ground pile reaches 3000e"
      );
      const planRcl3Same = planRoom(unstoredGraphAtRcl(42, 3, 3000));
      assert.isOk(
        planRcl3Same.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "spawn:W0N2"),
        "RCL3 unstored room must keep receiving land sends at 3000e pile"
      );
    });
  });
});
