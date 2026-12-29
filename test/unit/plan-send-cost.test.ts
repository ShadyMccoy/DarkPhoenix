import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { rateOf } from "../../src/ops/flow";
import { stockFlow } from "../../src/ops/stock";
import { shipShare } from "../../src/ops/worth";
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
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: (amount: number, from: string, to: string) => {
        const range = from === to ? 0 : from === "W9S9" && to === "W12S9" ? 3 : 1;
        return Math.ceil(amount * (1 - Math.exp(-range / 30)));
      }
    },
    map: {
      getRoomLinearDistance: (from: string, to: string) =>
        from === to ? 0 : from === "W9S9" && to === "W12S9" ? 3 : 1,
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

function makeTerminal(roomName: string, energy: number, x = 24, y = 26): StructureTerminal {
  return {
    id: `term_${roomName}`,
    structureType: "terminal",
    pos: { x, y, roomName },
    cooldown: 0,
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, 300000 - energy),
      getUsedCapacity: () => energy
    },
    send: () => 0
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
    stores: [
      {
        id: `cont_${id}`,
        structureType: "container",
        pos: { x, y, roomName: room },
        store: { energy: 0, getFreeCapacity: () => 2000, getUsedCapacity: () => 0 }
      }
    ],
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${room}`,
    edges: {}
  } as unknown as WorldNode;
}

interface BankSpec {
  room: string;
  rcl: number;
  storageEnergy: number;
  dist: number;
  inflowEt?: number;
  withTerminal?: boolean;
  terminalEnergy?: number;
}

function makeDonorGraph(opts: {
  storageEnergy?: number;
  withTerminal?: boolean;
  donorTermEnergy?: number;
  towers?: number;
  towerDecay?: number;
  raided?: boolean;
  banks: BankSpec[];
}): NodeGraph {
  const room = "W9S9";
  const budget = 12900;
  const storageEnergy = opts.storageEnergy ?? 0;
  const stor = makeStorage(room, storageEnergy);
  const spawns = [0, 1, 2].map(i => ({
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
    spawns,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 12,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [
      {
        id: `cont_ctrl_${room}`,
        structureType: "container",
        pos: { x: 25, y: 14, roomName: room },
        store: { energy: 0, getFreeCapacity: () => 2000, getUsedCapacity: () => 0 }
      }
    ],
    controller: { level: 8, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: 12, steps: 12, roaded: false, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  const sources = [makeSource(`src:${room}:1`, 18, 25, room), makeSource(`src:${room}:2`, 32, 25, room)];
  for (const s of sources) {
    s.edges[spawnNode.id] = { dist: 7, steps: 7, roaded: true, tiles: 0 };
    s.edges[ctrlNode.id] = { dist: 20, steps: 20, roaded: false, tiles: 0 };
    spawnNode.edges[s.id] = s.edges[spawnNode.id];
    ctrlNode.edges[s.id] = s.edges[ctrlNode.id];
  }

  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode
  };
  for (const s of sources) nodes[s.id] = s;

  const liveCreep = (name: string, job: string, body: { work: number; carry: number; move: number }) => ({
    name,
    room: { name: room },
    body: [
      ...Array(body.work).fill({ type: "work", hits: 100 }),
      ...Array(body.carry).fill({ type: "carry", hits: 100 }),
      ...Array(body.move).fill({ type: "move", hits: 100 })
    ],
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => body.carry * 50 },
    spawning: false,
    ticksToLive: 1400,
    getActiveBodyparts: (t: string) => (t === "work" ? body.work : t === "carry" ? body.carry : t === "move" ? body.move : 0),
    memory: { job }
  });
  const rooms: Record<string, unknown> = {
    [room]: {
      rcl: 8,
      energyAvailable: budget,
      energyCapacityAvailable: budget,
      creeps: [
        liveCreep("m1", `mine:src:${room}:1`, { work: 5, carry: 0, move: 1 }),
        liveCreep("m2", `mine:src:${room}:2`, { work: 5, carry: 0, move: 1 }),
        liveCreep("rh1", `roadHaul:src:${room}:1->spawn:${room}`, { work: 0, carry: 4, move: 2 }),
        liveCreep("rh2", `roadHaul:src:${room}:2->spawn:${room}`, { work: 0, carry: 4, move: 2 }),
        liveCreep("fill1", `fill:${room}`, { work: 0, carry: 8, move: 8 })
      ]
    }
  };
  const gameRooms: Record<string, unknown> = {
    [room]: { name: room, controller: { my: true, level: 8 }, storage: stor }
  };

  let terminalNode: WorldNode | undefined;
  if (opts.withTerminal) {
    const term = makeTerminal(room, opts.donorTermEnergy ?? 0);
    terminalNode = {
      id: `terminal:term_${room}`,
      kind: "terminal",
      room,
      x: 24,
      y: 26,
      bufferedEnergy: opts.donorTermEnergy ?? 0,
      stores: [term],
      terminal: term,
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[terminalNode.id] = { dist: 2, steps: 2, roaded: false, tiles: 0 };
    terminalNode.edges[spawnNode.id] = spawnNode.edges[terminalNode.id];
    nodes[terminalNode.id] = terminalNode;
    (gameRooms[room] as Record<string, unknown>).terminal = term;
  }

  const banks: WorldNode[] = [];
  const terminalTargets: WorldNode[] = [];
  const controllerNodes: WorldNode[] = [ctrlNode];

  for (const b of opts.banks) {
    const bStor = makeStorage(b.room, b.storageEnergy);
    const bankNode: WorldNode = {
      id: `bank:${b.room}`,
      kind: "bank",
      room: b.room,
      x: 26,
      y: 26,
      bufferedEnergy: b.storageEnergy,
      inflowEt: b.inflowEt ?? 0,
      stores: [bStor],
      edges: {}
    } as unknown as WorldNode;
    const bCtrl: WorldNode = {
      id: `ctrl:${b.room}`,
      kind: "controller",
      room: b.room,
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: { level: b.rcl, ticksToDowngrade: 20000 },
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[bankNode.id] = { dist: b.dist, steps: b.dist, roaded: false, tiles: 0 };
    banks.push(bankNode);
    controllerNodes.push(bCtrl);
    nodes[bankNode.id] = bankNode;
    nodes[bCtrl.id] = bCtrl;

    const gRoom: Record<string, unknown> = {
      name: b.room,
      controller: { my: true, level: b.rcl },
      storage: bStor
    };
    if (b.withTerminal) {
      const bTerm = makeTerminal(b.room, b.terminalEnergy ?? 0);
      const tNode: WorldNode = {
        id: `terminal:term_${b.room}`,
        kind: "terminal",
        room: b.room,
        x: 24,
        y: 26,
        bufferedEnergy: b.terminalEnergy ?? 0,
        inflowEt: b.inflowEt ?? 0,
        stores: [bTerm],
        terminal: bTerm,
        edges: {}
      } as unknown as WorldNode;
      terminalTargets.push(tNode);
      nodes[tNode.id] = tNode;
      gRoom.terminal = bTerm;
    }
    gameRooms[b.room] = gRoom;
  }

  (global as Record<string, unknown>).Game = {
    ...(global as Record<string, unknown>).Game as object,
    rooms: gameRooms
  };

  const towers = Array.from({ length: opts.towers ?? 0 }, (_, i) => ({
    id: `twr_${i}`,
    structureType: "tower",
    pos: { x: 27 + i, y: 25, roomName: room },
    store: { energy: 1000, getFreeCapacity: () => 0, getUsedCapacity: () => 1000 }
  }));

  return {
    tick: 1000,
    roomName: room,
    rooms,
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    sourceNodes: sources,
    miningRoomOf: sources.reduce((m: Record<string, string>, s) => {
      m[s.id] = room;
      return m;
    }, {}),
    controllerNodes,
    relayNodes: [],
    banks,
    terminalTargets,
    nodes,
    built: { extension: 60, storage: 1, terminal: opts.withTerminal ? 1 : 0, tower: 6, container: 3, link: 6 },
    openSites: [],
    damagedRoads: [],
    raids: opts.raided ? { [room]: { npc: true, count: 1, until: 2000 } } : {},
    towers,
    towerCare: { worn: [], decay: opts.towerDecay ?? 0 },
    unseen: [],
    occupiedPositions: new Set(
      Array.from({ length: 17 }, (_, i) => [
        (17 + i) * 50 + 24,
        (17 + i) * 50 + 25,
        (17 + i) * 50 + 26
      ]).reduce((a, b) => a.concat(b), [])
    ),
    obstaclePositions: new Set(),
    roadPositions: new Set(
      Array.from({ length: 17 }, (_, i) => [
        (17 + i) * 50 + 24,
        (17 + i) * 50 + 25,
        (17 + i) * 50 + 26
      ]).reduce((a, b) => a.concat(b), [])
    ),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: 3
  } as unknown as NodeGraph;
}

function isSendHaul(op: Op): op is OpOf<"haul"> {
  return op.kind === "haul" && op.inputs.supply.at === "spawn:W9S9" && op.inputs.toNodeId.startsWith("bank:");
}

function isTermLoad(op: Op): op is OpOf<"haul"> {
  return op.kind === "haul" && op.inputs.supply.at === "spawn:W9S9" && op.inputs.toNodeId.startsWith("terminal:");
}

function spawnEnergyOf(ops: Op[], forId: string): number {
  const sp = ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === forId);
  return sp ? sp.score.energyEt : 0;
}

function liveSurplusWithoutSends(ops: Op[]): number {
  const deliveredEt = ops.reduce((sum, o) => {
    if (o.kind === "haul" || o.kind === "roadHaul" || o.kind === "link") {
      if (o.inputs.toNodeId === "spawn:W9S9") return sum + rateOf(o.score, "energy");
    }
    return sum;
  }, 0);
  const nonSendBodyEt = ops.reduce((sum, o) => {
    if (o.kind !== "spawn") return sum;
    const forOp = ops.find(x => x.id === o.inputs.forId);
    if (forOp && (isSendHaul(forOp) || isTermLoad(forOp))) return sum;
    return sum + o.score.energyEt;
  }, 0);
  const workEt = ops.reduce((sum, o) => {
    if ((o.kind === "build" || o.kind === "repair") && o.inputs.supply.at === "spawn:W9S9") {
      return sum + rateOf(o.score, o.kind === "build" ? "progress" : "upkeep");
    }
    return sum;
  }, 0);
  return deliveredEt - nonSendBodyEt - workEt;
}

describe("planSend energy conservation", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    if (restore) restore();
  });

  it("caps land send at zero bank so promised sent + sendBodyCost <= liveSurplusEt", () => {
    const plan = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        banks: [{ room: "W0N0", rcl: 7, storageEnergy: 0, dist: 60 }]
      })
    );
    const send = plan.ops.find(isSendHaul);
    assert.isOk(send, "expected land send haul op");
    const sent = send!.inputs.supply.rate;
    const sendBodyCost = spawnEnergyOf(plan.ops, send!.id);
    const liveSurplus = liveSurplusWithoutSends(plan.ops);
    assert.isAbove(sendBodyCost, 1.0, "expected substantial long-haul body energy cost");
    assert.isAtMost(
      sent + sendBodyCost,
      liveSurplus + 1e-6,
      `land send (${sent.toFixed(2)}) + body (${sendBodyCost.toFixed(2)}) exceeded liveSurplusEt (${liveSurplus.toFixed(2)})`
    );
  });

  it("caps land sends across two neighbors at zero bank so total sent + bodies <= liveSurplusEt", () => {
    const plan = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        banks: [
          { room: "W0N0", rcl: 7, storageEnergy: 0, dist: 50 },
          { room: "W1N0", rcl: 7, storageEnergy: 0, dist: 40 }
        ]
      })
    );
    const sends = plan.ops.filter(isSendHaul);
    assert.isAtLeast(sends.length, 1, "expected at least one land send");
    const totalOut = sends.reduce((sum, s) => sum + s.inputs.supply.rate + spawnEnergyOf(plan.ops, s.id), 0);
    const liveSurplus = liveSurplusWithoutSends(plan.ops);
    assert.isAtMost(
      totalOut,
      liveSurplus + 1e-6,
      `multi-bank total sent+bodies (${totalOut.toFixed(2)}) exceeded liveSurplusEt (${liveSurplus.toFixed(2)})`
    );
  });

  it("caps terminal send at zero bank so amount*(1+loss)/cooldown <= liveSurplusEt and accounts for term-load body", () => {
    const plan = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        withTerminal: true,
        donorTermEnergy: 0,
        banks: [
          { room: "W12S9", rcl: 7, storageEnergy: 0, dist: 120, withTerminal: true, terminalEnergy: 0 },
          { room: "W0N0", rcl: 7, storageEnergy: 0, dist: 50 }
        ]
      })
    );
    const send = plan.ops.find((o): o is OpOf<"send"> => o.kind === "send");
    assert.isOk(send, "expected terminal send op to W12S9");
    const termLoad = plan.ops.find(isTermLoad);
    assert.isOk(termLoad, "expected term-load op");
    const termOut = (send!.inputs.amount + send!.inputs.cost) / TERMINAL_COOLDOWN;
    const termBody = spawnEnergyOf(plan.ops, termLoad!.id);
    const landSends = plan.ops.filter(isSendHaul);
    const landOut = landSends.reduce((sum, s) => sum + s.inputs.supply.rate + spawnEnergyOf(plan.ops, s.id), 0);
    const liveSurplus = liveSurplusWithoutSends(plan.ops);
    assert.isAtMost(
      termOut,
      liveSurplus + 0.15,
      `terminal send+tax (${termOut.toFixed(2)}) exceeded liveSurplusEt (${liveSurplus.toFixed(2)})`
    );
    assert.isAtMost(
      termOut + termBody + landOut,
      liveSurplus + 0.15,
      `terminal (${termOut.toFixed(2)}) + loader (${termBody.toFixed(2)}) + land (${landOut.toFixed(2)}) exceeded liveSurplusEt (${liveSurplus.toFixed(2)})`
    );
  });

  it("deducts planned tower repair upkeep from land and terminal sends, and zero when decay=0 or raided", () => {
    const baseLand = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        towers: 2,
        towerDecay: 0,
        banks: [{ room: "W0N0", rcl: 7, storageEnergy: 0, dist: 60 }]
      })
    );
    const raidedLand = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        towers: 2,
        towerDecay: 80,
        raided: true,
        banks: [{ room: "W0N0", rcl: 7, storageEnergy: 0, dist: 60 }]
      })
    );
    const decayLand = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        towers: 2,
        towerDecay: 80,
        banks: [{ room: "W0N0", rcl: 7, storageEnergy: 0, dist: 60 }]
      })
    );

    const outOf = (p: ReturnType<typeof planRoom>): number => {
      const s = p.ops.find(isSendHaul)!;
      return s.inputs.supply.rate + spawnEnergyOf(p.ops, s.id);
    };
    const baseOut = outOf(baseLand);
    const raidedOut = outOf(raidedLand);
    const decayOut = outOf(decayLand);
    const towerOp = decayLand.ops.find(o => o.kind === "tower");
    assert.isOk(towerOp, "expected tower op");
    const towerUpkeep = rateOf(towerOp!.score, "upkeep");
    assert.isAbove(towerUpkeep, 0.7, "expected ~0.8 e/t tower upkeep for decay=80");
    assert.approximately(raidedOut, baseOut, 1e-6, "raided tower upkeep must stay 0");
    assert.isAtMost(
      decayOut,
      liveSurplusWithoutSends(decayLand.ops) - towerUpkeep + 1e-6,
      `decay land send+body (${decayOut.toFixed(2)}) must leave room for tower upkeep (${towerUpkeep.toFixed(2)})`
    );
    assert.isAtLeast(baseOut - decayOut, towerUpkeep - 1e-6, "decay must reduce send+body budget by tower upkeep");

    const baseTerm = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        withTerminal: true,
        donorTermEnergy: 0,
        towers: 2,
        towerDecay: 0,
        banks: [{ room: "W12S9", rcl: 7, storageEnergy: 0, dist: 120, withTerminal: true, terminalEnergy: 0 }]
      })
    );
    const decayTerm = planRoom(
      makeDonorGraph({
        storageEnergy: 0,
        withTerminal: true,
        donorTermEnergy: 0,
        towers: 2,
        towerDecay: 80,
        banks: [{ room: "W12S9", rcl: 7, storageEnergy: 0, dist: 120, withTerminal: true, terminalEnergy: 0 }]
      })
    );
    const termRate = (p: ReturnType<typeof planRoom>): number => {
      const s = p.ops.find((o): o is OpOf<"send"> => o.kind === "send")!;
      return (s.inputs.amount + s.inputs.cost) / TERMINAL_COOLDOWN;
    };
    assert.isAtLeast(
      termRate(baseTerm) - termRate(decayTerm),
      towerUpkeep - 0.15,
      "decay must reduce terminal send+tax budget by tower upkeep"
    );
  });

  it("still sends full receiver demand when bank holds 400k (no unnecessary division by 1+loss)", () => {
    const landPlan = planRoom(
      makeDonorGraph({
        storageEnergy: 400000,
        banks: [{ room: "W0N0", rcl: 7, storageEnergy: 0, dist: 40, inflowEt: 80 }]
      })
    );
    const wantEt = stockFlow(200000, 0) - 80;
    const landSend = landPlan.ops.find(isSendHaul);
    assert.isOk(landSend, "expected land send op");
    assert.approximately(
      landSend!.inputs.supply.rate,
      wantEt,
      0.5,
      `stocked 400k bank must still send full demand (${wantEt.toFixed(2)}), got ${landSend!.inputs.supply.rate.toFixed(2)}`
    );

    const termPlan = planRoom(
      makeDonorGraph({
        storageEnergy: 400000,
        withTerminal: true,
        donorTermEnergy: 50000,
        banks: [
          { room: "W12S9", rcl: 7, storageEnergy: 0, dist: 120, inflowEt: 80, withTerminal: true, terminalEnergy: 0 }
        ]
      })
    );
    const termSend = termPlan.ops.find((o): o is OpOf<"send"> => o.kind === "send");
    assert.isOk(termSend, "expected terminal send op");
    const expectedAmount = Math.floor(wantEt * TERMINAL_COOLDOWN);
    assert.isAtLeast(shipShare(3), 0.08);
    assert.approximately(
      termSend!.inputs.amount,
      expectedAmount,
      TERMINAL_COOLDOWN,
      `stocked 400k bank must still send full terminal demand (${expectedAmount}), got ${termSend!.inputs.amount}`
    );
  });
});
