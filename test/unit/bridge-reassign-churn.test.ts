/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, keepCrews } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  const prevGame = g.Game;
  g.Game = {
    time: 2123,
    cpu: { getUsed: () => 0 },
    rooms: { W0N0: { name: "W0N0" } },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
  return { prevGame };
}

function makeCreep(
  name: string,
  parts: { work?: number; carry?: number; move?: number },
  job: string,
  ttl = 1480,
  spawning = false
): any {
  const counts: Record<string, number> = {
    work: parts.work ?? 0,
    carry: parts.carry ?? 0,
    move: parts.move ?? 0
  };
  const body: any[] = [];
  for (const [type, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) body.push({ type, hits: 100 });
  }
  return {
    name,
    body,
    spawning,
    ticksToLive: spawning ? undefined : ttl,
    memory: { job },
    room: { name: "W0N0" },
    pos: { x: 25, y: 20, roomName: "W0N0" },
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => counts[type] ?? 0
  };
}

function makeAssignGraph(creeps: any[]): NodeGraph {
  const spawnNode: WorldNode = {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    spawns: [{ name: "Spawn1", pos: { x: 25, y: 25, roomName: "W0N0" }, spawning: null }] as any,
    stores: [],
    refills: []
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W0N0",
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: 6, ticksToDowngrade: 120000 } as any
  };
  const src2: WorldNode = {
    id: "src:s2",
    kind: "source",
    room: "W0N0",
    x: 10,
    y: 25,
    spots: 3,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  const src3: WorldNode = {
    id: "src:s3",
    kind: "source",
    room: "W0N0",
    x: 40,
    y: 25,
    spots: 3,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  return {
    tick: 2123,
    roomName: "W0N0",
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [src2.id]: src2, [src3.id]: src3 },
    spawnNode,
    controllerNode: ctrlNode,
    sourceNodes: [src2, src3],
    relayNodes: [],
    obstaclePositions: new Set(),
    rooms: {
      W0N0: {
        creeps,
        energyAvailable: 300,
        energyCapacityAvailable: 2300,
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1215000,
        sites: []
      }
    },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: {},
    hasStorage: false
  } as any;
}

function makeOp(id: string, kind: string, priority: number, inputs: any = {}, score: any = { gives: [] }): any {
  return { id, kind, room: "W0N0", target: 1, priority, replaceLead: 0, inputs, score };
}

describe("BRIDGE-REASSIGN-CHURN", () => {
  let prevGame: any;
  beforeEach(() => {
    prevGame = setupGlobals().prevGame;
  });
  afterEach(() => {
    (global as any).Game = prevGame;
  });

  describe("assignCreeps transient !upgrading bridge hold", () => {
    const baseOps = [
      makeOp("mine:src:s2", "mine", 500, { sourceNodeId: "src:s2" }),
      makeOp("haul:src:s2->spawn:W0N0", "haul", 400, { supply: { at: "src:s2", rate: 10 }, toNodeId: "spawn:W0N0" }),
      makeOp("mine:src:s3", "mine", 490, { sourceNodeId: "src:s3" }),
      makeOp("haul:src:s3->spawn:W0N0", "haul", 390, { supply: { at: "src:s3", rate: 10 }, toNodeId: "spawn:W0N0" })
    ];

    it("holds a bridge hauler across transient !upgrading ticks while a ctrl-supplied build op is active and !pureWire", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const m3 = makeCreep("m3", { work: 5, move: 1 }, "mine:src:s3");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:25,12:container", "build", 220, {
            site: { id: "W0N0:25,12:container", room: "W0N0" },
            supply: { at: "ctrl:c1", rate: 10 }
          })
        ]
      } as any;
      const moves = assignCreeps(makeAssignGraph([m2, m3, bridge]), plan);
      assert.isUndefined(moves.get(bridge), `reassigned bridge hauler to ${moves.get(bridge)}`);
    });

    it("releases a bridge hauler during !upgrading when the active build op is supplied by spawnNode", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const m3 = makeCreep("m3", { work: 5, move: 1 }, "mine:src:s3");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:22,27:tower", "build", 220, {
            site: { id: "W0N0:22,27:tower", room: "W0N0" },
            supply: { at: "spawn:W0N0", rate: 10 }
          })
        ]
      } as any;
      const moves = assignCreeps(makeAssignGraph([m2, m3, bridge]), plan);
      assert.isDefined(moves.get(bridge), "expected bridge hauler to be released for spawn-supplied build");
    });

    it("migrates a held bridge hauler between haul and roadHaul during !upgrading + ctrl-supplied build", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:25,12:container", "build", 220, {
            site: { id: "W0N0:25,12:container", room: "W0N0" },
            supply: { at: "ctrl:c1", rate: 10 }
          }),
          makeOp("roadHaul:spawn:W0N0->ctrl:c1", "roadHaul", 210, {
            supply: { at: "spawn:W0N0", rate: 10 },
            toNodeId: "ctrl:c1"
          })
        ]
      } as any;
      const moves = assignCreeps(makeAssignGraph([m2, bridge]), plan);
      assert.equal(moves.get(bridge), "roadHaul:spawn:W0N0->ctrl:c1");
    });

    it("releases a bridge hauler when neither upgrade nor ctrl-supplied build is active", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const m3 = makeCreep("m3", { work: 5, move: 1 }, "mine:src:s3");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = { tick: 2123, room: "W0N0", ops: baseOps } as any;
      const moves = assignCreeps(makeAssignGraph([m2, m3, bridge]), plan);
      assert.isDefined(moves.get(bridge), "expected bridge hauler to be released when idle");
    });

    it("releases a bridge hauler when pureWire is true and no bridge haul op exists", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const m3 = makeCreep("m3", { work: 5, move: 1 }, "mine:src:s3");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:25,12:container", "build", 220, {
            site: { id: "W0N0:25,12:container", room: "W0N0" },
            supply: { at: "ctrl:c1", rate: 10 }
          }),
          makeOp(
            "link:spawn:W0N0->ctrl:c1",
            "link",
            210,
            { supply: { at: "spawn:W0N0", rate: 10 }, toNodeId: "ctrl:c1" },
            { gives: [{ resource: "energy", at: "ctrl:c1", rate: 9.7 }] }
          )
        ]
      } as any;
      const moves = assignCreeps(makeAssignGraph([m2, m3, bridge]), plan);
      assert.isDefined(moves.get(bridge), "expected bridge hauler to be released under pureWire");
    });

    it("keepCrews does not retain a dropped bridge op as retiring while assignCreeps holds its crew", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const graph = makeAssignGraph([m2, bridge]);
      const prior: OpPlan = {
        tick: 2098,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("haul:spawn:W0N0->ctrl:c1", "haul", 200, {
            supply: { at: "spawn:W0N0", rate: 10 },
            toNodeId: "ctrl:c1"
          })
        ]
      } as any;
      const next: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:25,12:container", "build", 220, {
            site: { id: "W0N0:25,12:container", room: "W0N0" },
            supply: { at: "ctrl:c1", rate: 10 }
          })
        ]
      } as any;
      const merged = keepCrews(graph, next, prior);
      assert.isUndefined(
        merged.ops.find(o => o.id === "haul:spawn:W0N0->ctrl:c1"),
        "dropped bridge op must not be retained as retiring"
      );
      const moves = assignCreeps(graph, merged);
      assert.isUndefined(moves.get(bridge), "bridge hauler must keep its job across transient !upgrading ctrl build");
    });
  });
});
