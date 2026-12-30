/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_STORAGE,
  STRUCTURE_TERMINAL,
  WORK
} = constants;

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  return { prevGame: g.Game };
}

function mockGame(time = 1000): void {
  (global as any).Game = {
    time,
    cpu: { getUsed: () => 0 },
    rooms: {
      W0N0: { name: "W0N0", findExitTo: () => ERR_NO_PATH, find: () => [] }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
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
    memory: { job, arrived: true },
    spawning: false,
    ticksToLive: 1400,
    room: { name: "W0N0" },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = true): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0 };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function buildHubGraph(opts: {
  rcl: 7 | 8;
  budget: number;
  storageEnergy: number;
  terminalEnergy: number;
  linkedSourceCount: 0 | 1 | 2;
}): NodeGraph {
  const stores: any[] = [
    {
      structureType: STRUCTURE_STORAGE,
      pos: { x: 25, y: 23 },
      store: { [RESOURCE_ENERGY]: opts.storageEnergy, getFreeCapacity: () => 1000000 - opts.storageEnergy }
    }
  ];
  const terminal =
    opts.terminalEnergy > 0
      ? ({
          structureType: STRUCTURE_TERMINAL,
          pos: { x: 26, y: 23 },
          store: {
            [RESOURCE_ENERGY]: opts.terminalEnergy,
            getFreeCapacity: () => 300000 - opts.terminalEnergy
          }
        } as any)
      : undefined;
  const spawn = makeNode("spawn:W0N0", "spawn", "W0N0", 25, 25, {
    link: { pos: { x: 27, y: 25, roomName: "W0N0" } } as any,
    post: { x: 26, y: 24 },
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores,
    ...(terminal ? { terminal } : {}),
    bufferedEnergy: opts.storageEnergy
  });
  const ctrl = makeNode("ctrl:c0", "controller", "W0N0", 24, 7, {
    owned: true,
    link: { pos: { x: 24, y: 7, roomName: "W0N0" } } as any,
    controller: { level: opts.rcl, ticksToDowngrade: 50000 } as any
  });
  const s0 = makeNode("src:s0", "source", "W0N0", 14, 21, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    ...(opts.linkedSourceCount >= 1 ? { link: { pos: { x: 16, y: 21, roomName: "W0N0" } } as any } : {})
  });
  const s1 = makeNode("src:s1", "source", "W0N0", 39, 36, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    ...(opts.linkedSourceCount >= 2 ? { link: { pos: { x: 37, y: 36, roomName: "W0N0" } } as any } : {})
  });
  const sources = [s0, s1];
  join(spawn, ctrl, 21, true);
  join(s0, spawn, 12, true);
  join(s0, ctrl, 18, false);
  join(s1, spawn, 18, true);
  join(s1, ctrl, 32, false);

  const creeps: any[] = [makeCreep("fill:spawn:W0N0", { carry: 6, move: 6 })];
  for (const s of sources) {
    creeps.push(makeCreep(`mine:${s.id}`, { work: 5, carry: 1, move: 1 }));
  }

  return {
    tick: 1000,
    roomName: "W0N0",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [s0.id]: "W0N0", [s1.id]: "W0N0" },
    rooms: {
      W0N0: {
        rcl: opts.rcl,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: opts.budget,
        energyCapacityAvailable: opts.budget,
        creeps
      }
    },
    nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [s0.id]: s0, [s1.id]: s1 },
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: sources,
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      spawn: 1,
      extension: opts.rcl === 8 ? 60 : 50,
      storage: 1,
      terminal: opts.terminalEnergy > 0 ? 1 : 0,
      link: 2 + opts.linkedSourceCount
    },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("hub teller sizing follows actual outbound spawn->ctrl link flow", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
    mockGame();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("sizes teller to 16C when spawnLinkInEt=0 but terminal-fed outbound spawn->ctrl link exceeds 20 e/t", () => {
    const plan = planRoom(
      buildHubGraph({
        rcl: 7,
        budget: 5600,
        storageEnergy: 65000,
        terminalEnergy: 200000,
        linkedSourceCount: 0
      })
    );
    const outLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "spawn:W0N0");
    assert.isDefined(outLink, "expected outbound spawn->ctrl link op");
    assert.isAbove(outLink!.inputs.supply.rate, 20, "expected high-flow outbound link");

    const teller = plan.ops.find(
      o => o.kind === "haul" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "spawn:W0N0"
    );
    assert.isDefined(teller, "expected post teller op");
    assert.deepEqual(teller!.body, { work: 0, carry: 16, move: 0 });
  });

  it("sizes teller to 16C when inbound links and outbound spawn->ctrl link each stay <= 20 e/t but sum > 20 e/t", () => {
    const plan = planRoom(
      buildHubGraph({
        rcl: 7,
        budget: 5600,
        storageEnergy: 500,
        terminalEnergy: 0,
        linkedSourceCount: 1
      })
    );
    const inFlow = plan.ops
      .filter(o => o.kind === "link" && o.inputs.toNodeId === "spawn:W0N0")
      .reduce((s, o) => s + o.inputs.supply.rate, 0);
    const outLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "spawn:W0N0");
    assert.isDefined(outLink, "expected outbound spawn->ctrl link op");
    assert.isAtMost(inFlow, 20, "expected low-flow inbound link");
    assert.isAtMost(outLink!.inputs.supply.rate, 20, "expected low-flow outbound link");
    assert.isAbove(inFlow + outLink!.inputs.supply.rate, 20, "expected combined serial hub flow > 20 e/t");

    const teller = plan.ops.find(
      o => o.kind === "haul" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "spawn:W0N0"
    );
    assert.isDefined(teller, "expected post teller op");
    assert.deepEqual(teller!.body, { work: 0, carry: 16, move: 0 });
  });

  it("keeps teller at 4C when inbound=0 and outbound spawn->ctrl link is <= 20 e/t", () => {
    const plan = planRoom(
      buildHubGraph({
        rcl: 7,
        budget: 5600,
        storageEnergy: 500,
        terminalEnergy: 0,
        linkedSourceCount: 0
      })
    );
    const outLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "spawn:W0N0");
    assert.isDefined(outLink, "expected outbound spawn->ctrl link op");
    assert.isAtMost(outLink!.inputs.supply.rate, 20, "expected low-flow outbound link");

    const teller = plan.ops.find(
      o => o.kind === "haul" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "spawn:W0N0"
    );
    assert.isDefined(teller, "expected post teller op");
    assert.deepEqual(teller!.body, { work: 0, carry: 4, move: 0 });
  });
});
