import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { BODILESS } from "../../src/ops/kinds";
import { SPAWN_RATE } from "../../src/primitives";
import { scoreSpawn } from "../../src/ops/ops";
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

function fillInfo(ops: Op[]): { target: number; body: { work: number; carry: number; move: number }; spawn: OpOf<"spawn">; fill: OpOf<"fill"> } {
  const fill = ops.find((o): o is OpOf<"fill"> => o.kind === "fill");
  const spawn = fill ? ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === fill.id) : undefined;
  assert.isOk(fill, "expected fill op");
  assert.isOk(spawn, "expected spawn:fill op");
  assert.equal(spawn!.inputs.count, fill!.target, "fill target and spawn:fill inputs.count must match");
  assert.deepEqual(spawn!.inputs.body, fill!.body, "fill body and spawn:fill inputs.body must match");
  assert.deepEqual(fill!.inputs.crew.body, fill!.body, "fill crew body and fill body must match");
  return { target: fill!.target, body: fill!.body, spawn: spawn!, fill: fill! };
}

function fillTarget(ops: Op[]): number {
  return fillInfo(ops).target;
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
    const steadyFill = fillInfo(steady.ops);
    assert.equal(steadyFill.target, 1, `steady room should stay at 1 filler (${steady.chains.join(" | ")})`);
    assert.isTrue(
      steady.chains.some(c => c.startsWith(`filler: 1xF(${steadyFill.body.carry}C)`)),
      `expected filler chain to show 1xF(${steadyFill.body.carry}C), got ${steady.chains.join(" | ")}`
    );
    const unstaffed = planRoom(makeGraph({ rcl: 6, creeps: staffCreepsFor(full.ops, "W0N0", 2) }));
    const unstaffedFill = fillInfo(unstaffed.ops);
    assert.approximately(
      unstaffed.expectedSpawnLoad - steady.expectedSpawnLoad,
      unstaffedFill.spawn.score.spawnPartsEt - steadyFill.spawn.score.spawnPartsEt,
      1e-6,
      "expectedSpawnLoad should drop by exact spawn:fill spawnPartsEt delta"
    );
    assert.equal(
      steadyFill.fill.replaceLead,
      (scoreSpawn(steadyFill.body, steadyFill.spawn.inputs.walk).deliveryTicks ?? 0) + 10,
      "replaceLead should match trimmed filler body"
    );
  });

  it("drops 2 -> 1 filler on a steady 1-spawn RCL5 room", () => {
    const base = planRoom(makeGraph({ rcl: 5 }));
    assert.equal(fillTarget(base.ops), 2);
    const { creeps } = convergeCreeps({ rcl: 5 }, "W0N0");
    const steady = planRoom(makeGraph({ rcl: 5, creeps }));
    assert.equal(fillTarget(steady.ops), 1, steady.chains.join(" | "));
  });

  it("trims steady 1-spawn RCL8 donor (W1N0) filler body from 8C8M to 4C4M", () => {
    const opts = {
      room: "W1N0",
      rcl: 8,
      spawnCount: 1,
      storageEnergy: 0,
      ctrlLinkRange: 10,
      withSourceContainers: true,
      neighbor: { room: "W0N0", rcl: 7, storageEnergy: 0, dist: 39 }
    };
    const { base: full } = convergeCreeps(opts, "W1N0");
    const steady = planRoom(makeGraph({ ...opts, creeps: staffCreepsFor(full.ops, "W1N0") }));
    const info = fillInfo(steady.ops);
    assert.equal(info.target, 1, steady.chains.join(" | "));
    assert.deepEqual(info.body, { work: 0, carry: 4, move: 4 }, steady.chains.join(" | "));
    assert.isTrue(
      steady.chains.some(c => c.startsWith("filler: 1xF(4C)")),
      `expected filler: 1xF(4C), got ${steady.chains.join(" | ")}`
    );
  });

  it("trims steady 1-spawn RCL7 room (W0N0, extCap=100) to 5C5M instead of 4C4M when fillDemandEt falls in (13.33, 15.63]", () => {
    const opts = {
      room: "W0N0",
      rcl: 7,
      spawnCount: 1,
      storageEnergy: 50000,
      ctrlLinkRange: 10,
      withSourceContainers: true
    };
    const { base: full } = convergeCreeps(opts, "W0N0");
    const steady = planRoom(makeGraph({ ...opts, creeps: staffCreepsFor(full.ops, "W0N0") }));
    const info = fillInfo(steady.ops);
    assert.equal(info.target, 1, steady.chains.join(" | "));
    assert.deepEqual(info.body, { work: 0, carry: 5, move: 5 }, steady.chains.join(" | "));
    assert.isTrue(
      steady.chains.some(c => c.startsWith("filler: 1xF(5C)")),
      `expected filler: 1xF(5C), got ${steady.chains.join(" | ")}`
    );
  });

  it("keeps 2x 8C8M fillers when openSites is non-empty", () => {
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
    const info = fillInfo(plan.ops);
    assert.equal(info.target, 2, `openSites must keep 2 fillers (${plan.chains.join(" | ")})`);
    assert.deepEqual(info.body, { work: 0, carry: 8, move: 8 }, "openSites must keep 8C8M");
  });

  it("keeps 2x 8C8M fillers when spawnCount >= 2", () => {
    const { creeps } = convergeCreeps({ rcl: 7, spawnCount: 2 }, "W0N0");
    const steady = planRoom(makeGraph({ rcl: 7, spawnCount: 2, creeps }));
    const info = fillInfo(steady.ops);
    assert.equal(info.target, 2, `multi-spawn room must keep 2 fillers (${steady.chains.join(" | ")})`);
    assert.deepEqual(info.body, { work: 0, carry: 8, move: 8 }, "multi-spawn must keep 8C8M");
  });

  it("keeps 2x 8C8M fillers when multi-creep spawn deficit > 1", () => {
    const { creeps } = convergeCreeps({ rcl: 6 }, "W0N0", 2);
    const plan = planRoom(makeGraph({ rcl: 6, creeps }));
    const info = fillInfo(plan.ops);
    assert.equal(info.target, 2, `deficit > 1 must keep 2 fillers (${plan.chains.join(" | ")})`);
    assert.deepEqual(info.body, { work: 0, carry: 8, move: 8 }, "deficit > 1 must keep 8C8M");
  });

  it("keeps 2x 8C8M fillers when spawnUsed > 0.48 * spawnCapPartsEt", () => {
    const { creeps } = convergeCreeps({ rcl: 6, extraSources: 10 }, "W0N0");
    const plan = planRoom(makeGraph({ rcl: 6, extraSources: 10, creeps }));
    const spawnCapPartsEt = SPAWN_RATE * 0.98;
    assert.isAbove(plan.expectedSpawnLoad, 0.48 * spawnCapPartsEt, "fixture must exceed 0.48 spawn load");
    const info = fillInfo(plan.ops);
    assert.equal(info.target, 2, `high spawn load must keep 2 fillers (${plan.chains.join(" | ")})`);
    assert.deepEqual(info.body, { work: 0, carry: 8, move: 8 }, "high spawn load must keep 8C8M");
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

  it("stays at 1 trimmed filler when only one op (upgrade) has deficit = 2", () => {
    const opts = {
      room: "W0N0",
      rcl: 7,
      spawnCount: 1,
      storageEnergy: 50000,
      ctrlLinkRange: 10,
      withSourceContainers: true
    };
    const { base: full } = convergeCreeps(opts, "W0N0");
    const up = full.ops.find(o => o.kind === "upgrade");
    assert.isOk(up, "expected upgrade op");
    const creeps: unknown[] = [];
    let seq = 0;
    for (const op of full.ops) {
      if (op.kind === "spawn" || BODILESS.includes(op.kind) || op.retiring) continue;
      const n = op.id === up!.id ? Math.max(0, op.target - 2) : op.target;
      for (let i = 0; i < n; i++) {
        creeps.push(makeLiveCreep(`c_${seq++}`, op.id, op.body, "W0N0"));
      }
    }
    const plan = planRoom(makeGraph({ ...opts, creeps }));
    const info = fillInfo(plan.ops);
    assert.equal(info.target, 1, `single-op deficit must stay at 1 filler (${plan.chains.join(" | ")})`);
    assert.isBelow(info.body.carry, 8, `single-op deficit must stay trimmed, got ${info.body.carry}C${info.body.move}M`);
  });

  it("stays at 1 trimmed filler when multiple ops are only expiring inside replaceLead", () => {
    const { base: full } = convergeCreeps({ rcl: 6 }, "W0N0");
    const creeps: unknown[] = [];
    let seq = 0;
    let marked = 0;
    for (const op of full.ops) {
      if (op.kind === "spawn" || BODILESS.includes(op.kind) || op.retiring) continue;
      for (let i = 0; i < op.target; i++) {
        const c = makeLiveCreep(`c_${seq++}`, op.id, op.body, "W0N0");
        if (i === 0 && op.kind !== "fill" && marked < 2) {
          c.ticksToLive = 10;
          marked++;
        }
        creeps.push(c);
      }
    }
    assert.equal(marked, 2, "expected 2 distinct ops expiring inside replaceLead");
    const plan = planRoom(makeGraph({ rcl: 6, creeps }));
    const info = fillInfo(plan.ops);
    assert.equal(info.target, 1, `replaceLead-only renewal must stay at 1 filler (${plan.chains.join(" | ")})`);
    assert.isBelow(info.body.carry, 8, `replaceLead-only renewal must stay trimmed, got ${info.body.carry}C${info.body.move}M`);
  });
});
