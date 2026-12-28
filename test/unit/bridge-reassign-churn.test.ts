/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, keepCrews, planRoom } from "../../src/ops/planner";
import { NodeGraph, OpOf, OpPlan, WorldNode } from "../../src/ops/types";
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

function makeRcl6CtrlSiteGraph(opts: { ctrlBuffered: number; directCtrl?: boolean; creeps?: any[] }): NodeGraph {
  const { ctrlBuffered, directCtrl = false, creeps = [] } = opts;
  const storageObj: any = {
    structureType: constants.STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: "W0N0" },
    store: { energy: 40000, getFreeCapacity: () => 960000 }
  };
  const spawnNode: WorldNode = {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 40000,
    live: true,
    spawns: [{ name: "Spawn1", pos: { x: 25, y: 25, roomName: "W0N0" }, spawning: null }] as any,
    stores: [storageObj],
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
    bufferedEnergy: ctrlBuffered,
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
    x: directCtrl ? 25 : 40,
    y: directCtrl ? 11 : 25,
    spots: 3,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  const join = (a: WorldNode, b: WorldNode, dist: number): void => {
    a.edges[b.id] = { to: b.id, dist, steps: dist, roaded: false, swampTiles: 0 };
    b.edges[a.id] = { to: a.id, dist, steps: dist, roaded: false, swampTiles: 0 };
  };
  const sources = [src2, src3];
  const miningRoomOf: Record<string, string> = { [src2.id]: "W0N0", [src3.id]: "W0N0" };
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [src2.id]: src2,
    [src3.id]: src3
  };
  join(spawnNode, ctrlNode, 15);
  join(spawnNode, src2, directCtrl ? 5 : 15);
  join(spawnNode, src3, directCtrl ? 5 : 15);
  if (directCtrl) {
    src2.sourceCapEt = 20;
    src3.sourceCapEt = 20;
    const src4: WorldNode = {
      id: "src:s4",
      kind: "source",
      room: "W0N0",
      x: 25,
      y: 11,
      spots: 3,
      edges: {},
      bufferedEnergy: 500,
      live: true,
      controllerNodeId: ctrlNode.id,
      sourceCapEt: 10
    };
    nodes[src4.id] = src4;
    sources.push(src4);
    miningRoomOf[src4.id] = "W0N0";
    join(spawnNode, src4, 25);
    join(src4, ctrlNode, 6);
  }

  const openSite: any = {
    id: "site:25,12",
    structureType: constants.STRUCTURE_CONTAINER,
    progress: 1000,
    progressTotal: 5000,
    pos: { x: 25, y: 12, roomName: "W0N0" },
    room: { name: "W0N0" }
  };

  return {
    tick: 2123,
    roomName: "W0N0",
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: sources,
    relayNodes: [],
    openSites: [openSite],
    sitesById: { [openSite.id]: openSite },
    built: { extension: 40, storage: 1, spawn: 1, container: 0 },
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: [],
    rooms: {
      W0N0: {
        creeps,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1215000
      }
    },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf,
    hasStorage: true
  } as any;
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

    it("holds a bridge hauler across transient !upgrading ticks while a build op is active and !pureWire", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const m3 = makeCreep("m3", { work: 5, move: 1 }, "mine:src:s3");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:25,12:container", "build", 220, { site: { id: "W0N0:25,12:container", room: "W0N0" } })
        ]
      } as any;
      const moves = assignCreeps(makeAssignGraph([m2, m3, bridge]), plan);
      assert.isUndefined(moves.get(bridge), `reassigned bridge hauler to ${moves.get(bridge)}`);
    });

    it("migrates a held bridge hauler between haul and roadHaul during !upgrading + build", () => {
      const m2 = makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2");
      const bridge = makeCreep("bridge1", { carry: 5, move: 5 }, "haul:spawn:W0N0->ctrl:c1", 1483);
      const plan: OpPlan = {
        tick: 2123,
        room: "W0N0",
        ops: [
          ...baseOps,
          makeOp("build:W0N0:25,12:container", "build", 220, { site: { id: "W0N0:25,12:container", room: "W0N0" } }),
          makeOp("roadHaul:spawn:W0N0->ctrl:c1", "roadHaul", 210, {
            supply: { at: "spawn:W0N0", rate: 10 },
            toNodeId: "ctrl:c1"
          })
        ]
      } as any;
      const moves = assignCreeps(makeAssignGraph([m2, bridge]), plan);
      assert.equal(moves.get(bridge), "roadHaul:spawn:W0N0->ctrl:c1");
    });

    it("releases a bridge hauler when neither upgrade nor build is active", () => {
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
          makeOp("build:W0N0:25,12:container", "build", 220, { site: { id: "W0N0:25,12:container", room: "W0N0" } }),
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
          makeOp("build:W0N0:25,12:container", "build", 220, { site: { id: "W0N0:25,12:container", room: "W0N0" } })
        ]
      } as any;
      const merged = keepCrews(graph, next, prior);
      assert.isUndefined(
        merged.ops.find(o => o.id === "haul:spawn:W0N0->ctrl:c1"),
        "dropped bridge op must not be retained as retiring"
      );
      const moves = assignCreeps(graph, merged);
      assert.isUndefined(moves.get(bridge), "bridge hauler must keep its job across transient !upgrading build");
    });
  });

  describe("buildSupply hysteresis on ctrl-adjacent sites", () => {
    const baseCrew = () => [
      makeCreep("m2", { work: 5, move: 1 }, "mine:src:s2"),
      makeCreep("m3", { work: 5, move: 1 }, "mine:src:s3"),
      makeCreep("h2", { carry: 10, move: 10 }, "haul:src:s2->spawn:W0N0"),
      makeCreep("h3", { carry: 10, move: 10 }, "haul:src:s3->spawn:W0N0")
    ];

    const buildOpOf = (plan: OpPlan): OpOf<"build"> | undefined =>
      plan.ops.find((o): o is OpOf<"build"> => o.kind === "build" && !o.retiring);

    const priorWithSupply = (at: string): OpPlan =>
      ({
        tick: 2098,
        room: "W0N0",
        ops: [
          makeOp("build:W0N0:25,12:container", "build", 220, {
            site: {
              id: "W0N0:25,12:container",
              room: "W0N0",
              x: 25,
              y: 12,
              structureType: "container",
              cost: 5000,
              gainEt: 1,
              why: "test"
            },
            supply: { at, rate: 10 }
          })
        ]
      } as any);

    it("starts on ctrlNode when fresh and ctrl bufferedEnergy >= 100", () => {
      const plan = planRoom(makeRcl6CtrlSiteGraph({ ctrlBuffered: 150, creeps: baseCrew() }));
      assert.equal(buildOpOf(plan)?.inputs.supply.at, "ctrl:c1");
    });

    it("keeps ctrlNode when bufferedEnergy dips below 100 until it drains to 0", () => {
      const held = planRoom(
        makeRcl6CtrlSiteGraph({ ctrlBuffered: 50, creeps: baseCrew() }),
        priorWithSupply("ctrl:c1")
      );
      assert.equal(buildOpOf(held)?.inputs.supply.at, "ctrl:c1");

      const drained = planRoom(
        makeRcl6CtrlSiteGraph({ ctrlBuffered: 0, creeps: baseCrew() }),
        priorWithSupply("ctrl:c1")
      );
      assert.equal(buildOpOf(drained)?.inputs.supply.at, "spawn:W0N0");
    });

    it("keeps spawnNode when bufferedEnergy spikes above 100 without directCtrlEt > 5", () => {
      const held = planRoom(
        makeRcl6CtrlSiteGraph({ ctrlBuffered: 500, creeps: baseCrew() }),
        priorWithSupply("spawn:W0N0")
      );
      assert.equal(buildOpOf(held)?.inputs.supply.at, "spawn:W0N0");
    });

    it("switches from spawnNode to ctrlNode when directCtrlEt > 5", () => {
      const directCrew = [
        ...baseCrew(),
        makeCreep("m4", { work: 5, move: 1 }, "mine:src:s4"),
        makeCreep("h4", { carry: 5, move: 5 }, "haul:src:s4->ctrl:c1")
      ];
      const prior = priorWithSupply("spawn:W0N0");
      prior.ops.push(
        makeOp("haul:src:s4->ctrl:c1", "haul", 380, {
          supply: { at: "src:s4", rate: 10 },
          toNodeId: "ctrl:c1"
        })
      );
      const switched = planRoom(
        makeRcl6CtrlSiteGraph({ ctrlBuffered: 0, directCtrl: true, creeps: directCrew }),
        prior
      );
      assert.exists(
        switched.ops.find(
          o => (o.kind === "haul" || o.kind === "roadHaul") && o.id.includes("src:s4->ctrl:c1")
        ),
        "expected src:s4 to route directly to ctrl:c1"
      );
      assert.equal(buildOpOf(switched)?.inputs.supply.at, "ctrl:c1");
    });
  });
});
