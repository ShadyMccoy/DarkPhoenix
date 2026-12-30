/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

interface Body {
  work?: number;
  carry?: number;
  move?: number;
}

function makeCreep(
  name: string,
  parts: Body,
  job: string,
  ttl = 1000,
  spawning = false,
  spare = false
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
    memory: spare ? { job, spare: true } : { job },
    room: { name: "W1N2" },
    pos: { x: 25, y: 20, roomName: "W1N2" },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (counts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => counts[type] ?? 0
  };
}

function makeUpgradeGraph(creeps: any[], energyAvailable = 2000): any {
  const spawn = { id: "spawn:W1N2", kind: "spawn", room: "W1N2", x: 25, y: 25, edges: {}, bufferedEnergy: 20000 };
  const ctrl = { id: "ctrl:c1", kind: "controller", room: "W1N2", x: 25, y: 10, edges: {}, bufferedEnergy: 5000 };
  return {
    tick: 21710,
    roomName: "W1N2",
    nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl },
    spawnNode: spawn,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: {},
    rooms: { W1N2: { creeps, energyAvailable, energyCapacityAvailable: 2300, rcl: 6 } }
  };
}

function makeUpgradeOp(target: number, body: Required<Body>, replaceLead = 94): any {
  return {
    id: "upgrade:ctrl:c1",
    kind: "upgrade",
    room: "W1N2",
    target,
    priority: 100,
    replaceLead,
    body,
    inputs: { supply: { good: "energy", at: "ctrl:c1", rate: target * body.work }, dist: 0 },
    score: { ok: true, gives: [{ good: "control", at: "ctrl:c1", rate: target * body.work }] }
  };
}

describe("DUP-UPGRADE-ROUND (upgradeJobStaff)", () => {
  it("counts 10x14W + 1x15W as 11 slots for target=11 15W2C1M (no duplicate)", () => {
    const up = makeUpgradeOp(11, { work: 15, carry: 2, move: 1 });
    const creeps = [
      ...Array.from({ length: 10 }, (_, i) => makeCreep(`u14_${i}`, { work: 14, carry: 1, move: 1 }, up.id, 500)),
      makeCreep("u15_0", { work: 15, carry: 2, move: 1 }, up.id, 1400)
    ];
    const pick = pickSpawn(makeUpgradeGraph(creeps), { tick: 21710, room: "W1N2", ops: [up] } as any);
    assert.isNull(pick);
  });

  it("counts 9x14W + 2x15W (3x3-7888 t=21710/t=21786) as 11 slots for target=11 15W2C1M", () => {
    const up = makeUpgradeOp(11, { work: 15, carry: 2, move: 1 });
    const creeps = [
      ...Array.from({ length: 9 }, (_, i) => makeCreep(`u14_${i}`, { work: 14, carry: 1, move: 1 }, up.id, 500)),
      makeCreep("u15_0", { work: 15, carry: 2, move: 1 }, up.id, 145),
      makeCreep("u15_1", { work: 15, carry: 2, move: 1 }, up.id, 1438)
    ];
    const pick = pickSpawn(makeUpgradeGraph(creeps), { tick: 21710, room: "W1N2", ops: [up] } as any);
    assert.isNull(pick);
  });

  it("still hires the 11th upgrader when only 10x14W are staffed for target=11 15W2C1M", () => {
    const up = makeUpgradeOp(11, { work: 15, carry: 2, move: 1 });
    const creeps = Array.from({ length: 10 }, (_, i) =>
      makeCreep(`u14_${i}`, { work: 14, carry: 1, move: 1 }, up.id, 500)
    );
    const pick = pickSpawn(makeUpgradeGraph(creeps), { tick: 21710, room: "W1N2", ops: [up] } as any);
    assert.isNotNull(pick);
    assert.equal(pick!.op?.id, up.id);
  });

  it("does not let a 1W leftover block hiring a real 15W upgrader", () => {
    const up = makeUpgradeOp(1, { work: 15, carry: 2, move: 1 });
    const creeps = [makeCreep("tiny", { work: 1, carry: 1, move: 1 }, up.id, 1000)];
    const pick = pickSpawn(makeUpgradeGraph(creeps), { tick: 21710, room: "W1N2", ops: [up] } as any);
    assert.isNotNull(pick);
    assert.equal(pick!.op?.id, up.id);
  });

  it("does not let a 2W leftover block hiring a 9W upgrader when 11W + 2W < 18W (stage-22.17 t=108118)", () => {
    const up = makeUpgradeOp(2, { work: 9, carry: 1, move: 1 }, 151);
    const creeps = [
      makeCreep("u11", { work: 11, carry: 1, move: 1 }, up.id, 787),
      makeCreep("rep2", { work: 2, carry: 2, move: 4 }, up.id, 1386)
    ];
    const pick = pickSpawn(makeUpgradeGraph(creeps), { tick: 108118, room: "W1N2", ops: [up] } as any);
    assert.isNotNull(pick);
    assert.equal(pick!.op?.id, up.id);
  });

  it("keeps the half-body rounding rule for grown smaller crews (4x2W for target=3 3W)", () => {
    const up = makeUpgradeOp(3, { work: 3, carry: 1, move: 1 }, 20);
    const creeps = Array.from({ length: 4 }, (_, i) => makeCreep(`old_${i}`, { work: 2, carry: 1, move: 1 }, up.id, 800));
    const pick = pickSpawn(makeUpgradeGraph(creeps), { tick: 100, room: "W1N2", ops: [up] } as any);
    assert.isNull(pick);
  });
});

describe("assignCreeps term-load surplus pinning and crowding", () => {
  const termLoadOp: any = {
    id: "haul:spawn:W1N0->terminal:t1",
    kind: "haul",
    room: "W1N0",
    target: 1,
    priority: 70,
    inputs: {
      spawnNodeId: "spawn:W1N0",
      supply: { good: "energy", at: "spawn:W1N0", rate: 18 },
      toNodeId: "terminal:t1",
      body: { work: 0, carry: 2, move: 2 },
      count: 1,
      walk: 1,
      dist: 1
    },
    score: { ok: true, gives: [{ good: "energy", at: "terminal:t1", rate: 18 }] }
  };
  const sendOp: any = {
    id: "send:W1N2",
    kind: "send",
    room: "W1N0",
    target: 1,
    priority: 70,
    inputs: { terminalNodeId: "terminal:t1", toRoom: "W1N2", amount: 800, cost: 50, range: 2 },
    score: { ok: true, gives: [{ good: "energy", at: "W1N2", rate: 80 }] }
  };
  const tellerOp: any = {
    id: "haul:spawn:W1N0->spawn:W1N0",
    kind: "haul",
    room: "W1N0",
    target: 1,
    priority: 450,
    inputs: {
      spawnNodeId: "spawn:W1N0",
      supply: { good: "energy", at: "spawn:W1N0", rate: 10 },
      toNodeId: "spawn:W1N0",
      body: { work: 0, carry: 6, move: 3 },
      count: 1,
      walk: 1,
      dist: 1
    },
    score: { ok: true, gives: [{ good: "energy", at: "spawn:W1N0", rate: 10 }] }
  };
  const srcHaulOp: any = {
    id: "haul:src:s1->spawn:W1N0",
    kind: "haul",
    room: "W1N0",
    target: 1,
    priority: 400,
    inputs: {
      spawnNodeId: "spawn:W1N0",
      supply: { good: "energy", at: "src:s1", rate: 10 },
      toNodeId: "spawn:W1N0",
      body: { work: 0, carry: 6, move: 6 },
      count: 1,
      walk: 10,
      dist: 10
    },
    score: { ok: true, gives: [{ good: "energy", at: "spawn:W1N0", rate: 10 }] }
  };

  function makeTermGraph(creeps: any[]): any {
    const spawn = { id: "spawn:W1N0", kind: "spawn", room: "W1N0", x: 25, y: 25, edges: {}, bufferedEnergy: 40000 };
    const term = {
      id: "terminal:t1",
      kind: "terminal",
      room: "W1N0",
      x: 24,
      y: 26,
      edges: {},
      bufferedEnergy: 12000,
      terminal: { store: { energy: 12000 } }
    };
    const src = { id: "src:s1", kind: "source", room: "W1N0", x: 10, y: 25, edges: {}, bufferedEnergy: 1000 };
    return {
      tick: 21571,
      roomName: "W1N0",
      nodes: { [spawn.id]: spawn, [term.id]: term, [src.id]: src },
      spawnNode: spawn,
      terminalNode: term,
      sourceNodes: [src],
      relayNodes: [],
      damagedRoads: [],
      raids: {},
      rooms: { W1N0: { creeps, energyAvailable: 12900, energyCapacityAvailable: 12900, rcl: 8 } }
    };
  }

  it("holds only the youngest pure hauler on termLoadRoute while send is active without term-load op", () => {
    const oldExtra = makeCreep("haul_20502", { carry: 22, move: 22 }, termLoadOp.id, 587);
    const youngKeep = makeCreep("haul_20920", { carry: 20, move: 20 }, termLoadOp.id, 993);
    const builderExtra = makeCreep("build_20268", { work: 10, carry: 10, move: 20 }, termLoadOp.id, 1300);
    const idle: Creep[] = [];
    const moves = assignCreeps(
      makeTermGraph([oldExtra, builderExtra, youngKeep]),
      { tick: 21571, room: "W1N0", ops: [sendOp, tellerOp], chains: [] } as any,
      idle
    );
    assert.isFalse(moves.has(youngKeep), "youngest pure hauler must stay held for send");
    assert.isTrue(moves.has(oldExtra) || idle.includes(oldExtra), "surplus older hauler must be released");
    assert.isTrue(moves.has(builderExtra) || idle.includes(builderExtra), "WORK builder must be released before pure hauler");
  });

  it("respects termLoadOp.target when term-load is active", () => {
    const c1 = makeCreep("h1", { carry: 20, move: 20 }, "roadHaul:spawn:W1N0->terminal:t1", 500);
    const c2 = makeCreep("h2", { carry: 20, move: 20 }, "roadHaul:spawn:W1N0->terminal:t1", 900);
    const c3 = makeCreep("h3", { carry: 20, move: 20 }, "roadHaul:spawn:W1N0->terminal:t1", 1200);
    const twoTarget = { ...termLoadOp, target: 2 };
    const idle: Creep[] = [];
    const moves = assignCreeps(
      makeTermGraph([c1, c2, c3]),
      { tick: 21571, room: "W1N0", ops: [sendOp, twoTarget, tellerOp], chains: [] } as any,
      idle
    );
    assert.equal(moves.get(c2), termLoadOp.id);
    assert.equal(moves.get(c3), termLoadOp.id);
    assert.notEqual(moves.get(c1), termLoadOp.id);
  });

  it("does not crowd a surplus hauler onto an already-staffed term-load op", () => {
    const loader = makeCreep("h_keep", { carry: 2, move: 2 }, termLoadOp.id, 1000);
    const srcHauler = makeCreep("h_src", { carry: 6, move: 6 }, srcHaulOp.id, 1000);
    const orphan = makeCreep("h_orphan", { carry: 22, move: 22 }, "haul:spawn:W1N0->bank:W1N2", 600);
    const idle: Creep[] = [];
    const moves = assignCreeps(
      makeTermGraph([loader, srcHauler, orphan]),
      { tick: 21546, room: "W1N0", ops: [sendOp, termLoadOp, srcHaulOp], chains: [] } as any,
      idle
    );
    assert.notEqual(moves.get(orphan), termLoadOp.id, "crowded fallback must not pile onto term-load");
    assert.equal(moves.get(orphan), srcHaulOp.id);
  });
});
