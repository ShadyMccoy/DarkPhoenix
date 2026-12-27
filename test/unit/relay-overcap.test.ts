/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { runLink } from "../../src/ops/ops";
import { LINK_PAYLOAD_CARRY } from "../../src/primitives";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  FIND_EXIT_LEFT,
  FIND_EXIT_RIGHT,
  FIND_EXIT_TOP,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  STRUCTURE_STORAGE,
  WORK
} = constants;

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  return { prevGame: g.Game };
}

function exitTilesFor(dir: number): RoomPosition[] {
  const out: RoomPosition[] = [];
  if (dir === FIND_EXIT_TOP) for (let x = 1; x <= 48; x++) out.push({ x, y: 0 } as RoomPosition);
  if (dir === FIND_EXIT_LEFT) for (let y = 1; y <= 48; y++) out.push({ x: 0, y } as RoomPosition);
  if (dir === FIND_EXIT_RIGHT) for (let y = 1; y <= 48; y++) out.push({ x: 49, y } as RoomPosition);
  return out;
}

function mockGame(exitMap: Record<string, number>, time = 1000): void {
  (global as any).Game = {
    time,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: (rn: string) => exitMap[rn] ?? ERR_NO_PATH,
        find: (dir: number) => exitTilesFor(dir)
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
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
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function makeLink(id: string, x: number, y: number, energy: number, cooldown = 0): any {
  const link: any = {
    id,
    pos: { x, y, roomName: "W1N1" },
    cooldown,
    store: {
      [RESOURCE_ENERGY]: energy,
      getCapacity: () => 800,
      getFreeCapacity: () => 800 - link.store[RESOURCE_ENERGY]
    }
  };
  link.transferEnergy = (target: any, amount: number) => {
    if (link.cooldown !== 0 || amount <= 0 || amount > link.store[RESOURCE_ENERGY]) return -6;
    if (amount > target.store.getFreeCapacity(RESOURCE_ENERGY)) return -8;
    link.store[RESOURCE_ENERGY] -= amount;
    target.store[RESOURCE_ENERGY] += amount;
    return OK;
  };
  return link;
}

function buildGraph(rcl: 7 | 8): NodeGraph {
  const budget = rcl === 8 ? 12900 : 5600;
  const spawns =
    rcl === 8
      ? [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any, { pos: { x: 25, y: 21 } } as any]
      : [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any];
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    link: { pos: { x: 27, y: 25, roomName: "W1N1" } } as any,
    post: { x: 26, y: 24 },
    spawns,
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: 80000, getFreeCapacity: () => 920000 }
      } as any
    ],
    bufferedEnergy: 80000
  });
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 10, {
    owned: true,
    link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const relay = makeNode("relay:47,12", "relay", "W1N1", 47, 12, {
    link: { pos: { x: 47, y: 12, roomName: "W1N1" } } as any
  });
  const homeSrc = makeNode("src:h0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const diagCtrl = makeNode("ctrl:W0N2", "controller", "W0N2", 25, 25, { owned: false, reservedUntil: 4800 });
  // Dist 50 to relay vs 76 direct to spawn/ctrl: previously spawned 20C-21C (>16C link capacity).
  const diagSrc = makeNode("src:diag", "source", "W0N2", 38, 12, { controllerNodeId: diagCtrl.id, sourceCapEt: 10 });

  join(spawn, ctrl, 15);
  join(spawn, relay, 22);
  join(spawn, homeSrc, 10);
  join(homeSrc, ctrl, 18);
  join(spawn, diagCtrl, 60);
  join(spawn, diagSrc, 76);
  join(diagSrc, ctrl, 76);
  join(diagSrc, relay, 50);

  const sources = [homeSrc, diagSrc];
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawn, ctrl, relay, diagCtrl, ...sources]) nodes[n.id] = n;
  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { "src:h0": "W1N1", "src:diag": "W1N1" },
    rooms: {
      W1N1: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: [
          makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
          makeCreep("mine:src:h0", { work: 5, move: 1 }),
          makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 }),
          makeCreep("mine:src:diag", { work: 5, move: 1 }, "W0N2")
        ]
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl, diagCtrl],
    sourceNodes: sources,
    relayNodes: [relay],
    openSites: [],
    sitesById: {},
    built: { spawn: spawns.length, extension: rcl === 8 ? 60 : 50, storage: 1, link: 3 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

describe("RELAY-OVERCAP-HOTPOTATO unit contracts", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("RCL8 scoreRelayLeg caps relay haulers at <=16C (800e link capacity) and splits long routes instead of 21C over-cap", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT });
    const plan = planRoom(buildGraph(8));
    const haulDiag = plan.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:diag"
    );
    assert.isDefined(haulDiag, "expected haul op for remote src:diag");
    assert.equal(haulDiag!.inputs.toNodeId, "relay:47,12", "expected src:diag to route through relay:47,12");
    assert.isAtMost(
      haulDiag!.body.carry,
      LINK_PAYLOAD_CARRY,
      `RCL8 relay hauler carry (${haulDiag!.body.carry}C) must not exceed 16C (800e link capacity)`
    );
    assert.equal(haulDiag!.target, 2, "expected long dist=50 RCL8 relay route to split into 2 balanced <=16C haulers");
  });

  it("RCL7 scoreRelayLeg keeps single-hauler sizing when spawn-tight instead of doubling creep count", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT });
    const plan = planRoom(buildGraph(7));
    const haulDiag = plan.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:diag"
    );
    assert.isDefined(haulDiag, "expected haul op for remote src:diag at RCL7");
    assert.equal(haulDiag!.inputs.toNodeId, "relay:47,12");
    assert.equal(haulDiag!.target, 1, "expected RCL7 to keep single-hauler sizing without doubling creeps/iCPU");
  });

  it("runLink fires >=600e relay volleys into empty spawnLink and partially filled ctrlLink without trapping mod-800 remainders", () => {
    mockGame({});
    const relayLink = makeLink("relay_l", 47, 12, 600);
    const spawnLink = makeLink("spawn_l", 27, 25, 0);
    const relayNode = makeNode("relay:47,12", "relay", "W1N1", 47, 12, { link: relayLink });
    const spawnNode = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, { link: spawnLink });

    const r1 = runLink(relayNode, spawnNode);
    assert.equal(r1.gave[0].amount, Math.round(600 * 0.97), "relay holding 600e must fire into empty spawnLink");
    assert.equal(relayLink.store[RESOURCE_ENERGY], 0);

    // Below RELAY_SHOT_MIN (500e < 600e): still waits to avoid spamming small shots.
    relayLink.store[RESOURCE_ENERGY] = 500;
    spawnLink.store[RESOURCE_ENERGY] = 0;
    const r2 = runLink(relayNode, spawnNode);
    assert.equal(r2.gave[0].amount, 0, "relay holding <600e must wait rather than spamming small shots");

    // Relay->ctrlLink with ctrlLink holding 100e (free=700 >= 600) and relay holding 700e must fire.
    const ctrlLink = makeLink("ctrl_l", 23, 12, 100);
    const ctrlNode = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 10, { link: ctrlLink });
    relayLink.store[RESOURCE_ENERGY] = 700;
    const r3 = runLink(relayNode, ctrlNode);
    assert.equal(r3.gave[0].amount, 700 - Math.ceil(700 * 0.03), "relay holding >=600e must fire into ctrlLink with >=600e free");
    assert.equal(relayLink.store[RESOURCE_ENERGY], 0);
  });
});
