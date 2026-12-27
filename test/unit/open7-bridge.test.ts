/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, WORK } = constants;

type Body = { work?: number; carry?: number; move?: number };

function makeCreep(job: string, body: Body, ttl = 1400): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: ttl,
    room: { name: "W0N0" },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function makeOp(id: string, body: Body, target: number, extra: any = {}): any {
  return {
    id,
    kind: id.split(":")[0],
    body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0 },
    target,
    priority: 100,
    replaceLead: 0,
    inputs: {},
    score: { gives: [] },
    ...extra
  };
}

function southSourcesGraph(creeps: any[], ctrlBuffered = 0): NodeGraph {
  const spawn: WorldNode = {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    spawns: [{ id: "sp1" } as any],
    walks: { sp1: { "src:s1": 15, "src:s2": 15, "ctrl:c1": 15 } }
  };
  const s1: WorldNode = {
    id: "src:s1",
    kind: "source",
    room: "W0N0",
    x: 10,
    y: 40,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    controllerNodeId: "ctrl:c1"
  };
  const s2: WorldNode = {
    id: "src:s2",
    kind: "source",
    room: "W0N0",
    x: 40,
    y: 40,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    controllerNodeId: "ctrl:c1"
  };
  const ctrl: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W0N0",
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: ctrlBuffered,
    owned: true,
    controller: { ticksToDowngrade: 20000 } as any
  };
  const join = (a: WorldNode, b: WorldNode, d: number): void => {
    a.edges[b.id] = { to: b.id, dist: d, steps: d, roaded: false, swampTiles: 0 };
    b.edges[a.id] = { to: a.id, dist: d, steps: d, roaded: false, swampTiles: 0 };
  };
  join(s1, spawn, 15);
  join(s2, spawn, 15);
  join(s1, ctrl, 27);
  join(s2, ctrl, 27);
  join(spawn, ctrl, 15);
  return {
    roomName: "W0N0",
    tick: 460,
    rooms: {
      W0N0: {
        name: "W0N0",
        rcl: 1,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        creeps
      }
    },
    nodes: { [spawn.id]: spawn, [s1.id]: s1, [s2.id]: s2, [ctrl.id]: ctrl },
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: [s1, s2],
    relayNodes: [],
    miningRoomOf: { [s1.id]: "W0N0", [s2.id]: "W0N0" },
    openSites: [],
    damagedRoads: [],
    built: {},
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>()
  } as any;
}

describe("OPEN-7: dual-source bridge cold start", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = { rooms: {}, map: {} };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  const MINER: Body = { work: 2, carry: 1, move: 1 };
  const HAULER: Body = { carry: 3, move: 3 };
  const UPGRADER: Body = { work: 2, carry: 1, move: 1 };

  describe("bridge sizing before first upgrader spawns", () => {
    const staffedSources = (): any[] => [
      ...Array.from({ length: 3 }, () => makeCreep("mine:src:s1", MINER)),
      ...Array.from({ length: 2 }, () => makeCreep("haul:src:s1->spawn:W0N0", HAULER)),
      ...Array.from({ length: 3 }, () => makeCreep("mine:src:s2", MINER)),
      ...Array.from({ length: 2 }, () => makeCreep("haul:src:s2->spawn:W0N0", HAULER))
    ];

    it("plans at least one spawn->ctrl bridge hauler when sinkBurn is 0 and no controller pile exists", () => {
      const plan = planRoom(southSourcesGraph(staffedSources(), 0));
      const bridge = plan.ops.find(o => o.id === "haul:spawn:W0N0->ctrl:c1");
      assert.isDefined(bridge, "expected bridge haul op before first upgrader spawns");
      assert.isAtLeast(bridge!.target, 1);
    });

    it("still omits the bridge hauler when a standing pile at the controller covers initial burn", () => {
      const plan = planRoom(southSourcesGraph(staffedSources(), 5000));
      const bridge = plan.ops.find(o => o.id === "haul:spawn:W0N0->ctrl:c1");
      assert.isUndefined(bridge, "standing pile at controller should cover initial bridge demand");
    });
  });

  describe("pickSpawn bridge-vs-upgrader starvation guard", () => {
    function pickBridgeQueue(opts: {
      spawnBuffered?: number;
      ctrlBuffered?: number;
      ticksToDowngrade?: number;
      directCtrl?: boolean;
      upgraders?: number;
    }): string | undefined {
      const {
        spawnBuffered = 0,
        ctrlBuffered = 0,
        ticksToDowngrade = 20000,
        directCtrl = false,
        upgraders = 1
      } = opts;
      const ops = [
        makeOp("mine:src:s1", MINER, 3, { priority: 500, inputs: { sourceNodeId: "src:s1", sourceRate: 10 } }),
        makeOp("haul:src:s1->spawn:W0N0", HAULER, 2, {
          priority: 400,
          inputs: { supply: { at: "src:s1" }, toNodeId: "spawn:W0N0", dist: 15 },
          score: { gives: [{ good: "energy", at: "spawn:W0N0", rate: 10 }] }
        }),
        makeOp("mine:src:s2", MINER, 3, { priority: 490, inputs: { sourceNodeId: "src:s2", sourceRate: 10 } }),
        makeOp(directCtrl ? "haul:src:s2->ctrl:c1" : "haul:src:s2->spawn:W0N0", HAULER, 2, {
          priority: 390,
          inputs: { supply: { at: "src:s2" }, toNodeId: directCtrl ? "ctrl:c1" : "spawn:W0N0", dist: 15 },
          score: { gives: [{ good: "energy", at: directCtrl ? "ctrl:c1" : "spawn:W0N0", rate: 10 }] }
        }),
        makeOp("haul:spawn:W0N0->ctrl:c1", HAULER, 2, {
          priority: 200,
          inputs: { supply: { at: "spawn:W0N0" }, toNodeId: "ctrl:c1", dist: 15 },
          score: { gives: [{ good: "energy", at: "ctrl:c1", rate: 9.4 }] }
        }),
        makeOp("upgrade:ctrl:c1", UPGRADER, 9, {
          priority: 100,
          inputs: { supply: { at: "ctrl:c1" } },
          score: { gives: [{ good: "control", at: "ctrl:c1", rate: 18 }] }
        })
      ];
      const creeps = [
        ...Array.from({ length: 3 }, () => makeCreep("mine:src:s1", MINER)),
        ...Array.from({ length: 2 }, () => makeCreep("haul:src:s1->spawn:W0N0", HAULER)),
        ...Array.from({ length: 3 }, () => makeCreep("mine:src:s2", MINER)),
        ...Array.from({ length: 2 }, () =>
          makeCreep(directCtrl ? "haul:src:s2->ctrl:c1" : "haul:src:s2->spawn:W0N0", HAULER)
        ),
        makeCreep("haul:spawn:W0N0->ctrl:c1", HAULER),
        ...Array.from({ length: upgraders }, () => makeCreep("upgrade:ctrl:c1", UPGRADER))
      ];
      const graph: any = {
        roomName: "W0N0",
        rooms: { W0N0: { creeps, rcl: 1, energyAvailable: 300, energyCapacityAvailable: 300 } },
        relayNodes: [],
        nodes: {
          "src:s1": { kind: "source", room: "W0N0" },
          "src:s2": { kind: "source", room: "W0N0" },
          "spawn:W0N0": { kind: "spawn", room: "W0N0", bufferedEnergy: spawnBuffered }
        },
        spawnNode: { id: "spawn:W0N0", bufferedEnergy: spawnBuffered },
        controllerNode: { id: "ctrl:c1", bufferedEnergy: ctrlBuffered, controller: { ticksToDowngrade } }
      };
      const pick = pickSpawn(graph, { ops } as any);
      return pick?.ready ? pick.op?.id : undefined;
    }

    it("pauses extra spawn-fed upgraders when neither spawn nor controller has buffered surplus", () => {
      assert.isUndefined(
        pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0 }),
        "must let spawn overflow so the standing bridge hauler can depart"
      );
    });

    it("still spawns the first upgrader (have === 0) with zero buffered energy", () => {
      assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, upgraders: 0 }), "upgrade:ctrl:c1");
    });

    it("resumes extra upgraders once surplus buffers at spawn or controller, on downgrade risk, or with direct ctrl inflow", () => {
      assert.equal(pickBridgeQueue({ spawnBuffered: 150, ctrlBuffered: 0 }), "haul:spawn:W0N0->ctrl:c1");
      assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 300 }), "upgrade:ctrl:c1");
      assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, ticksToDowngrade: 1000 }), "upgrade:ctrl:c1");
      assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, directCtrl: true }), "upgrade:ctrl:c1");
    });
  });
});
