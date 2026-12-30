import { assert } from "chai";
import type { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { evaluatePlan, imagine, plan } from "../../src/ops/imagine";
import { makeCrewedOp, makeOp } from "../../src/ops/kinds";
import { scoreReserve } from "../../src/ops/ops";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan } from "../../src/ops/types";
import { usualWorth } from "../../src/ops/worth";

Object.assign(global, require("@screeps/common/lib/constants"));

const HOME = "W91N91";
const gameHost = global as unknown as { Game?: unknown };

function withFakeGame<T>(fn: () => T): T {
  const before = gameHost.Game;
  gameHost.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }) }
  };
  try {
    return fn();
  } finally {
    gameHost.Game = before;
  }
}

const makePlan = (ops: Op[], expectedMinedEt = 40): OpPlan => ({
  tick: 1000,
  room: HOME,
  ops,
  chains: [],
  expectedCpEt: 0,
  expectedMinedEt,
  expectedSpawnLoad: 0,
  expectedCpuPerTick: 0
});

describe("op-imagine: op-agnostic evaluation and realistic synthetic graphs", () => {
  it("sums all mineral-extracting ops and ignores non-extracting mineral ops in oreNet", () => {
    const mineral = { type: "X", amount: 70000, walk: 15 };
    const m0 = makeCrewedOp(
      "mineMineral",
      HOME,
      { spawnNodeId: `spawn:${HOME}`, mineralNodeId: "mineral:0", mineralRate: 5, body: { work: 15, carry: 0, move: 4 }, count: 1, walk: 15 },
      { priority: 80, replaceLead: 0 }
    );
    const m1 = makeCrewedOp(
      "mineMineral",
      HOME,
      { spawnNodeId: `spawn:${HOME}`, mineralNodeId: "mineral:1", mineralRate: 5, body: { work: 15, carry: 0, move: 4 }, count: 1, walk: 15 },
      { priority: 80, replaceLead: 0 }
    );
    const m2 = makeCrewedOp(
      "mineMineral",
      HOME,
      { spawnNodeId: `spawn:${HOME}`, mineralNodeId: "mineral:2", mineralRate: 5, body: { work: 15, carry: 0, move: 4 }, count: 1, walk: 15 },
      { priority: 80, replaceLead: 0 }
    );
    const h0 = makeCrewedOp(
      "haulMineral",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        supply: flow("mineral", "mineral:0", 5),
        toNodeId: "terminal:home",
        dist: 15,
        fuel: 0,
        body: { work: 0, carry: 4, move: 2 },
        count: 1,
        walk: 15
      },
      { priority: 75, replaceLead: 0 }
    );
    const minHaul = makeCrewedOp(
      "minHaul",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        terminalNodeId: "terminal:home",
        dist: 2,
        resources: ["X" as ResourceConstant],
        fuel: 0,
        body: { work: 0, carry: 4, move: 4 },
        count: 1,
        walk: 2
      },
      { priority: 65, replaceLead: 0 }
    );
    const react = makeCrewedOp(
      "react",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        labNodeId: "lab:home",
        goal: null,
        rate: 1,
        body: { work: 0, carry: 4, move: 4 },
        count: 1,
        walk: 2
      },
      { priority: 60, replaceLead: 0 }
    );
    const sell = makeOp(
      "sell",
      HOME,
      { terminalNodeId: "terminal:home", resource: "X", orderId: "o1", price: 3, amount: 500, leave: 0, shipEach: 0.1 },
      { priority: 50, replaceLead: 0 }
    );
    const bid = makeOp(
      "bid",
      HOME,
      { terminalNodeId: "terminal:home", resource: "X", price: 3, amount: 500, rate: 4, planned: 1000 },
      { priority: 50, replaceLead: 0 }
    );

    const one = evaluatePlan(makePlan([...m0, ...h0]), { rcl: 8, mineral });
    const three = evaluatePlan(
      makePlan([...m0, ...m1, ...m2, ...h0, ...minHaul, ...react, sell, bid]),
      { rcl: 8, mineral }
    );

    const rate3 = m0[1].score.gives[0].rate + m1[1].score.gives[0].rate + m2[1].score.gives[0].rate;
    const crew3 = m0[0].score.energyEt + m1[0].score.energyEt + m2[0].score.energyEt + h0[0].score.energyEt + minHaul[0].score.energyEt + react[0].score.energyEt;
    const digs3 = mineral.amount / rate3;
    const expected3 = (digs3 / (digs3 + MINERAL_REGEN_TIME)) * (rate3 * usualWorth("X") - crew3);

    assert.closeTo(three.ore, expected3, 1e-12);
    assert.isAbove(three.ore, one.ore);
    assert.closeTo(three.net, 40 + three.ore, 1e-12, "mineral hires must not be double-counted in bodies");
  });

  it("charges dutyCycle ops at steady rate whether target count is 1 or 0", () => {
    const body = { work: 0, carry: 0, move: 6, claim: 6 };
    const active = makeCrewedOp(
      "reserve",
      HOME,
      { spawnNodeId: `spawn:${HOME}`, controllerNodeId: "ctrl:W93N91", sources: 2, body, count: 1, walk: 70 },
      { priority: 380, replaceLead: 0 }
    );
    const paused = makeCrewedOp(
      "reserve",
      HOME,
      { spawnNodeId: `spawn:${HOME}`, controllerNodeId: "ctrl:W93N91", sources: 2, body, count: 0, walk: 70 },
      { priority: 380, replaceLead: 0 }
    );
    const mine = makeCrewedOp(
      "mine",
      HOME,
      { spawnNodeId: `spawn:${HOME}`, sourceNodeId: "src:0", sourceRate: 10, body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 10 },
      { priority: 500, replaceLead: 0 }
    );
    const up = makeCrewedOp(
      "upgrade",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        supply: flow("energy", "ctrl:home", 10),
        controllerNodeId: "ctrl:home",
        eachCap: 15,
        dist: 0,
        body: { work: 10, carry: 1, move: 5 },
        count: 1,
        walk: 10
      },
      { priority: 100, replaceLead: 0 }
    );

    const expectedReserve = scoreReserve(body, 70, 2).consumes.energyEt;
    const resActive = evaluatePlan(makePlan([...mine, ...up, ...active], 20), { rcl: 8 });
    const resPaused = evaluatePlan(makePlan([...mine, ...up, ...paused], 20), { rcl: 8 });

    assert.closeTo(resActive.net, 20 - mine[0].score.energyEt - expectedReserve, 1e-12);
    assert.closeTo(resPaused.net, 20 - mine[0].score.energyEt - expectedReserve, 1e-12);
  });

  it("counts sent energy generically across haul, roadHaul, link, and send using graph.banks", () => {
    const graph = imagine({ rcl: 8, bank: 500000, neighbour: { walk: 60, rcl: 6 } });
    const bankId = graph.banks![0].id;
    const bankRoom = graph.banks![0].room;
    const haul = makeCrewedOp(
      "haul",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        supply: flow("energy", `spawn:${HOME}`, 10),
        toNodeId: bankId,
        dist: 60,
        body: { work: 0, carry: 20, move: 20 },
        count: 2,
        walk: 1
      },
      { priority: 70, replaceLead: 0 }
    );
    const roadHaul = makeCrewedOp(
      "roadHaul",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        supply: flow("energy", `spawn:${HOME}`, 8),
        toNodeId: bankId,
        dist: 60,
        tiles: 60,
        body: { work: 0, carry: 20, move: 10 },
        count: 2,
        walk: 1
      },
      { priority: 70, replaceLead: 0 }
    );
    const localHaul = makeCrewedOp(
      "haul",
      HOME,
      {
        spawnNodeId: `spawn:${HOME}`,
        supply: flow("energy", "src:0", 10),
        toNodeId: `spawn:${HOME}`,
        dist: 10,
        body: { work: 0, carry: 6, move: 6 },
        count: 1,
        walk: 10
      },
      { priority: 400, replaceLead: 0 }
    );
    const link = makeOp(
      "link",
      HOME,
      { supply: flow("energy", `spawn:${HOME}`, 10), toNodeId: bankId, range: 10 },
      { priority: 70, replaceLead: 0 }
    );
    const send = makeOp(
      "send",
      HOME,
      { terminalNodeId: "terminal:home", toRoom: bankRoom, amount: 1000, cost: 200, range: 1 },
      { priority: 70, replaceLead: 0 }
    );

    const out = evaluatePlan(makePlan([...haul, ...roadHaul, ...localHaul, link, send], 20), { rcl: 8 }, graph);
    const expected =
      haul[1].score.gives[0].rate +
      roadHaul[1].score.gives[0].rate +
      link.score.gives[0].rate +
      send.score.gives[0].rate;
    assert.closeTo(out.sent, expected, 1e-12);
    assert.isAbove(expected, 20);
  });

  it("supports per-node spots and realistic defaults in imagine()", () => {
    const bare = imagine({ rcl: 8, mineral: { type: "H", amount: 70000, walk: 15 }, labs: 6, relays: [20], neighbour: { walk: 60, rcl: 6 } });
    assert.equal(bare.spawnNode!.spots, 8);
    assert.equal(bare.terminalNode!.spots, 8);
    assert.equal(bare.banks![0].spots, 8);
    assert.equal(bare.relayNodes[0].spots, 8);
    assert.equal(bare.labNode!.spots, 2);
    assert.equal(bare.sourceNodes[0].spots, 5);
    assert.equal(bare.controllerNode!.spots, 5);
    assert.equal(bare.mineralNode!.spots, 5);

    const custom = imagine({
      rcl: 8,
      sources: [{ walk: 10, spots: 1 }, { walk: 20, spots: 3 }],
      remotes: [{ room: "W92N91", walk: 45, spots: 2 }],
      controllerSpots: 4,
      mineral: { type: "H", amount: 70000, walk: 15, spots: 1 }
    });
    assert.equal(custom.sourceNodes[0].spots, 1);
    assert.equal(custom.sourceNodes[1].spots, 3);
    assert.equal(custom.sourceNodes[2].spots, 2);
    assert.equal(custom.controllerNode!.spots, 4);
    assert.equal(custom.mineralNode!.spots, 1);

    const oneSpot = withFakeGame(() => {
      const cfg = { rcl: 8, bank: 500000, mineral: { type: "H", amount: 70000, walk: 15, spots: 1 } };
      return planRoom(imagine(cfg), planRoom(imagine(cfg)));
    });
    const threeSpots = withFakeGame(() => {
      const cfg = { rcl: 8, bank: 500000, mineral: { type: "H", amount: 70000, walk: 15, spots: 3 } };
      return planRoom(imagine(cfg), planRoom(imagine(cfg)));
    });
    const oneMiner = oneSpot.ops.find(o => o.kind === "mineMineral");
    const threeMiner = threeSpots.ops.find(o => o.kind === "mineMineral");
    assert.equal(oneMiner?.target, 1);
    assert.isAtLeast(threeMiner?.target ?? 0, 2);
  });

  it("passes optional swampTiles through on edges without altering default edges", () => {
    const plain = imagine({ rcl: 8, sources: [10], remotes: [45], upgrade: 12, mineral: { type: "H", amount: 70000, walk: 15 }, neighbour: { walk: 60, rcl: 6 } });
    assert.isUndefined(plain.spawnNode!.edges["src:0"].swampTiles);
    assert.isUndefined(plain.spawnNode!.edges["src:1"].swampTiles);
    assert.isUndefined(plain.spawnNode!.edges["ctrl:home"].swampTiles);
    assert.isUndefined(plain.spawnNode!.edges["mineral:home"].swampTiles);
    assert.isUndefined(plain.spawnNode!.edges["bank:W0N1"].swampTiles);

    const swampy = imagine({
      rcl: 8,
      sources: [{ walk: 10, swampTiles: 4 }],
      remotes: [{ room: "W92N91", walk: 45, swampTiles: 12 }],
      upgrade: 12,
      upgradeSwampTiles: 3,
      mineral: { type: "H", amount: 70000, walk: 15, swampTiles: 5 },
      neighbour: { walk: 60, rcl: 6, swampTiles: 9 }
    });
    assert.equal(swampy.spawnNode!.edges["src:0"].swampTiles, 4);
    assert.equal(swampy.nodes["src:0"].edges[swampy.spawnNode!.id].swampTiles, 4);
    assert.equal(swampy.spawnNode!.edges["src:1"].swampTiles, 12);
    assert.equal(swampy.nodes["src:1"].edges[swampy.spawnNode!.id].swampTiles, 12);
    assert.equal(swampy.spawnNode!.edges["ctrl:home"].swampTiles, 3);
    assert.equal(swampy.controllerNode!.edges[swampy.spawnNode!.id].swampTiles, 3);
    assert.equal(swampy.spawnNode!.edges["mineral:home"].swampTiles, 5);
    assert.equal(swampy.terminalNode!.edges["mineral:home"].swampTiles, 5);
    assert.equal(swampy.spawnNode!.edges["bank:W0N1"].swampTiles, 9);
  });

  it("models optional links, relays, labs, and towers cleanly", () => {
    const linked = imagine({ rcl: 6, sources: [10, 20], upgrade: 12, links: { spawn: true, controller: true, sources: [0] } });
    assert.isDefined(linked.spawnNode!.link);
    assert.isDefined(linked.controllerNode!.link);
    assert.isDefined(linked.sourceNodes[0].link);
    assert.isUndefined(linked.sourceNodes[1].link);
    assert.equal(linked.built[STRUCTURE_LINK], 3);
    assert.isAbove(linked.spawnNode!.link!.pos.getRangeTo(linked.controllerNode!.link!.pos), 0);

    const linkPlan = withFakeGame(() => planRoom(linked, planRoom(imagine({ rcl: 6, sources: [10, 20], upgrade: 12, links: { spawn: true, controller: true, sources: [0] } }))));
    assert.isTrue(linkPlan.ops.some(o => o.kind === "link"), "expected planner to use synthetic links");

    const relayed = imagine({ rcl: 8, sources: [10], remotes: [{ room: "W92N91", walk: 50 }], links: { spawn: true }, relays: [20] });
    assert.equal(relayed.relayNodes.length, 1);
    assert.isDefined(relayed.relayNodes[0].link);
    assert.equal(relayed.built[STRUCTURE_LINK], 2);
    assert.equal(relayed.spawnNode!.edges[relayed.relayNodes[0].id].dist, 20);
    assert.equal(relayed.sourceNodes[1].edges[relayed.relayNodes[0].id].dist, 30);
    assert.equal(relayed.spawnNode!.walks!.S0[relayed.relayNodes[0].id], 20);

    const twoLabs = imagine({ rcl: 6, labs: 2 });
    assert.equal(twoLabs.built[STRUCTURE_LAB], 2);
    assert.isNull(twoLabs.labNode);

    const sixLabs = imagine({ rcl: 7, labs: 6 });
    assert.equal(sixLabs.built[STRUCTURE_LAB], 6);
    assert.isNotNull(sixLabs.terminalNode);
    assert.isNotNull(sixLabs.labNode);
    assert.equal(sixLabs.labNode!.labs!.length, 6);
    assert.equal(sixLabs.labNode!.posts!.length, 2);

    const defended = imagine({ rcl: 7, towers: 3 });
    assert.equal(defended.towers.length, 3);
    assert.equal(defended.built[STRUCTURE_TOWER], 3);
    const towerPlan = withFakeGame(() => planRoom(defended, planRoom(imagine({ rcl: 7, towers: 3 }))));
    assert.isTrue(towerPlan.ops.some(o => o.kind === "tower"), "expected planner to emit tower op");
  });

  it("populates realistic fakeCreep body arrays and getActiveBodyparts matching each job role", () => {
    const plain = imagine({ rcl: 6, sources: [10, 20] });
    const [miner, filler, hauler] = plain.rooms[HOME].creeps;
    assert.isAbove(miner.body.length, 0);
    assert.equal(miner.getActiveBodyparts(WORK), 5);
    assert.equal(miner.getActiveBodyparts(CARRY), 0);
    assert.equal(miner.getActiveBodyparts(MOVE), 1);
    assert.equal(miner.getActiveBodyparts(CLAIM), 0);
    assert.equal(miner.store.getCapacity(), 0);

    assert.isAbove(filler.body.length, 0);
    assert.equal(filler.getActiveBodyparts(WORK), 0);
    assert.equal(filler.getActiveBodyparts(CARRY), 5);
    assert.equal(filler.getActiveBodyparts(MOVE), 5);
    assert.equal(filler.store.getCapacity(), 5 * CARRY_CAPACITY);

    assert.isAbove(hauler.body.length, 0);
    assert.equal(hauler.getActiveBodyparts(WORK), 0);
    assert.equal(hauler.getActiveBodyparts(CARRY), 5);
    assert.equal(hauler.getActiveBodyparts(MOVE), 5);
    assert.equal(hauler.store.getCapacity(), 5 * CARRY_CAPACITY);

    const linked: NodeGraph = imagine({ rcl: 6, sources: [10, 20], links: { spawn: true, sources: [0] } });
    const linkedMiner = linked.rooms[HOME].creeps[0];
    assert.equal(linkedMiner.getActiveBodyparts(WORK), 5);
    assert.equal(linkedMiner.getActiveBodyparts(CARRY), 1);
    assert.equal(linkedMiner.getActiveBodyparts(MOVE), 1);
    assert.equal(linkedMiner.store.getCapacity(), CARRY_CAPACITY);
  });

  it("places unlinked ctrlNode at upgrade distance matching controller.pos instead of overlapping spawnNode", () => {
    const graph = imagine({ rcl: 6, sources: [10, 20], upgrade: 12 });
    const spawn = graph.spawnNode!;
    const ctrl = graph.controllerNode!;
    assert.isUndefined(ctrl.link);
    assert.equal(ctrl.y, 13);
    assert.equal(ctrl.controller!.pos.y, ctrl.y);
    assert.equal(Math.max(Math.abs(spawn.x - ctrl.x), Math.abs(spawn.y - ctrl.y)), 12);
    assert.isAbove(
      Math.max(Math.abs(spawn.x - ctrl.x), Math.abs(spawn.y - ctrl.y)),
      4,
      "unlinked ctrlNode must not falsely satisfy bankInReach"
    );
  });

  it("keeps bare plan() compatible with existing callers", () => {
    const result = plan({ rcl: 8, sources: [10, 20] });
    assert.isAbove(result.expectedMinedEt, 0);
    assert.isNumber(result.net);
  });
});
