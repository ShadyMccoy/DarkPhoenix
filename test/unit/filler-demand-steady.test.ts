import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { BODILESS } from "../../src/ops/kinds";
import { SPAWN_RATE } from "../../src/primitives";
import { opsPartCount, scoreSpawn } from "../../src/ops/ops";
import type { Op, OpOf } from "../../src/ops/contract";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    market: { getAllOrders: () => [], getHistory: () => [] },
    map: {
      getRoomLinearDistance: () => 1,
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) })
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeStorage(roomName: string, energy: number, x = 26, y = 26): StructureStorage {
  return {
    id: `stor_${roomName}`,
    structureType: "storage",
    pos: { x, y, roomName },
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, 1000000 - energy),
      getUsedCapacity: () => energy
    }
  } as unknown as StructureStorage;
}

function makeSource(id: string, x: number, y: number, room = "W0N0"): WorldNode {
  return {
    id,
    kind: "source",
    room,
    x,
    y,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${room}`,
    edges: {}
  } as unknown as WorldNode;
}

function makeLink(id: string, x: number, y: number, room = "W0N0"): StructureLink {
  return {
    id,
    structureType: "link",
    pos: { x, y, roomName: room },
    store: { energy: 0, getFreeCapacity: () => 800, getUsedCapacity: () => 0 }
  } as unknown as StructureLink;
}

function makeLiveCreep(
  name: string,
  job: string,
  body: { work: number; carry: number; move: number; claim?: number },
  room: string
) {
  const parts = [
    ...Array(body.work).fill({ type: "work", hits: 100 }),
    ...Array(body.carry).fill({ type: "carry", hits: 100 }),
    ...Array(body.move).fill({ type: "move", hits: 100 }),
    ...Array(body.claim ?? 0).fill({ type: "claim", hits: 100 })
  ];
  return {
    name,
    room: { name: room },
    body: parts,
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => body.carry * 50 },
    spawning: false,
    ticksToLive: 1400,
    getActiveBodyparts: (t: string) =>
      t === "work" ? body.work : t === "carry" ? body.carry : t === "move" ? body.move : t === "claim" ? body.claim ?? 0 : 0,
    memory: { job }
  };
}

function makeGraph(opts: {
  room?: string;
  rcl?: number;
  budget?: number;
  spawnCount?: number;
  storageEnergy?: number;
  openSites?: unknown[];
  extraSources?: number;
  creeps?: unknown[];
  neighbor?: { room: string; rcl: number; storageEnergy: number; dist: number };
  ctrlLinkRange?: number;
  extensions?: number;
  withSourceContainers?: boolean;
}): NodeGraph {
  const room = opts.room ?? "W0N0";
  const rcl = opts.rcl ?? 6;
  const budget = opts.budget ?? (rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : rcl >= 6 ? 2300 : 1800);
  const spawnCount = opts.spawnCount ?? 1;
  const storageEnergy = opts.storageEnergy ?? 5000;
  const extensions = opts.extensions ?? (rcl >= 8 ? 60 : rcl >= 7 ? 50 : rcl >= 6 ? 40 : 30);
  const stor = makeStorage(room, storageEnergy);
  const spawnLink = opts.ctrlLinkRange ? makeLink("sl", 25, 23, room) : undefined;
  const ctrlLink = opts.ctrlLinkRange ? makeLink("cl", 25, Math.max(1, 23 - opts.ctrlLinkRange), room) : undefined;
  const spawns = Array.from({ length: spawnCount }, (_, i) => ({
    id: `sp_${i}`,
    name: `Spawn${i}`,
    pos: { x: 25 + i, y: 25, roomName: room }
  }));
  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    bufferedEnergy: storageEnergy,
    piles: [],
    stores: [stor],
    link: spawnLink,
    spawns,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 25 - (opts.ctrlLinkRange ? opts.ctrlLinkRange + 2 : 12),
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    link: ctrlLink,
    controller: { level: rcl, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  const ctrlDist = opts.ctrlLinkRange ? opts.ctrlLinkRange + 2 : 12;
  spawnNode.edges[ctrlNode.id] = { dist: ctrlDist, steps: ctrlDist, roaded: false, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  const sources = [makeSource(`src:${room}:1`, 18, 25, room), makeSource(`src:${room}:2`, 32, 25, room)];
  for (let i = 0; i < (opts.extraSources ?? 0); i++) {
    const x = 10 + (i % 5) * 6;
    const y = 10 + Math.floor(i / 5) * 8;
    sources.push(makeSource(`src:${room}:x${i}`, x, y, room));
  }
  for (const s of sources) {
    if (opts.withSourceContainers) {
      s.stores = [
        {
          id: `cont_${s.id}`,
          structureType: "container",
          pos: { x: s.x, y: s.y, roomName: room },
          store: { energy: 0, getFreeCapacity: () => 2000, getUsedCapacity: () => 0 }
        } as unknown as StructureContainer
      ];
    }
    const d = Math.max(Math.abs(s.x - 25), Math.abs(s.y - 25));
    s.edges[spawnNode.id] = { dist: d, steps: d, roaded: true, tiles: 0 };
    s.edges[ctrlNode.id] = { dist: 20, steps: 20, roaded: false, tiles: 0 };
    spawnNode.edges[s.id] = s.edges[spawnNode.id];
    ctrlNode.edges[s.id] = s.edges[ctrlNode.id];
  }

  const banks: WorldNode[] = [];
  const controllerNodes: WorldNode[] = [ctrlNode];
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    ...Object.fromEntries(sources.map(s => [s.id, s]))
  };
  if (opts.neighbor) {
    const nBank: WorldNode = {
      id: `bank:${opts.neighbor.room}`,
      kind: "bank",
      room: opts.neighbor.room,
      x: 26,
      y: 26,
      bufferedEnergy: opts.neighbor.storageEnergy,
      inflowEt: 0,
      stores: [makeStorage(opts.neighbor.room, opts.neighbor.storageEnergy)],
      edges: {}
    } as unknown as WorldNode;
    const nCtrl: WorldNode = {
      id: `ctrl:${opts.neighbor.room}`,
      kind: "controller",
      room: opts.neighbor.room,
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: { level: opts.neighbor.rcl, ticksToDowngrade: 20000 },
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[nBank.id] = { dist: opts.neighbor.dist, steps: opts.neighbor.dist, roaded: false, tiles: 0 };
    banks.push(nBank);
    controllerNodes.push(nCtrl);
    nodes[nBank.id] = nBank;
    nodes[nCtrl.id] = nCtrl;
  }

  return {
    tick: 1000,
    roomName: room,
    rooms: {
      [room]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps: opts.creeps ?? [] }
    },
    spawnNode,
    controllerNode: ctrlNode,
    sourceNodes: sources,
    miningRoomOf: Object.fromEntries(sources.map(s => [s.id, room])),
    controllerNodes,
    relayNodes: [],
    banks,
    terminalTargets: [],
    nodes,
    built: { extension: extensions, storage: 1, tower: 2, container: 3, link: 6 },
    openSites: opts.openSites ?? [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount
  } as unknown as NodeGraph;
}

function staffCreepsFor(ops: Op[], room: string, skip = 0): unknown[] {
  const creeps: unknown[] = [];
  let left = skip;
  let seq = 0;
  for (const op of ops) {
    if (op.kind === "spawn" || BODILESS.includes(op.kind) || op.retiring) continue;
    for (let i = 0; i < op.target; i++) {
      if (left > 0) {
        left--;
        continue;
      }
      creeps.push(makeLiveCreep(`c_${seq++}`, op.id, op.body, room));
    }
  }
  return creeps;
}

function convergeCreeps(opts: Parameters<typeof makeGraph>[0], room: string, skip = 0): { base: ReturnType<typeof planRoom>; creeps: unknown[] } {
  let creeps: unknown[] = [];
  let base = planRoom(makeGraph({ ...opts, creeps }));
  for (let i = 0; i < 3; i++) {
    creeps = staffCreepsFor(base.ops, room, 0);
    base = planRoom(makeGraph({ ...opts, creeps }));
  }
  return { base, creeps: staffCreepsFor(base.ops, room, skip) };
}

function fillTarget(ops: Op[]): number {
  const fill = ops.find((o): o is OpOf<"fill"> => o.kind === "fill");
  const hire = fill ? ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === fill.id) : undefined;
  assert.isOk(fill, "expected fill op");
  assert.isOk(hire, "expected spawn:fill op");
  assert.equal(hire!.inputs.count, fill!.target, "fill target and spawn:fill inputs.count must match");
  return fill!.target;
}

describe("FILLER-DEMAND-STEADY", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("drops 2 -> 1 filler on a steady 1-spawn RCL6 room and updates expectedSpawnLoad and chains", () => {
    const base = planRoom(makeGraph({ rcl: 6 }));
    assert.equal(fillTarget(base.ops), 2, `baseline unstaffed plan should request 2 fillers (${base.chains.join(" | ")})`);

    const { base: full, creeps } = convergeCreeps({ rcl: 6 }, "W0N0");
    assert.equal(fillTarget(full.ops), 1, `steady room should drop to 1 filler (${full.chains.join(" | ")})`);
    const steady = planRoom(makeGraph({ rcl: 6, creeps }));
    const fHire = steady.ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === "fill:spawn:W0N0");
    assert.equal(fillTarget(steady.ops), 1, `steady room should stay at 1 filler (${steady.chains.join(" | ")})`);
    assert.isTrue(
      steady.chains.some(c => c.startsWith("filler: 1xF(")),
      `expected filler chain to show 1xF, got ${steady.chains.join(" | ")}`
    );
    const unstaffed = planRoom(makeGraph({ rcl: 6, creeps: staffCreepsFor(full.ops, "W0N0", 2) }));
    const oneFillerParts = opsPartCount(fHire!.inputs.body) / (scoreSpawn(fHire!.inputs.body, 1).arrivalTtl ?? 1);
    assert.approximately(
      unstaffed.expectedSpawnLoad - steady.expectedSpawnLoad,
      oneFillerParts,
      1e-6,
      "expectedSpawnLoad should drop by exactly one filler's spawnPartsEt"
    );
  });

  it("drops 2 -> 1 filler on a steady 1-spawn RCL5 room", () => {
    const base = planRoom(makeGraph({ rcl: 5 }));
    assert.equal(fillTarget(base.ops), 2);
    const { creeps } = convergeCreeps({ rcl: 5 }, "W0N0");
    const steady = planRoom(makeGraph({ rcl: 5, creeps }));
    assert.equal(fillTarget(steady.ops), 1, steady.chains.join(" | "));
  });

  it("keeps 2 fillers when openSites is non-empty", () => {
    const { creeps } = convergeCreeps({ rcl: 6 }, "W0N0");
    const plan = planRoom(
      makeGraph({
        rcl: 6,
        creeps,
        openSites: [
          {
            id: "site1",
            pos: { x: 20, y: 20, roomName: "W0N0" },
            structureType: "tower",
            progress: 0,
            progressTotal: 5000
          }
        ]
      })
    );
    assert.equal(fillTarget(plan.ops), 2, `openSites must keep 2 fillers (${plan.chains.join(" | ")})`);
  });

  it("keeps 2 fillers when spawnCount >= 2", () => {
    const { creeps } = convergeCreeps({ rcl: 7, spawnCount: 2 }, "W0N0");
    const steady = planRoom(makeGraph({ rcl: 7, spawnCount: 2, creeps }));
    assert.equal(fillTarget(steady.ops), 2, `multi-spawn room must keep 2 fillers (${steady.chains.join(" | ")})`);
  });

  it("keeps 2 fillers when multi-creep spawn deficit > 1", () => {
    const { creeps } = convergeCreeps({ rcl: 6 }, "W0N0", 2);
    const plan = planRoom(makeGraph({ rcl: 6, creeps }));
    assert.equal(fillTarget(plan.ops), 2, `deficit > 1 must keep 2 fillers (${plan.chains.join(" | ")})`);
  });

  it("keeps 2 fillers when spawnUsed > 0.48 * spawnCapPartsEt", () => {
    const { creeps } = convergeCreeps({ rcl: 6, extraSources: 10 }, "W0N0");
    const plan = planRoom(makeGraph({ rcl: 6, extraSources: 10, creeps }));
    const spawnCapPartsEt = SPAWN_RATE * 0.98;
    assert.isAbove(plan.expectedSpawnLoad, 0.48 * spawnCapPartsEt, "fixture must exceed 0.48 spawn load");
    assert.equal(fillTarget(plan.ops), 2, `high spawn load must keep 2 fillers (${plan.chains.join(" | ")})`);
  });

  it("frees filler body energyEt before planSend() in a yielding RCL8 1-spawn donor", () => {
    const opts = {
      room: "W1N1",
      rcl: 8,
      spawnCount: 1,
      storageEnergy: 0,
      withSourceContainers: true,
      neighbor: { room: "W0N0", rcl: 7, storageEnergy: 0, dist: 39 }
    };
    const { base: full } = convergeCreeps(opts, "W1N1");
    const withDeficit = planRoom(
      makeGraph({
        ...opts,
        creeps: staffCreepsFor(full.ops, "W1N1", 2)
      })
    );
    const deficitSend = withDeficit.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N0");
    assert.equal(fillTarget(withDeficit.ops), 2);
    assert.isOk(deficitSend, `expected send haul (${withDeficit.chains.join(" | ")})`);

    const steady = planRoom(makeGraph({ ...opts, creeps: staffCreepsFor(full.ops, "W1N1") }));
    const steadySend = steady.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N0");
    assert.equal(fillTarget(steady.ops), 1, steady.chains.join(" | "));
    assert.isOk(steadySend);
    assert.isAbove(
      steadySend!.score.gives[0].rate,
      deficitSend!.score.gives[0].rate + 0.4,
      `expected freed 0.533 e/t forwarded immediately (${withDeficit.chains.join(" | ")} vs ${steady.chains.join(" | ")})`
    );
  });
});
