import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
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

function makeLink(id: string, x: number, y: number): StructureLink {
  return {
    id,
    structureType: "link",
    pos: { x, y, roomName: "W0N0" },
    store: { energy: 0, getFreeCapacity: () => 800, getUsedCapacity: () => 0 }
  } as unknown as StructureLink;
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

function makeRoomGraph(opts: {
  room: string;
  rcl: number;
  storageEnergy: number;
  neighbor?: { room: string; rcl: number; storageEnergy: number; dist: number };
  ctrlLinkRange?: number;
  extraSources?: number;
  creeps?: unknown[];
}): NodeGraph {
  const { room, rcl, storageEnergy, neighbor, ctrlLinkRange, extraSources = 0, creeps = [] } = opts;
  const budget = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : 2300;
  const spawnCount = rcl >= 8 ? 3 : rcl >= 7 ? 2 : 1;
  const stor = makeStorage(room, storageEnergy);
  const spawnLink = ctrlLinkRange ? makeLink("sl", 25, 23) : undefined;
  const ctrlLink = ctrlLinkRange ? makeLink("cl", 25, Math.max(1, 23 - ctrlLinkRange)) : undefined;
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
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 25 - (ctrlLinkRange ? ctrlLinkRange + 2 : 15),
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    link: ctrlLink,
    controller: { level: rcl, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: ctrlLinkRange ? ctrlLinkRange + 2 : 15, steps: ctrlLinkRange ? ctrlLinkRange + 2 : 15, roaded: false, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  const src1 = makeSource(`src:${room}:1`, 14, 21, room);
  const src2 = makeSource(`src:${room}:2`, 36, 36, room);
  const sources = [src1, src2];
  for (let i = 0; i < extraSources; i++) {
    sources.push(makeSource(`src:${room}:x${i}`, 10 + i * 4, 15, room));
  }
  for (const s of sources) {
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
  if (neighbor) {
    const nBank: WorldNode = {
      id: `bank:${neighbor.room}`,
      kind: "bank",
      room: neighbor.room,
      x: 26,
      y: 26,
      bufferedEnergy: neighbor.storageEnergy,
      inflowEt: 0,
      stores: [makeStorage(neighbor.room, neighbor.storageEnergy)],
      edges: {}
    } as unknown as WorldNode;
    const nCtrl: WorldNode = {
      id: `ctrl:${neighbor.room}`,
      kind: "controller",
      room: neighbor.room,
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: { level: neighbor.rcl, ticksToDowngrade: 20000 },
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[nBank.id] = { dist: neighbor.dist, steps: neighbor.dist, roaded: false, tiles: 0 };
    banks.push(nBank);
    controllerNodes.push(nCtrl);
    nodes[nBank.id] = nBank;
    nodes[nCtrl.id] = nCtrl;
  }

  return {
    tick: 1000,
    roomName: room,
    rooms: {
      [room]: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps }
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
    built: { extension: rcl >= 8 ? 60 : rcl >= 7 ? 50 : 40, storage: 1, tower: 6, container: 5, link: 6 },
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
    spawnCount
  } as unknown as NodeGraph;
}

describe("LAST-ROOM and DONOR-RING", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  const liveCreep = (name: string, job: string, work: number, carry: number, move: number, room = "W1N1") => ({
    name,
    room: { name: room },
    body: [
      ...Array(work).fill({ type: "work", hits: 100 }),
      ...Array(carry).fill({ type: "carry", hits: 100 }),
      ...Array(move).fill({ type: "move", hits: 100 })
    ],
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => carry * 50 },
    spawning: false,
    ticksToLive: 1400,
    getActiveBodyparts: (t: string) => (t === "work" ? work : t === "carry" ? carry : t === "move" ? move : 0),
    memory: { job }
  });

  it("RCL8 with empty storage beside a climbing RCL7 room drops self-upgrade and forwards live mined surplus", () => {
    const graph = makeRoomGraph({
      room: "W1N1",
      rcl: 8,
      storageEnergy: 0,
      neighbor: { room: "W0N0", rcl: 7, storageEnergy: 0, dist: 39 },
      creeps: [
        liveCreep("m1", "mine:src:W1N1:1", 5, 0, 1),
        liveCreep("h1", "haul:src:W1N1:1->spawn:W1N1", 0, 5, 5)
      ]
    });
    const plan = planRoom(graph);
    assert.isFalse(
      plan.ops.some(o => o.kind === "upgrade"),
      `RCL8 should skip worthless self-upgrade while W0N0 climbs (got ${plan.chains.join(" | ")})`
    );
    assert.equal(plan.expectedCpEt, 0);
    const send = plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N0");
    assert.isOk(send, `RCL8 should forward live surplus to W0N0 (chains: ${plan.chains.join(" | ")})`);
    const build = plan.ops.find(o => o.kind === "build");
    const committed = send!.score.gives[0].rate + (build ? build.score.gives[0].rate : 0);
    assert.isAtLeast(
      committed,
      15,
      `expected >=15 e/t forwarded (or temporarily building), got ${committed} (${plan.chains.join(" | ")})`
    );
  });

  it("a room without labs feeds the climbing room that has boosts, and one with labs upgrades by itself", () => {
    const planned = (labs: number, focus?: string): string[] => {
      const graph = makeRoomGraph({
        room: "W1N1",
        rcl: 7,
        storageEnergy: 5000,
        neighbor: { room: "W0N1", rcl: 7, storageEnergy: 2000, dist: 50 }
      });
      const desk = (room: string, x: number): WorldNode =>
        ({
          id: `term:${room}`,
          kind: "terminal",
          room,
          x,
          y: 25,
          bufferedEnergy: 5000,
          edges: {},
          terminal: { ...makeStorage(room, 5000, x, 25), id: `desk_${room}`, structureType: "terminal" }
        } as unknown as WorldNode);
      const own = desk("W1N1", 28);
      const edge = { dist: 3, steps: 3, roaded: false, tiles: 0 };
      graph.spawnNode!.edges[own.id] = edge as never;
      own.edges[graph.spawnNode!.id] = edge as never;
      graph.nodes[own.id] = own;
      graph.terminalNode = own;
      graph.terminalTargets = [desk("W0N1", 28)];
      graph.focus = focus;
      if (labs) graph.labNode = { id: "lab", kind: "lab", room: "W1N1", x: 30, y: 25, edges: {}, labs: Array(labs).fill({ store: {}, pos: {} }) } as never;
      return planRoom(graph).ops.filter(o => o.kind === "upgrade" || o.kind === "send").map(o => o.kind);
    };
    assert.deepEqual(planned(0, "W0N1"), ["send"]);
    assert.include(planned(0), "upgrade");
    assert.include(planned(3, "W0N1"), "upgrade");
  });

  it("RCL8 beside only another RCL8 room keeps upgrading 15 CP/t and sends nothing (DONOR-RING)", () => {
    const graph = makeRoomGraph({
      room: "W1N1",
      rcl: 8,
      storageEnergy: 16000,
      neighbor: { room: "W0N1", rcl: 8, storageEnergy: 14000, dist: 39 },
      creeps: [
        liveCreep("m1", "mine:src:W1N1:1", 5, 0, 1),
        liveCreep("h1", "haul:src:W1N1:1->spawn:W1N1", 0, 5, 5)
      ]
    });
    const plan = planRoom(graph);
    assert.isTrue(plan.ops.some(o => o.kind === "upgrade"), "RCL8 must keep upgrading when no room is climbing");
    assert.isUndefined(
      plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N1"),
      "RCL8 must never send energy to another RCL8 room"
    );
  });

  it("RCL7 with a range-18 ctrlLink (~43 e/t cap) and >50 e/t inflow emits a bridgeTopUp haul even when staffed upgraders <= wiredEt", () => {
    const graph = makeRoomGraph({
      room: "W0N0",
      rcl: 7,
      storageEnergy: 90000,
      ctrlLinkRange: 18,
      extraSources: 4,
      creeps: [
        liveCreep("m1", "mine:src:W0N0:1", 5, 0, 1, "W0N0"),
        liveCreep("h1", "haul:src:W0N0:1->spawn:W0N0", 0, 5, 5, "W0N0"),
        liveCreep("u1", "upgrade:ctrl:W0N0", 15, 2, 2, "W0N0"),
        liveCreep("u2", "upgrade:ctrl:W0N0", 15, 2, 2, "W0N0")
      ]
    });
    const plan = planRoom(graph);
    const bridgeHaul = plan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:W0N0"
    );
    assert.isOk(
      bridgeHaul,
      `expected bridgeTopUp haul past range-18 ctrlLink cap (chains: ${plan.chains.join(" | ")})`
    );
    assert.isAbove(plan.expectedCpEt, 45, `expected >45 cp/t planned, got ${plan.expectedCpEt}`);
  });

  it("RCL8 keeps upgrading when the only climbing room has no land edge and no own terminal", () => {
    const graph = makeRoomGraph({
      room: "W1N1",
      rcl: 8,
      storageEnergy: 20000,
      neighbor: { room: "W0N0", rcl: 7, storageEnergy: 0, dist: 39 },
      creeps: [
        liveCreep("m1", "mine:src:W1N1:1", 5, 0, 1),
        liveCreep("h1", "haul:src:W1N1:1->spawn:W1N1", 0, 5, 5)
      ]
    });
    delete graph.spawnNode!.edges["bank:W0N0"];
    const plan = planRoom(graph);
    assert.isTrue(plan.ops.some(o => o.kind === "upgrade"), "RCL8 must keep upgrading when neighbor is unreachable");
  });

  it("RCL8 keeps self-upgrading when the climbing neighbor already has >= SEND_STOCK (200k+) banked", () => {
    const graph = makeRoomGraph({
      room: "W1N1",
      rcl: 8,
      storageEnergy: 20000,
      neighbor: { room: "W0N0", rcl: 7, storageEnergy: 200000, dist: 39 },
      creeps: [
        liveCreep("m1", "mine:src:W1N1:1", 5, 0, 1),
        liveCreep("h1", "haul:src:W1N1:1->spawn:W1N1", 0, 5, 5)
      ]
    });
    const plan = planRoom(graph);
    assert.isTrue(plan.ops.some(o => o.kind === "upgrade"), "RCL8 must keep upgrading when neighbor is already stocked");
  });

  it("sizes RCL8 -> climbing send fleet with balanced haulerFleetFor instead of 25C25M (d=45 <=16C, d=60 <=21C)", () => {
    for (const [room, dist, maxCarry] of [
      ["W1N0", 45, 16],
      ["W1N1", 60, 21]
    ] as const) {
      const graph = makeRoomGraph({
        room,
        rcl: 8,
        storageEnergy: 0,
        neighbor: { room: "W0N0", rcl: 7, storageEnergy: 0, dist },
        creeps: [
          liveCreep("m1", `mine:src:${room}:1`, 5, 0, 1, room),
          liveCreep("h1", `haul:src:${room}:1->spawn:${room}`, 0, 5, 5, room),
          liveCreep("m2", `mine:src:${room}:2`, 5, 0, 1, room),
          liveCreep("h2", `haul:src:${room}:2->spawn:${room}`, 0, 5, 5, room)
        ]
      });
      const paved = new Set<number>();
      for (let x = 1; x <= 48; x++) for (let y = 1; y <= 48; y++) paved.add(x * 50 + y);
      (graph as { roadPositions: Set<number> }).roadPositions = paved;
      const plan = planRoom(graph);
      const send = plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W0N0");
      assert.isOk(send, `expected send op from ${room} (chains: ${plan.chains.join(" | ")})`);
      const chain = plan.chains.find(c => c.startsWith("send:") && c.includes("-> W0N0"));
      const m = chain?.match(/send:\s*(\d+)xH\((\d+)C\)/);
      assert.isOk(m, `expected send chain label (${plan.chains.join(" | ")})`);
      const carry = Number(m![2]);
      assert.isAtMost(
        carry,
        maxCarry,
        `${room} @ d=${dist} oversized send hauler: ${carry}C > ${maxCarry}C (${chain})`
      );
    }
  });
});
