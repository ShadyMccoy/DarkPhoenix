/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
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
  RESOURCE_ENERGY,
  STRUCTURE_LINK,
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

function mockGame(exitMap: Record<string, number>): void {
  (global as any).Game = {
    time: 33207,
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

function makeCreep(
  job: string,
  body: { work?: number; carry?: number; move?: number; claim?: number },
  ttl = 1400
): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  for (let i = 0; i < (body.claim ?? 0); i++) parts.push({ type: CLAIM });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: ttl,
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

function buildRcl6Colony(opts: {
  storageEnergy?: number;
  energyAvailable?: number;
  expiringHaulTtl?: number;
  openSites?: any[];
  src3ToCtrl?: boolean;
}) {
  const {
    storageEnergy = 0,
    energyAvailable = 300,
    expiringHaulTtl = 1400,
    openSites = [],
    src3ToCtrl = false
  } = opts;
  const budget = 2300;
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
      } as any
    ],
    bufferedEnergy: storageEnergy
  });
  const ctrl = makeNode("ctrl:000c", "controller", "W1N1", 24, 12, {
    owned: true,
    link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const rEast = makeNode("relay:47,12", "relay", "W1N1", 47, 12, {
    link: { pos: { x: 47, y: 12, roomName: "W1N1" } } as any
  });
  const rSouth = makeNode("relay:24,47", "relay", "W1N1", 24, 47, {
    link: { pos: { x: 24, y: 47, roomName: "W1N1" } } as any
  });

  const nCtrl = makeNode("ctrl:W1N2", "controller", "W1N2", 25, 25, { owned: false, reservedUntil: 36000 });
  const eCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 36000 });
  const sCtrl = makeNode("ctrl:W1N0", "controller", "W1N0", 25, 25, { owned: false, reservedUntil: 36000 });
  const wCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, { owned: false, reservedUntil: 36000 });

  const s0 = makeNode("src:h0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s1 = makeNode("src:h1", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s2 = makeNode("src:n0", "source", "W1N2", 12, 42, { controllerNodeId: nCtrl.id, sourceCapEt: 10 });
  const s3 = makeNode("src:n1", "source", "W1N2", 38, 42, { controllerNodeId: nCtrl.id, sourceCapEt: 10 });
  const s4 = makeNode("src:e0", "source", "W0N1", 8, 12, { controllerNodeId: eCtrl.id, sourceCapEt: 10 });
  const s5 = makeNode("src:s0", "source", "W1N0", 25, 22, { controllerNodeId: sCtrl.id, sourceCapEt: 10 });
  const s6 = makeNode("src:w0", "source", "W2N1", 40, 25, { controllerNodeId: wCtrl.id, sourceCapEt: 10 });

  join(spawn, ctrl, 10, true);
  join(s0, spawn, 10, true);
  join(s0, ctrl, 18);
  join(s1, spawn, 20, true);
  join(s1, ctrl, 25);
  join(s2, spawn, 28);
  join(s2, ctrl, 36);
  join(s3, spawn, 47);
  join(s3, ctrl, 34);
  join(s4, spawn, 37);
  join(s4, ctrl, 35);
  join(s4, rEast, 15);
  join(s5, spawn, 43);
  join(s5, ctrl, 54);
  join(s5, rSouth, 29);
  join(s6, spawn, 44);
  join(s6, ctrl, 44);
  join(spawn, nCtrl, 40);
  join(spawn, eCtrl, 40);
  join(spawn, sCtrl, 40);
  join(spawn, wCtrl, 44);

  const sources = [s0, s1, s2, s3, s4, s5, s6];
  const creeps: any[] = [
    makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }, expiringHaulTtl),
    makeCreep(`mine:${s0.id}`, { work: 5, move: 1 }, expiringHaulTtl),
    makeCreep(`roadHaul:${s0.id}->${spawn.id}`, { carry: 6, move: 3 }),
    makeCreep(`mine:${s1.id}`, { work: 5, move: 1 }),
    makeCreep(`roadHaul:${s1.id}->${spawn.id}`, { carry: 10, move: 5 }, expiringHaulTtl),
    makeCreep(`mine:${s2.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s2.id}->${spawn.id}`, { carry: 16, move: 16 }, expiringHaulTtl),
    makeCreep(`mine:${s3.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s3.id}->${src3ToCtrl ? ctrl.id : spawn.id}`, { carry: 14, move: 14 }),
    makeCreep(`mine:${s4.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s4.id}->${rEast.id}`, { carry: 8, move: 8 }),
    makeCreep(`mine:${s5.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s5.id}->${rSouth.id}`, { carry: 14, move: 14 }),
    makeCreep(`mine:${s6.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s6.id}->${ctrl.id}`, { carry: 18, move: 18 })
  ];

  const miningRoomOf: Record<string, string> = {};
  for (const s of sources) miningRoomOf[s.id] = "W1N1";

  const graph: NodeGraph = {
    tick: 33207,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf,
    rooms: {
      W1N1: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable,
        energyCapacityAvailable: budget,
        creeps
      }
    },
    nodes: toMap([spawn, ctrl, rEast, rSouth, nCtrl, eCtrl, sCtrl, wCtrl, ...sources], n => n.id),
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl, nCtrl, eCtrl, sCtrl, wCtrl],
    sourceNodes: sources,
    relayNodes: [rEast, rSouth],
    openSites,
    sitesById: {},
    built: { spawn: 1, extension: 40, storage: 1, link: 3 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };

  return { graph, ctrl, rSouth, s3, s5 };
}

describe("R6-RELAY-PIN-HYST: standing relay pinning and direct-ctrl hysteresis", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
    mockGame({
      W0N1: FIND_EXIT_RIGHT,
      W2N1: FIND_EXIT_LEFT,
      W1N2: FIND_EXIT_TOP,
      W1N0: FIND_EXIT_BOTTOM
    });
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("keeps a standing-relay source pinned on relay(24,47) across transient dueShortfallEt and non-light site dips instead of bumping to 18C->spawn", () => {
    const base = buildRcl6Colony({ storageEnergy: 5000, energyAvailable: 2300 });
    const basePlan: OpPlan = planRoom(base.graph);
    const baseS5 = basePlan.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === base.s5.id
    );
    assert.equal(baseS5?.inputs.toNodeId, base.rSouth.id, "expected s5 on relay(24,47) in steady baseline");

    // Transient dueShortfallEt spike (expiring haulers + empty storage -> dueShortfallEt > 20 e/t).
    const dipped = buildRcl6Colony({
      storageEnergy: 0,
      energyAvailable: 300,
      expiringHaulTtl: 60
    });
    const dippedPlan = planRoom(dipped.graph, basePlan);
    const dippedS5 = dippedPlan.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === dipped.s5.id
    );
    assert.equal(
      dippedS5?.inputs.toNodeId,
      dipped.rSouth.id,
      `transient dueShortfallEt dip bumped s5 off standing relay(24,47) onto ${dippedS5?.inputs.toNodeId} (${dippedS5?.body.carry}C)`
    );

    // Non-light construction site (link/extension) with !closerToCtrl on south remote s5.
    const siteColony = buildRcl6Colony({
      storageEnergy: 5000,
      energyAvailable: 2300,
      openSites: [
        {
          id: "siteLink",
          structureType: STRUCTURE_LINK,
          pos: { x: 2, y: 12, roomName: "W1N1" },
          progress: 0,
          progressTotal: 5000
        } as any
      ]
    });
    const sitePlan = planRoom(siteColony.graph, basePlan);
    const siteS5 = sitePlan.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === siteColony.s5.id
    );
    assert.equal(
      siteS5?.inputs.toNodeId,
      siteColony.rSouth.id,
      `non-light site bumped south s5 off standing relay(24,47) onto ${siteS5?.inputs.toNodeId} (${siteS5?.body.carry}C)`
    );
  });

  it("stabilizes src3@W1N2 on 14C->ctrl across 2C reserve target=1 bill spikes and expiring-creep dueShortfallEt waves", () => {
    const base = buildRcl6Colony({ storageEnergy: 5000, energyAvailable: 2300 });
    const basePlan: OpPlan = planRoom(base.graph);

    // Simulate all 4 remote controllers crossing below 3500t simultaneously (2C reserve ops target=1)
    // plus expiring haulers/miners with empty storage.
    const jittered = buildRcl6Colony({
      storageEnergy: 0,
      energyAvailable: 300,
      expiringHaulTtl: 80,
      src3ToCtrl: true
    });
    for (const c of jittered.graph.controllerNodes) {
      if (!c.owned) c.reservedUntil = 33207 + 2000;
    }
    const planWithReserves = planRoom(jittered.graph, basePlan);
    const s3First = planWithReserves.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === jittered.s3.id
    );
    assert.equal(
      s3First?.inputs.toNodeId,
      jittered.ctrl.id,
      `expected src3 to route 14C->ctrl despite 2C reserve target=1 inflation, got ${s3First?.inputs.toNodeId} (${s3First?.body.carry}C)`
    );

    // Feed that plan back as prior (now wasDirectCtrl=true with 4 reserve target=1 spawn ops in prior):
    // src3 must stay on 14C->ctrl instead of whipping back to 20C->spawn.
    const planNext = planRoom(jittered.graph, planWithReserves);
    const s3Next = planNext.ops.find(
      (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === jittered.s3.id
    );
    assert.equal(
      s3Next?.inputs.toNodeId,
      jittered.ctrl.id,
      `src3 flickered back from 14C->ctrl to ${s3Next?.inputs.toNodeId} (${s3Next?.body.carry}C) on reserve bill spike`
    );
    assert.isAtMost(s3Next?.body.carry ?? 99, 14, "src3 should keep compact 14C->ctrl body");
  });

  it("falls back to spawn when a standing relay loses ctrlLink capacity or spawn truly lacks energy with no later direct source", () => {
    const base = buildRcl6Colony({ storageEnergy: 5000, energyAvailable: 2300 });
    const basePlan: OpPlan = planRoom(base.graph);

    const highShortfallSite = (keepSouthLink: boolean) => {
      const col = buildRcl6Colony({
        storageEnergy: 0,
        energyAvailable: 300,
        expiringHaulTtl: 60,
        openSites: [
          {
            id: "siteLink",
            structureType: STRUCTURE_LINK,
            pos: { x: 2, y: 12, roomName: "W1N1" },
            progress: 0,
            progressTotal: 5000
          } as any
        ]
      });
      // Expire the remaining remote haulers too so dueGuardEt pushes spawnReserveTarget above 40 e/t.
      for (const c of col.graph.rooms.W1N1.creeps) {
        if (String(c.memory.job).startsWith("haul:") || String(c.memory.job).startsWith("mine:")) {
          c.ticksToLive = 60;
        }
      }
      if (!keepSouthLink) delete col.rSouth.link;
      return planRoom(col.graph, basePlan).ops.find(
        (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === col.s5.id
      );
    };

    assert.equal(highShortfallSite(true)?.inputs.toNodeId, base.rSouth.id, "standing relay keeps s5 pinned");
    assert.equal(highShortfallSite(false)?.inputs.toNodeId, "spawn:W1N1", "destroyed relay falls back to spawn");
  });
});
