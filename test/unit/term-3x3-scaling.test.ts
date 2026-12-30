import { assert } from "chai";
import { keepCrews, planRoom } from "../../src/ops/planner";
import { shipShare } from "../../src/ops/worth";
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
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: (amount: number, from: string, to: string) => {
        const range = (g.Game as any).map.getRoomLinearDistance(from, to, true);
        return Math.ceil(amount * (1 - Math.exp(-range / 30)));
      }
    },
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
      getRoomLinearDistance: (a: string, b: string) => {
        const p = (r: string) => {
          const m = /^([WE])(\d+)([NS])(\d+)$/.exec(r)!;
          return {
            x: m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]),
            y: m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4])
          };
        };
        const pa = p(a);
        const pb = p(b);
        return Math.max(Math.abs(pa.x - pb.x), Math.abs(pa.y - pb.y));
      }
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeStorage(roomName: string, energy: number): StructureStorage {
  return {
    id: `stor_${roomName}`,
    structureType: "storage",
    pos: { x: 26, y: 26, roomName },
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, 1000000 - energy),
      getUsedCapacity: () => energy
    }
  } as unknown as StructureStorage;
}

function makeTerminal(roomName: string, energy: number): StructureTerminal {
  return {
    id: `term_${roomName}`,
    structureType: "terminal",
    pos: { x: 24, y: 26, roomName },
    cooldown: 0,
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, 300000 - energy),
      getUsedCapacity: () => energy
    }
  } as unknown as StructureTerminal;
}

function makeSource(id: string, x: number, y: number, room: string): WorldNode {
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

function makeGraph(opts: {
  storageEnergy: number;
  energyAvailable: number;
  donorTermEnergy: number;
  targetRoom: string;
  targetTermEnergy: number;
  landDist?: number;
}): NodeGraph {
  const room = "W1N1";
  const budget = 12900;
  const stor = makeStorage(room, opts.storageEnergy);
  const donorTerm = makeTerminal(room, opts.donorTermEnergy);
  const targetTerm = makeTerminal(opts.targetRoom, opts.targetTermEnergy);
  const targetStor = makeStorage(opts.targetRoom, 0);

  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    bufferedEnergy: opts.storageEnergy,
    piles: [],
    stores: [stor],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const terminalNode: WorldNode = {
    id: `terminal:${donorTerm.id}`,
    kind: "terminal",
    room,
    x: 24,
    y: 26,
    bufferedEnergy: opts.donorTermEnergy,
    stores: [donorTerm],
    terminal: donorTerm,
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[terminalNode.id] = { dist: 2, steps: 2, roaded: false, tiles: 0 };
  terminalNode.edges[spawnNode.id] = spawnNode.edges[terminalNode.id];

  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: { level: 8, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: false, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  const src1 = makeSource(`src:${room}:1`, 14, 21, room);
  const src2 = makeSource(`src:${room}:2`, 36, 36, room);
  for (const s of [src1, src2]) {
    const d = Math.max(Math.abs(s.x - 25), Math.abs(s.y - 25));
    s.edges[spawnNode.id] = { dist: d, steps: d, roaded: true, tiles: 0 };
    s.edges[ctrlNode.id] = { dist: 20, steps: 20, roaded: false, tiles: 0 };
    spawnNode.edges[s.id] = s.edges[spawnNode.id];
    ctrlNode.edges[s.id] = s.edges[ctrlNode.id];
  }

  const targetTermNode: WorldNode = {
    id: `terminal:${targetTerm.id}`,
    kind: "terminal",
    room: opts.targetRoom,
    x: 24,
    y: 26,
    bufferedEnergy: opts.targetTermEnergy,
    stores: [targetTerm],
    terminal: targetTerm,
    inflowEt: 0,
    edges: {}
  } as unknown as WorldNode;
  const targetBankNode: WorldNode = {
    id: `bank:${opts.targetRoom}`,
    kind: "bank",
    room: opts.targetRoom,
    x: 26,
    y: 26,
    bufferedEnergy: 0,
    inflowEt: 0,
    stores: [targetStor],
    edges: {}
  } as unknown as WorldNode;
  const targetCtrl: WorldNode = {
    id: `ctrl:${opts.targetRoom}`,
    kind: "controller",
    room: opts.targetRoom,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    controller: { level: 7, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;

  const banks: WorldNode[] = [];
  if (opts.landDist !== undefined) {
    spawnNode.edges[targetBankNode.id] = { dist: opts.landDist, steps: opts.landDist, roaded: false, tiles: 0 };
    banks.push(targetBankNode);
  }

  const g = global as Record<string, any>;
  g.Game.rooms = {
    [room]: { name: room, controller: { my: true, level: 8 }, storage: stor, terminal: donorTerm },
    [opts.targetRoom]: {
      name: opts.targetRoom,
      controller: { my: true, level: 7 },
      storage: targetStor,
      terminal: targetTerm
    }
  };

  return {
    tick: 1000,
    roomName: room,
    rooms: {
      [room]: { rcl: 8, energyAvailable: opts.energyAvailable, energyCapacityAvailable: budget, creeps: [] }
    },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    sourceNodes: [src1, src2],
    miningRoomOf: { [src1.id]: room, [src2.id]: room },
    controllerNodes: [ctrlNode, targetCtrl],
    relayNodes: [],
    banks,
    terminalTargets: [targetTermNode],
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [terminalNode.id]: terminalNode,
      [src1.id]: src1,
      [src2.id]: src2,
      [targetBankNode.id]: targetBankNode,
      [targetTermNode.id]: targetTermNode,
      [targetCtrl.id]: targetCtrl
    },
    built: { extension: 60, storage: 1, terminal: 1, tower: 6, container: 5, link: 6 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: 3
  } as unknown as NodeGraph;
}

describe("planSend 3x3 multi-donor + terminal scaling (#93)", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    if (restore) restore();
  });

  it("keeps term-load planned at stor=0 (bankSpare <= 0) when yieldToClimbing has live surplus", () => {
    const graph = makeGraph({
      storageEnergy: 0,
      energyAvailable: 12000,
      donorTermEnergy: 0,
      targetRoom: "W4N1",
      targetTermEnergy: 0,
      landDist: 120
    });
    const plan = planRoom(graph);
    assert.isTrue(
      plan.ops.some(op => op.kind === "send" && op.inputs.toRoom === "W4N1"),
      "expected send op to W4N1 from live surplus"
    );
    assert.isTrue(
      plan.ops.some(op => op.kind === "haul" && op.inputs.toNodeId === graph.terminalNode!.id),
      "term-load must stay planned at stor=0 / bankSpare <= 0 while yieldToClimbing has liveLeft > 0 (planner.ts:3058)"
    );
  });

  it("does not fall through to lin>=2 land-haulers or donor term-unload when target terminal is full (mineral-blocked free=0)", () => {
    const graph = makeGraph({
      storageEnergy: 200000,
      energyAvailable: 12900,
      donorTermEnergy: 50000,
      targetRoom: "W4N1",
      targetTermEnergy: 0,
      landDist: 120
    });
    const tTerm = graph.terminalTargets![0].terminal!;
    (tTerm.store as any).getFreeCapacity = () => 0;
    const plan = planRoom(graph);
    assert.isFalse(
      plan.ops.some(op => op.kind === "haul" && op.inputs.toNodeId === "bank:W4N1"),
      "must not spawn expensive lin>=2 land-haulers when target.terminal is transiently full (planner.ts:3033,3136)"
    );
    assert.isFalse(
      plan.ops.some(
        op => op.kind === "haul" && op.inputs.supply.at === graph.terminalNode!.id && op.inputs.toNodeId === graph.spawnNode!.id
      ),
      "must not ping-pong donor terminal back into storage while waiting for target.terminal to drain (planner.ts:3096)"
    );
  });

  it("does not fall through to lin>=2 land-haulers when target terminal already holds 300k energy", () => {
    const graph = makeGraph({
      storageEnergy: 200000,
      energyAvailable: 12900,
      donorTermEnergy: 50000,
      targetRoom: "W4N1",
      targetTermEnergy: 300000,
      landDist: 120
    });
    const plan = planRoom(graph);
    assert.isFalse(
      plan.ops.some(op => op.kind === "haul" && op.inputs.toNodeId === "bank:W4N1"),
      "land loop must count energy sitting in target.terminal before spawning land-haulers (planner.ts:3144)"
    );
  });

  function addTarget(graph: NodeGraph, roomName: string, inflowEt: number, targetTermEnergy = 0) {
    const tStor: any = {
      id: `stor_${roomName}`,
      structureType: "storage",
      store: { energy: 0, getFreeCapacity: () => 1000000 }
    };
    const tTerm: any = {
      id: `term_${roomName}`,
      structureType: "terminal",
      cooldown: 0,
      store: { energy: targetTermEnergy, getFreeCapacity: () => 300000 - targetTermEnergy },
      send: () => 0
    };
    const tTermNode: any = {
      id: `terminal:term_${roomName}`,
      kind: "terminal",
      room: roomName,
      x: 25,
      y: 25,
      bufferedEnergy: targetTermEnergy,
      inflowEt,
      terminal: tTerm,
      stores: [tTerm],
      edges: {}
    };
    const tCtrl: any = {
      id: `ctrl:${roomName}`,
      kind: "controller",
      room: roomName,
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: { level: 7, ticksToDowngrade: 20000 },
      edges: {}
    };
    (graph.terminalTargets as any[]).push(tTermNode);
    graph.controllerNodes.push(tCtrl);
    graph.nodes[tTermNode.id] = tTermNode;
    graph.nodes[tCtrl.id] = tCtrl;
    (global as Record<string, any>).Game.rooms[roomName] = {
      name: roomName,
      controller: { my: true, level: 7 },
      storage: tStor,
      terminal: tTerm
    };
  }

  it("prefers closer lower-loss target when both exceed donor sendCap (TERM-RANGE-RANK)", () => {
    const graph = makeGraph({
      storageEnergy: 0,
      energyAvailable: 12900,
      donorTermEnergy: 50000,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    graph.terminalTargets![0].inflowEt = 23.3; // want 133.3 - 23.3 = 110 (lin=3)
    addTarget(graph, "W1N2", 33.3); // want 133.3 - 33.3 = 100 (lin=1)
    const plan = planRoom(graph);
    const send = plan.ops.find(op => op.kind === "send");
    assert.isOk(send);
    assert.equal(send!.kind === "send" && send!.inputs.toRoom, "W1N2");
  });

  it("still picks farther needy target when closer target needs less than sendCap (TERM-RANGE-RANK)", () => {
    const graph = makeGraph({
      storageEnergy: 0,
      energyAvailable: 12900,
      donorTermEnergy: 50000,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    graph.terminalTargets![0].inflowEt = 116.3; // want 17 (lin=3 -> 15.52 delivered)
    addTarget(graph, "W1N2", 123.3); // want 10 (lin=1 -> 9.68 delivered)
    const plan = planRoom(graph);
    const send = plan.ops.find(op => op.kind === "send");
    assert.isOk(send);
    assert.equal(send!.kind === "send" && send!.inputs.toRoom, "W4N1");
  });

  it("clamps small flowEt (<10 e/t) terminal send to MIN_LOT instead of falling through to lin>=2 land-haulers", () => {
    const graph = makeGraph({
      storageEnergy: 0,
      energyAvailable: 12900,
      donorTermEnergy: 0,
      targetRoom: "W4N1",
      targetTermEnergy: 0,
      landDist: 164
    });
    graph.terminalTargets![0].inflowEt = 128.5; // want 133.3 - 128.5 = 4.8 e/t (48 < MIN_LOT)
    graph.banks[0].inflowEt = 128.5;
    const plan = planRoom(graph);
    const send = plan.ops.find(op => op.kind === "send" && op.inputs.toRoom === "W4N1");
    assert.isOk(send, "expected send op clamped to MIN_LOT for 4.8 e/t flow");
    assert.equal(send!.kind === "send" && send!.inputs.amount, 100);
    assert.isFalse(
      plan.ops.some(op => op.kind === "haul" && op.inputs.toNodeId === "bank:W4N1"),
      "must not fall through to expensive d=164 land haulers when terminal beats land"
    );
  });

  const sendOf200 = (donorTermEnergy: number, targetFree?: number) => {
    const graph = makeGraph({
      storageEnergy: 200000,
      energyAvailable: 12900,
      donorTermEnergy,
      targetRoom: "W4N1",
      targetTermEnergy: 0,
      landDist: 164
    });
    graph.terminalTargets![0].inflowEt = 133.3 - 20;
    if (targetFree !== undefined) (graph.terminalTargets![0].terminal!.store as any).getFreeCapacity = () => targetFree;
    const plan = planRoom(graph);
    const send = plan.ops.find(op => op.kind === "send");
    if (send?.kind !== "send") throw new Error(`no send planned (${plan.chains.join(" | ")})`);
    const load = plan.ops.find(op => op.kind === "haul" && op.inputs.toNodeId === graph.terminalNode!.id);
    if (load?.kind !== "haul") throw new Error(`no term-load planned (${plan.chains.join(" | ")})`);
    return { send, load };
  };

  it("fills a send of 200 up to what its fee ships, and hires no hauler parts for the extra", () => {
    const { send, load } = sendOf200(1000);
    assert.equal(send.inputs.cost, Math.ceil(200 * (1 - Math.exp(-3 / 30))));
    assert.equal(send.inputs.amount, 210);
    assert.closeTo(
      load.inputs.supply.rate,
      20 * (1 + shipShare(3)),
      0.1,
      "the extra comes out of what the terminal holds, not out of a bigger hauler"
    );
  });

  it("sends what was asked when the terminal holds nothing to fill up from", () => {
    assert.equal(sendOf200(229).send.inputs.amount, 200);
    assert.equal(sendOf200(230).send.inputs.amount, 210);
  });

  it("fills a send up to no more than the target has room for", () => {
    assert.equal(sendOf200(1000, 203).send.inputs.amount, 203);
  });

  it("drops stale term-unload when send/term-load is active and stale term-load when term-unload is active (keepCrews)", () => {
    const graph = makeGraph({
      storageEnergy: 40000,
      energyAvailable: 12900,
      donorTermEnergy: 5000,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    const termUnloadOp: any = {
      id: "haul:terminal:term_W1N1->spawn:W1N1",
      kind: "haul",
      room: "W1N1",
      target: 1,
      priority: 75,
      inputs: {
        spawnNodeId: "spawn:W1N1",
        supply: { good: "energy", at: "terminal:term_W1N1", rate: 10 },
        toNodeId: "spawn:W1N1",
        body: { work: 0, carry: 2, move: 2 },
        count: 1,
        walk: 1,
        dist: 2
      },
      score: { ok: true, gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] }
    };
    const termLoadOp: any = {
      id: "haul:spawn:W1N1->terminal:term_W1N1",
      kind: "haul",
      room: "W1N1",
      target: 1,
      priority: 70,
      inputs: {
        spawnNodeId: "spawn:W1N1",
        supply: { good: "energy", at: "spawn:W1N1", rate: 10 },
        toNodeId: "terminal:term_W1N1",
        body: { work: 0, carry: 2, move: 2 },
        count: 1,
        walk: 1,
        dist: 2
      },
      score: { ok: true, gives: [{ good: "energy", at: "terminal:term_W1N1", rate: 10 }] }
    };
    const srcId = graph.sourceNodes[0].id;
    const srcHaulOp: any = {
      id: `haul:${srcId}->spawn:W1N1`,
      kind: "haul",
      room: "W1N1",
      target: 1,
      priority: 400,
      inputs: {
        spawnNodeId: "spawn:W1N1",
        supply: { good: "energy", at: srcId, rate: 10 },
        toNodeId: "spawn:W1N1",
        body: { work: 0, carry: 4, move: 4 },
        count: 1,
        walk: 1,
        dist: 10
      },
      score: { ok: true, gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] }
    };
    const sendOp: any = {
      id: "send:W4N1",
      kind: "send",
      room: "W1N1",
      target: 1,
      priority: 70,
      inputs: { terminalNodeId: "terminal:term_W1N1", toRoom: "W4N1", amount: 170, cost: 17, range: 3 },
      score: { ok: true, gives: [{ good: "energy", at: "W4N1", rate: 17 }] }
    };
    (graph.rooms.W1N1 as any).creeps = [
      { name: "u1", memory: { job: termUnloadOp.id }, getActiveBodyparts: () => 0 },
      { name: "l1", memory: { job: termLoadOp.id }, getActiveBodyparts: () => 0 },
      { name: "s1", memory: { job: srcHaulOp.id }, getActiveBodyparts: () => 0 }
    ];
    (graph.nodes[srcId] as any).bufferedEnergy = 500;
    const basePlan: any = { tick: 1000, room: "W1N1", ops: [], chains: [] };

    const keptSend = keepCrews(
      graph,
      { ...basePlan, ops: [sendOp] },
      { ...basePlan, ops: [termUnloadOp, srcHaulOp] }
    );
    assert.isFalse(keptSend.ops.some(o => o.id === termUnloadOp.id), "stale term-unload must drop when send is active");
    assert.isTrue(keptSend.ops.some(o => o.id === srcHaulOp.id), "unrelated src->spawn haul must be kept");

    const keptLoad = keepCrews(
      graph,
      { ...basePlan, ops: [termLoadOp] },
      { ...basePlan, ops: [termUnloadOp, srcHaulOp] }
    );
    assert.isFalse(
      keptLoad.ops.some(o => o.id === termUnloadOp.id),
      "stale term-unload must drop when term-load is active"
    );
    assert.isTrue(keptLoad.ops.some(o => o.id === srcHaulOp.id), "unrelated src->spawn haul must be kept");

    const keptUnload = keepCrews(
      graph,
      { ...basePlan, ops: [termUnloadOp] },
      { ...basePlan, ops: [termLoadOp, srcHaulOp] }
    );
    assert.isFalse(
      keptUnload.ops.some(o => o.id === termLoadOp.id),
      "stale term-load must drop when term-unload is active"
    );
    assert.isTrue(keptUnload.ops.some(o => o.id === srcHaulOp.id), "unrelated src->spawn haul must be kept");
  });

  it("keeps 5000 energy in terminal on yieldToClimbing pause when bankSpare > 0, and unloads when bankSpare <= 0", () => {
    const pausedHigh = makeGraph({
      storageEnergy: 14850,
      energyAvailable: 12900,
      donorTermEnergy: 4000,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    (pausedHigh.terminalTargets![0] as any).inflowEt = 200;
    const planHigh = planRoom(pausedHigh);
    assert.isFalse(
      planHigh.ops.some(o => o.kind === "send"),
      "test setup must pause send when target inflowEt covers wantEt"
    );
    assert.isFalse(
      planHigh.ops.some(
        o => o.kind === "haul" && o.inputs.supply.at.startsWith("terminal:") && o.inputs.toNodeId === "spawn:W1N1"
      ),
      "donor pausing send with bankSpare > 0 must keep <= 5000 in terminal"
    );

    const pausedLow = makeGraph({
      storageEnergy: 500,
      energyAvailable: 12000,
      donorTermEnergy: 700,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    (pausedLow.terminalTargets![0] as any).inflowEt = 200;
    const planLow = planRoom(pausedLow);
    assert.isTrue(
      planLow.ops.some(
        o => o.kind === "haul" && o.inputs.supply.at.startsWith("terminal:") && o.inputs.toNodeId === "spawn:W1N1"
      ),
      "donor with bankSpare <= 0 may still unload terminal energy for refills"
    );
  });

  it("buffers term-load to >=2000 with +1000 hysteresis and sizes at least 1C1M at dist=1", () => {
    const gStart = makeGraph({
      storageEnergy: 40000,
      energyAvailable: 12900,
      donorTermEnergy: 1500,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    gStart.spawnNode!.edges[gStart.terminalNode!.id] = { dist: 1, steps: 1, roaded: false, tiles: 0 };
    const planStart = planRoom(gStart);
    const loadStart = planStart.ops.find(
      o => o.kind === "haul" && o.inputs.toNodeId === gStart.terminalNode!.id
    );
    assert.isDefined(loadStart, "must keep emitting term-load below 2000 buffer");
    assert.isAtLeast(loadStart!.body.carry, 1, "dist=1 term-load must size at least 1C1M");
    assert.equal(loadStart!.target, 1, "low-flow term-load must still hire only 1 loader");

    const gHold = makeGraph({
      storageEnergy: 40000,
      energyAvailable: 12900,
      donorTermEnergy: 2500,
      targetRoom: "W4N1",
      targetTermEnergy: 0
    });
    gHold.spawnNode!.edges[gHold.terminalNode!.id] = { dist: 1, steps: 1, roaded: false, tiles: 0 };
    const planCold = planRoom(gHold);
    assert.isFalse(
      planCold.ops.some(o => o.kind === "haul" && o.inputs.toNodeId === gHold.terminalNode!.id),
      "without prior term-load, 2500 >= 2000 must not start term-load"
    );
    const planWarm = planRoom(gHold, planStart);
    assert.isTrue(
      planWarm.ops.some(o => o.kind === "haul" && o.inputs.toNodeId === gHold.terminalNode!.id),
      "with prior active term-load, hysteresis must keep loading below 3000"
    );
  });
});
