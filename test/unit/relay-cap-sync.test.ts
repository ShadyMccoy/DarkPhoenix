/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeBestRelaySpot, RelayCandidateLeg } from "../../src/ops/placement";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
  FIND_EXIT_LEFT,
  FIND_EXIT_RIGHT,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_STORAGE,
  WORK
} = constants;

const cheb = (ax: number, ay: number, bx: number, by: number): number =>
  Math.max(Math.abs(ax - bx), Math.abs(ay - by));

function plainTerrain() {
  return {
    get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
  };
}

function exitTilesFor(dir: number): RoomPosition[] {
  const out: RoomPosition[] = [];
  if (dir === FIND_EXIT_BOTTOM) for (let x = 14; x <= 38; x++) out.push({ x, y: 49 } as RoomPosition);
  if (dir === FIND_EXIT_LEFT) for (let y = 21; y <= 29; y++) out.push({ x: 0, y } as RoomPosition);
  if (dir === FIND_EXIT_RIGHT) for (let y = 10; y <= 40; y++) out.push({ x: 49, y } as RoomPosition);
  return out;
}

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

describe("V2-RELAY-CAP-SYNC: relay capacity alignment and separation", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {
        W1N1: {
          name: "W1N1",
          findExitTo: (rn: string) =>
            rn === "W1N0" ? FIND_EXIT_BOTTOM : rn === "W0N1" ? FIND_EXIT_RIGHT : rn === "W2N1" ? FIND_EXIT_LEFT : ERR_NO_PATH,
          find: (dir: number) => exitTilesFor(dir)
        }
      },
      map: {
        getRoomTerrain: () => plainTerrain()
      }
    };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("places the RCL7 south relay at range <= 32 from ctrlLink so both 10 e/t south sources fit under 0.8 * (800 / r)", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12, {
      owned: true,
      link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any
    });
    const graph = {
      roomName: "W1N1",
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      occupiedPositions: new Set<number>(),
      spawnNode: spawn,
      controllerNode: ctrl,
      sourceNodes: [],
      relayNodes: []
    } as unknown as NodeGraph;

    const legs: RelayCandidateLeg[] = [
      { entryX: 24, entryY: 49, destId: ctrl.id, destX: ctrl.x, destY: ctrl.y, destLinkX: 23, destLinkY: 14, flowEt: 10 },
      { entryX: 24, entryY: 49, destId: ctrl.id, destX: ctrl.x, destY: ctrl.y, destLinkX: 23, destLinkY: 14, flowEt: 10 }
    ];

    const spot = computeBestRelaySpot(graph, legs);
    assert.isNotNull(spot, "expected a relay spot for two south remote sources");
    const linkRange = cheb(spot!.x, spot!.y, 23, 14);
    const plannerCapEt = 0.8 * (800 / linkRange);
    assert.isAtMost(
      linkRange,
      32,
      `south relay placed at (${spot!.x},${spot!.y}) has range ${linkRange} (> 32), planner cap ${plannerCapEt.toFixed(2)} e/t < 20`
    );
    assert.isAtLeast(plannerCapEt, 20, "planner cap at chosen relay tile must admit both 10 e/t legs");

    // Verify end-to-end parity with planRoom using the placed relay tile.
    const budget = 5600;
    const sp = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any],
      stores: [
        {
          structureType: STRUCTURE_STORAGE,
          pos: { x: 25, y: 27 },
          store: { [RESOURCE_ENERGY]: 40000, getFreeCapacity: () => 960000 }
        } as any
      ],
      bufferedEnergy: 40000
    });
    const ct = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12, {
      owned: true,
      link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any,
      controller: { ticksToDowngrade: 50000 } as any
    });
    const relay = makeNode(`relay:${spot!.x},${spot!.y}`, "relay", "W1N1", spot!.x, spot!.y, {
      link: { pos: { x: spot!.x, y: spot!.y, roomName: "W1N1" } } as any
    });
    const sCtrl = makeNode("ctrl:W1N0", "controller", "W1N0", 25, 38, { owned: false, reservedUntil: 4800 });
    const h0 = makeNode("src:h0", "source", "W1N1", 14, 21, { controllerNodeId: ct.id, sourceCapEt: 10 });
    const s0 = makeNode("src:s0", "source", "W1N0", 16, 16, { controllerNodeId: sCtrl.id, sourceCapEt: 10 });
    const s1 = makeNode("src:s1", "source", "W1N0", 34, 28, { controllerNodeId: sCtrl.id, sourceCapEt: 10 });

    join(sp, ct, 12, true);
    join(sp, h0, 11, true);
    join(h0, ct, 15, true);
    join(sp, sCtrl, 40);
    join(sp, relay, cheb(sp.x, sp.y, relay.x, relay.y));
    join(s0, sp, 44);
    join(s0, ct, 54);
    join(s0, relay, 29);
    join(s1, sp, 69);
    join(s1, ct, 79);
    join(s1, relay, 58);

    const sources = [h0, s0, s1];
    const nodes: Record<string, WorldNode> = {};
    for (const n of [sp, ct, sCtrl, relay, ...sources]) nodes[n.id] = n;
    const planGraph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      miningRoomOf: { "src:h0": "W1N1", "src:s0": "W1N1", "src:s1": "W1N1" },
      rooms: {
        W1N1: {
          rcl: 7,
          rclProgress: 0,
          rclProgressTotal: 1000000,
          energyAvailable: budget,
          energyCapacityAvailable: budget,
          creeps: [
            makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
            makeCreep("mine:src:h0", { work: 5, move: 1 }),
            makeCreep("roadHaul:src:h0->spawn:W1N1", { carry: 6, move: 3 })
          ]
        }
      },
      nodes,
      spawnNode: sp,
      controllerNode: ct,
      controllerNodes: [ct, sCtrl],
      sourceNodes: sources,
      relayNodes: [relay],
      openSites: [],
      sitesById: {},
      built: { spawn: 2, extension: 50, storage: 1, link: 2 },
      hasStorage: true,
      containerPositions: new Set(),
      labPositions: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      damagedRoads: []
    };

    const plan = planRoom(planGraph);
    const relayed = plan.ops.filter(
      (o): o is OpOf<"haul"> =>
        (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.toNodeId === relay.id
    );
    assert.sameMembers(
      relayed.map(o => o.inputs.supply.at),
      ["src:s0", "src:s1"],
      `expected both south sources routed to relay(${spot!.x},${spot!.y}) at range ${linkRange}`
    );
  });

  it("prefers an uncovered corridor (west) over duplicating already-covered south/east relays", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12);
    const southRelay = makeNode("relay:south", "relay", "W1N1", 24, 46);
    const eastRelay = makeNode("relay:east", "relay", "W1N1", 47, 12);
    const graph = {
      roomName: "W1N1",
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      occupiedPositions: new Set<number>(),
      spawnNode: spawn,
      controllerNode: ctrl,
      sourceNodes: [],
      relayNodes: [southRelay, eastRelay]
    } as unknown as NodeGraph;

    const legs: RelayCandidateLeg[] = [
      { entryX: 24, entryY: 49, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 24, entryY: 49, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 0, entryY: 25, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 0, entryY: 21, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 0.94 }
    ];

    const spot = computeBestRelaySpot(graph, legs);
    assert.isNotNull(spot, "expected a relay spot for the uncovered west corridor");
    assert.isAtMost(
      spot!.x,
      5,
      `expected next relay on uncovered west corridor, got (${spot!.x},${spot!.y})`
    );
    for (const r of [southRelay, eastRelay]) {
      assert.isAbove(
        cheb(spot!.x, spot!.y, r.x, r.y),
        6,
        `new relay (${spot!.x},${spot!.y}) too close to existing relay (${r.x},${r.y})`
      );
    }
  });

  it("enforces minimum separation from existing relays even when all corridors are covered (overflow)", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12);
    const eastRelay = makeNode("relay:east", "relay", "W1N1", 47, 12);
    const graph = {
      roomName: "W1N1",
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      occupiedPositions: new Set<number>(),
      spawnNode: spawn,
      controllerNode: ctrl,
      sourceNodes: [],
      relayNodes: [eastRelay]
    } as unknown as NodeGraph;

    const legs: RelayCandidateLeg[] = [
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 27, destLinkY: 25, flowEt: 10 }
    ];

    const spot = computeBestRelaySpot(graph, legs);
    assert.isNotNull(spot, "expected an overflow relay spot when east has 30 e/t un-relayed");
    assert.isAbove(
      cheb(spot!.x, spot!.y, eastRelay.x, eastRelay.y),
      6,
      `overflow relay (${spot!.x},${spot!.y}) must stay > 6 tiles from existing relay (${eastRelay.x},${eastRelay.y})`
    );
  });
});
