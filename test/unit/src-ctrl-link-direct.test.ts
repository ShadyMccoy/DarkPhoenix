/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, ERR_NO_PATH, MOVE, RESOURCE_ENERGY, STRUCTURE_STORAGE, WORK } = constants;

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }, room = "W1N1"): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: room },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = false): void {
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
  return {
    id,
    kind,
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    ...extra
  };
}

interface FixtureOpts {
  rcl: number;
  budget: number;
  linkedCount?: number;
  crampedCtrlLink?: boolean;
  climbingNeighbor?: boolean;
}

function buildGraph({
  rcl,
  budget,
  linkedCount = 1,
  crampedCtrlLink = false,
  climbingNeighbor = false
}: FixtureOpts): NodeGraph {
  (global as any).Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => {
          if (x === 0 || x === 49 || y === 0 || y === 49) return 1;
          if (crampedCtrlLink && Math.max(Math.abs(x - 25), Math.abs(y - 12)) === 1) {
            return x === 24 && y === 12 ? 0 : 1;
          }
          return 0;
        }
      })
    }
  };

  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    link: { pos: { x: 27, y: 25, roomName: "W1N1" } } as any,
    post: { x: 26, y: 24 },
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: 2000, getFreeCapacity: () => 998000 }
      } as any
    ],
    bufferedEnergy: 2000
  });
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 10, {
    owned: true,
    link: { pos: { x: 25, y: 12, roomName: "W1N1" } } as any,
    controller: { level: rcl, ticksToDowngrade: 50000 } as any
  });
  const src0 = makeNode("src:0", "source", "W1N1", 15, 25, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10
  });
  const linkedSources = Array.from({ length: linkedCount }, (_, i) =>
    makeNode(`src:${i + 1}`, "source", "W1N1", 40, 10 + i * 10, {
      controllerNodeId: ctrl.id,
      sourceCapEt: 10,
      link: { pos: { x: 38, y: 10 + i * 10, roomName: "W1N1" } } as any
    })
  );

  join(spawn, ctrl, 15, true);
  join(src0, spawn, 10, true);
  join(src0, ctrl, 22, false);
  for (let i = 0; i < linkedSources.length; i++) {
    join(linkedSources[i], spawn, 14 + i * 2, true);
    join(linkedSources[i], ctrl, 15 + i * 2, false);
  }

  const nodes: Record<string, WorldNode> = {
    [spawn.id]: spawn,
    [ctrl.id]: ctrl,
    [src0.id]: src0
  };
  for (const s of linkedSources) nodes[s.id] = s;

  const banks: WorldNode[] = [];
  const controllerNodes: WorldNode[] = [ctrl];
  if (climbingNeighbor) {
    const nCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, {
      owned: true,
      controller: { level: 6, ticksToDowngrade: 50000 } as any
    });
    const nBank = makeNode("bank:W2N1", "bank", "W2N1", 25, 23, { bufferedEnergy: 0 });
    join(spawn, nBank, 50, false);
    nodes[nCtrl.id] = nCtrl;
    nodes[nBank.id] = nBank;
    banks.push(nBank);
    controllerNodes.push(nCtrl);
  }

  const creeps = [
    makeCreep(`mine:${src0.id}`, { work: 5, move: 3 }),
    makeCreep(`roadHaul:${src0.id}->${spawn.id}`, { carry: 6, move: 3 }),
    makeCreep(`haul:${spawn.id}->${spawn.id}`, { carry: 6 }),
    makeCreep(`fill:${spawn.id}`, { carry: 8, move: 8 }),
    ...linkedSources.map(s => makeCreep(`mine:${s.id}`, { work: 5, carry: 1, move: 3 }))
  ];
  const allSrcs = [src0, ...linkedSources];
  const miningRoomOf: Record<string, string> = {};
  for (const s of allSrcs) miningRoomOf[s.id] = "W1N1";

  return {
    tick: 1000,
    roomName: "W1N1",
    rooms: { W1N1: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps } },
    nodes,
    sourceNodes: allSrcs,
    miningRoomOf,
    controllerNodes,
    relayNodes: [],
    banks,
    spawnNode: spawn,
    controllerNode: ctrl,
    hasStorage: true,
    built: { extension: rcl >= 8 ? 60 : rcl >= 7 ? 50 : 40, link: 2 + linkedCount, storage: 1, spawn: 1 },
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

describe("SRC-CTRL-LINK-DIRECT", () => {
  let prevGame: any;

  beforeEach(() => {
    Object.assign(global as any, constants);
    prevGame = (global as any).Game;
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("emits src.link -> ctrl.link directly when spawn is covered, !yieldToClimbing, and ctrlLink has headroom", () => {
    for (const [rcl, budget] of [
      [6, 2300],
      [7, 5600]
    ]) {
      const plan = planRoom(buildGraph({ rcl, budget }));
      const src1Links = plan.ops.filter(o => o.kind === "link" && o.inputs.supply.at === "src:1");
      assert.deepEqual(
        src1Links.map(o => o.inputs.toNodeId),
        ["ctrl:W1N1"],
        `RCL${rcl}: expected src:1 to link directly to ctrl:W1N1 instead of ${src1Links
          .map(o => o.inputs.toNodeId)
          .join(", ")}`
      );
    }
  });

  it("keeps src.link -> spawn.link when yieldToClimbing is true", () => {
    const plan = planRoom(buildGraph({ rcl: 8, budget: 12900, climbingNeighbor: true }));
    const src1Links = plan.ops.filter(o => o.kind === "link" && o.inputs.supply.at === "src:1");
    assert.deepEqual(
      src1Links.map(o => o.inputs.toNodeId),
      ["spawn:W1N1"]
    );
  });

  it("keeps src.link -> spawn.link when rcl8CtrlFull is true", () => {
    const plan = planRoom(buildGraph({ rcl: 8, budget: 12900 }));
    const src1Links = plan.ops.filter(o => o.kind === "link" && o.inputs.supply.at === "src:1");
    assert.deepEqual(
      src1Links.map(o => o.inputs.toNodeId),
      ["spawn:W1N1"]
    );
  });

  it("keeps additional src.link -> spawn.link when ctrlLink lacks headroom", () => {
    const plan = planRoom(buildGraph({ rcl: 6, budget: 2300, linkedCount: 2, crampedCtrlLink: true }));
    const src1Links = plan.ops.filter(o => o.kind === "link" && o.inputs.supply.at === "src:1");
    const src2Links = plan.ops.filter(o => o.kind === "link" && o.inputs.supply.at === "src:2");
    assert.deepEqual(
      src1Links.map(o => o.inputs.toNodeId),
      ["ctrl:W1N1"]
    );
    assert.deepEqual(
      src2Links.map(o => o.inputs.toNodeId),
      ["spawn:W1N1"]
    );
  });
});
