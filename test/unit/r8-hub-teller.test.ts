/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, planRoom } from "../../src/ops/planner";
import { runLink, runTeller } from "../../src/ops/ops";
import { tellerBody } from "../../src/sizing";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  CLAIM,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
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
  if (dir === FIND_EXIT_BOTTOM) for (let x = 1; x <= 48; x++) out.push({ x, y: 49 } as RoomPosition);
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

function makeCreep(job: string | undefined, body: { work?: number; carry?: number; move?: number; claim?: number }): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  for (let i = 0; i < (body.claim ?? 0); i++) parts.push({ type: CLAIM });
  return {
    name: `${job ?? "idle"}_${Math.random().toString(36).slice(2, 7)}`,
    memory: job ? { job } : {},
    spawning: false,
    ticksToLive: 1400,
    room: { name: "W1N1" },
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

function toMap<T>(items: T[], keyOf: (item: T) => string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const item of items) out[keyOf(item)] = item;
  return out;
}

function buildRcl8HubGraph(opts: {
  energyAvailable: number;
  energyCapacityAvailable: number;
  banked: number;
  withFiller: boolean;
}): NodeGraph {
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    link: { pos: { x: 27, y: 25, roomName: "W1N1" } } as any,
    post: { x: 26, y: 24 },
    spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any, { pos: { x: 25, y: 21 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: opts.banked, getFreeCapacity: () => 1000000 - opts.banked }
      } as any
    ],
    bufferedEnergy: opts.banked
  });
  const ctrl = makeNode("ctrl:c0", "controller", "W1N1", 24, 12, {
    owned: true,
    link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const rNorth = makeNode("relay:north", "relay", "W1N1", 47, 12, {
    link: { pos: { x: 47, y: 12, roomName: "W1N1" } } as any
  });
  const rSouth = makeNode("relay:south", "relay", "W1N1", 24, 47, {
    link: { pos: { x: 24, y: 47, roomName: "W1N1" } } as any
  });
  const nCtrl = makeNode("ctrl:W1N2", "controller", "W1N2", 25, 14, { owned: false, reservedUntil: 4800 });
  const sCtrl = makeNode("ctrl:W1N0", "controller", "W1N0", 25, 38, { owned: false, reservedUntil: 4800 });

  const homeSrc = makeNode("src:h0", "source", "W1N1", 14, 21, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    ...(opts.withFiller ? {} : { link: { pos: { x: 16, y: 21, roomName: "W1N1" } } as any })
  });
  const homeSrc2 = makeNode("src:h1", "source", "W1N1", 39, 36, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const nSrcs = [
    makeNode("src:n0", "source", "W1N2", 15, 34, { controllerNodeId: nCtrl.id, sourceCapEt: 10 }),
    makeNode("src:n1", "source", "W1N2", 35, 26, { controllerNodeId: nCtrl.id, sourceCapEt: 10 })
  ];
  const sSrcs = [
    makeNode("src:s0", "source", "W1N0", 16, 16, { controllerNodeId: sCtrl.id, sourceCapEt: 10 }),
    makeNode("src:s1", "source", "W1N0", 34, 28, { controllerNodeId: sCtrl.id, sourceCapEt: 10 })
  ];

  join(spawn, ctrl, 12, true);
  join(homeSrc, spawn, 10, true);
  join(homeSrc, ctrl, 15, false);
  join(homeSrc2, spawn, 20, true);
  join(homeSrc2, ctrl, 28, false);
  join(spawn, nCtrl, 35, false);
  join(spawn, sCtrl, 35, false);
  for (const s of nSrcs) {
    join(s, spawn, 42, false);
    join(s, ctrl, 34, false);
    join(s, rNorth, 28, false);
  }
  for (const s of sSrcs) {
    join(s, spawn, 45, false);
    join(s, ctrl, 58, false);
    join(s, rSouth, 24, false);
  }

  const allSrcs = [homeSrc, homeSrc2, ...nSrcs, ...sSrcs];
  const creeps: any[] = [];
  if (opts.withFiller) {
    creeps.push(makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }));
    creeps.push(makeCreep(`mine:${homeSrc.id}`, { work: 5, move: 1 }));
    creeps.push(makeCreep(`roadHaul:${homeSrc.id}->${spawn.id}`, { carry: 6, move: 3 }));
  } else {
    creeps.push(makeCreep(`mine:${homeSrc.id}`, { work: 5, carry: 1, move: 1 }));
    creeps.push(makeCreep(`mine:${homeSrc2.id}`, { work: 5, move: 1 }));
    creeps.push(makeCreep(`roadHaul:${homeSrc2.id}->${spawn.id}`, { carry: 6, move: 3 }));
  }
  const miningRoomOf: Record<string, string> = {};
  for (const s of allSrcs) miningRoomOf[s.id] = "W1N1";

  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf,
    rooms: {
      W1N1: {
        rcl: 8,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: opts.energyAvailable,
        energyCapacityAvailable: opts.energyCapacityAvailable,
        creeps
      }
    },
    nodes: toMap([spawn, ctrl, nCtrl, sCtrl, rNorth, rSouth, ...allSrcs], n => n.id),
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl, nCtrl, sCtrl],
    sourceNodes: allSrcs,
    relayNodes: [rNorth, rSouth],
    openSites: [],
    sitesById: {},
    built: { spawn: 3, extension: 60, storage: 1, link: 4 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("V2-R8-HUB-TELLER unit invariants", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("sizes the post teller to 16C (800e) under multi-volley hub link flow when budget allows", () => {
    mockGame({ W1N2: FIND_EXIT_TOP, W1N0: FIND_EXIT_BOTTOM });
    const plan = planRoom(
      buildRcl8HubGraph({
        energyAvailable: 12900,
        energyCapacityAvailable: 12900,
        banked: 100000,
        withFiller: true
      })
    );
    const teller = plan.ops.find(o => o.kind === "haul" && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "spawn:W1N1");
    assert.isDefined(teller, "expected post teller op");
    assert.deepEqual(teller!.body, tellerBody(55, 12900));
    assert.equal(teller!.body.carry, 16);
  });

  it("preserves cold-recovery 6C (300e) post teller when extensions and storage are empty without a filler", () => {
    mockGame({ W1N2: FIND_EXIT_TOP, W1N0: FIND_EXIT_BOTTOM });
    const plan = planRoom(
      buildRcl8HubGraph({
        energyAvailable: 300,
        energyCapacityAvailable: 12900,
        banked: 0,
        withFiller: false
      })
    );
    const teller = plan.ops.find(o => o.kind === "haul" && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "spawn:W1N1");
    assert.isDefined(teller, "expected cold-recovery teller op");
    assert.deepEqual(teller!.body, tellerBody(10, 300));
    assert.equal(teller!.body.carry, 6);
  });

  it("does not reassign mobile WORK+CARRY creeps onto a stationary post teller op", () => {
    mockGame({ W1N2: FIND_EXIT_TOP, W1N0: FIND_EXIT_BOTTOM });
    const graph = buildRcl8HubGraph({
      energyAvailable: 12900,
      energyCapacityAvailable: 12900,
      banked: 100000,
      withFiller: true
    });
    const plan: OpPlan = planRoom(graph);
    const idleBuilder = makeCreep("build:old_site", { work: 10, carry: 10, move: 20 });
    graph.rooms.W1N1.creeps.push(idleBuilder);
    const moves = assignCreeps(graph, plan);
    assert.notEqual(
      moves.get(idleBuilder),
      "haul:spawn:W1N1->spawn:W1N1",
      "idle mobile builder hijacked stationary post teller op"
    );
  });

  it("drains spawn.link into bank when spawn.link is on cooldown > 1 even if ctrl.link wants energy", () => {
    mockGame({}, 1000);
    const store = (energy: number, cap: number) => ({
      energy,
      getFreeCapacity: () => cap - energy,
      getCapacity: () => cap
    });
    const link = { id: "sl", structureType: "link", pos: { x: 27, y: 25, roomName: "W1N1" }, cooldown: 5, store: store(776, 800) };
    const bank = { id: "st", structureType: STRUCTURE_STORAGE, pos: { x: 25, y: 23, roomName: "W1N1" }, store: store(50000, 1000000) };
    const intents: string[] = [];
    const creep = {
      pos: { x: 26, y: 24, roomName: "W1N1" },
      room: { name: "W1N1" },
      memory: {},
      store: store(0, 800),
      ticksToLive: 1000,
      withdraw: (t: any) => (intents.push(`withdraw ${t.id}`), OK),
      transfer: (t: any) => (intents.push(`transfer ${t.id}`), OK)
    };
    const hub = { room: "W1N1", id: "spawn:W1N1", link, stores: [bank], refills: [], linkInflowEt: 100 };
    const ctrl = { linkFed: true, link: { id: "cl", structureType: "link", pos: { x: 23, y: 14, roomName: "W1N1" }, store: store(0, 800) } };
    runTeller(hub as any, ctrl as any, creep as any);
    assert.deepEqual(intents, ["withdraw sl"], "teller should drain spawn.link while on cooldown instead of stalling relays");
  });

  it("pre-loads spawn.link during cooldown when no relays feed the hub", () => {
    mockGame({}, 1000);
    const store = (energy: number, cap: number) => ({
      energy,
      getFreeCapacity: () => cap - energy,
      getCapacity: () => cap
    });
    const link = { id: "sl", structureType: "link", pos: { x: 27, y: 25, roomName: "W1N1" }, cooldown: 5, store: store(300, 800) };
    const bank = { id: "st", structureType: STRUCTURE_STORAGE, pos: { x: 25, y: 23, roomName: "W1N1" }, store: store(50000, 1000000) };
    const intents: string[] = [];
    const creep = {
      pos: { x: 26, y: 24, roomName: "W1N1" },
      room: { name: "W1N1" },
      memory: {},
      store: store(0, 300),
      ticksToLive: 1000,
      withdraw: (t: any, _r: any, n?: number) => (intents.push(`withdraw ${t.id}:${n ?? "all"}`), OK),
      transfer: (t: any) => (intents.push(`transfer ${t.id}`), OK)
    };
    const hub = { room: "W1N1", id: "spawn:W1N1", link, stores: [bank], refills: [], linkInflowEt: 0 };
    const ctrl = { linkFed: true, link: { id: "cl", structureType: "link", pos: { x: 23, y: 14, roomName: "W1N1" }, store: store(300, 800) } };
    runTeller(hub as any, ctrl as any, creep as any);
    assert.deepEqual(intents, ["withdraw st:all"], "non-relayed teller should pre-load spawn.link to full during cooldown");
  });

  it("prevents two relays from firing into the same target link on the same tick", () => {
    mockGame({}, 1000);
    const store = (energy: number, cap: number) => ({
      energy,
      getFreeCapacity: () => cap - energy,
      getCapacity: () => cap
    });
    const sent: number[] = [];
    const targetLink = { id: "hub_link", structureType: "link", pos: { x: 27, y: 25, roomName: "W1N1" }, store: store(0, 800) };
    const r1 = {
      id: "r1",
      structureType: "link",
      pos: { x: 47, y: 12, roomName: "W1N1" },
      cooldown: 0,
      store: store(800, 800),
      transferEnergy: (_t: any, n: number) => (sent.push(n), OK)
    };
    const r2 = {
      id: "r2",
      structureType: "link",
      pos: { x: 24, y: 47, roomName: "W1N1" },
      cooldown: 0,
      store: store(800, 800),
      transferEnergy: (_t: any, n: number) => (sent.push(n), OK)
    };
    runLink({ id: "relay:1", kind: "relay", link: r1 } as any, { id: "spawn:W1N1", kind: "spawn", link: targetLink } as any);
    runLink({ id: "relay:2", kind: "relay", link: r2 } as any, { id: "spawn:W1N1", kind: "spawn", link: targetLink } as any);
    assert.deepEqual(sent, [800], `expected second relay to wait 1 tick instead of colliding (${sent.join(", ")})`);
  });
});
