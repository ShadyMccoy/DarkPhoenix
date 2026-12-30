import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";
import { makeCrewedOp } from "../../src/ops/kinds";
import { flow } from "../../src/ops/flow";
import type { NodeGraph, Op, OpPlan } from "../../src/ops/types";

const ROOM = "W1N1";
const COLONY = "W1N2";

function graphWith(creeps: { name: string; memory: { job?: string } }[], bufferedEnergy = 0): NodeGraph {
  return {
    tick: 100,
    roomName: ROOM,
    rooms: {
      [ROOM]: { energyAvailable: 1300, energyCapacityAvailable: 1300, creeps }
    },
    spawnNode: { id: `spawn:${ROOM}`, kind: "spawn", room: ROOM, x: 25, y: 25, bufferedEnergy, edges: {} },
    controllerNode: {
      id: `ctrl:${ROOM}`,
      kind: "controller",
      room: ROOM,
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: { level: 4, ticksToDowngrade: 20000 },
      edges: {}
    },
    sourceNodes: [],
    controllerNodes: [],
    relayNodes: [],
    nodes: {
      [`src:colony`]: { id: "src:colony", kind: "source", room: COLONY, x: 14, y: 22, edges: {} }
    },
    colony: { room: COLONY, controllerNodeId: `ctrl:${COLONY}` },
    built: { extension: 20, storage: 1 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    spawnCount: 1
  } as unknown as NodeGraph;
}

describe("young-colony: settling builders stay in pickSpawn mustHave", () => {
  it("prioritizes settling build #2 ahead of home upgrade and non-settling build once its miner lives", () => {
    const [minerSpawn, mine] = makeCrewedOp(
      "mine",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        sourceNodeId: "src:colony",
        body: { work: 5, carry: 0, move: 5 },
        count: 1,
        walk: 40,
        sourceRate: 10
      },
      { priority: 385, replaceLead: 70 }
    );
    const [settleHands, settleBuild] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", "src:colony", 10),
        site: { id: "spawnSite", room: COLONY, x: 25, y: 25, structureType: "spawn", cost: 15000, gainEt: 0, forNodeId: "", why: "" },
        body: { work: 3, carry: 3, move: 6 },
        count: 3,
        walk: 40,
        dist: 11
      },
      { priority: 225, replaceLead: 70 }
    );
    const [homeBuildHands, homeBuild] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", `spawn:${ROOM}`, 10),
        site: { id: "extSite", room: ROOM, x: 27, y: 27, structureType: "extension", cost: 3000, gainEt: 1, forNodeId: "", why: "" },
        body: { work: 3, carry: 3, move: 6 },
        count: 1,
        walk: 5,
        dist: 5
      },
      { priority: 220, replaceLead: 20 }
    );
    const [upHands, homeUpgrade] = makeCrewedOp(
      "upgrade",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", `spawn:${ROOM}`, 10),
        controllerNodeId: `ctrl:${ROOM}`,
        body: { work: 5, carry: 1, move: 1 },
        count: 1,
        walk: 15,
        dist: 15,
        eachCap: 100
      },
      { priority: 100, replaceLead: 30 }
    );
    const ops: Op[] = [minerSpawn, mine, settleHands, settleBuild, homeBuildHands, homeBuild, upHands, homeUpgrade];
    const plan: OpPlan = { tick: 100, room: ROOM, ops, expectedCpEt: 5, expectedMinedEt: 10, chains: [] };
    const creeps = [
      { name: "m1", spawning: false, ticksToLive: 1500, getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 5 : 0), memory: { job: mine.id } },
      { name: "b1", spawning: false, ticksToLive: 1500, getActiveBodyparts: (t: string) => (t === "work" ? 3 : t === "carry" ? 3 : t === "move" ? 6 : 0), memory: { job: settleBuild.id } }
    ];
    const pick = pickSpawn(graphWith(creeps, 1000), plan);
    assert.equal(pick.op?.id, settleBuild.id, `expected settling build #2 (${settleBuild.id}), got ${pick.op?.id} (${pick.rule})`);
  });

  it("pairs each settling miner with its first settling builder ahead of a second unstaffed settling miner", () => {
    const g = (creeps: { name: string; spawning: boolean; ticksToLive: number; getActiveBodyparts: (t: string) => number; memory: { job?: string } }[]) => {
      const base = graphWith(creeps, 1000);
      base.nodes["src:colony2"] = { id: "src:colony2", kind: "source", room: COLONY, x: 35, y: 22, edges: {} } as never;
      return base;
    };
    const [m1Spawn, mine1] = makeCrewedOp(
      "mine",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        sourceNodeId: "src:colony",
        body: { work: 5, carry: 0, move: 5 },
        count: 1,
        walk: 40,
        sourceRate: 10
      },
      { priority: 385, replaceLead: 70 }
    );
    const [b1Hands, build1] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", "src:colony", 10),
        site: { id: "spawnSite", room: COLONY, x: 25, y: 25, structureType: "spawn", cost: 15000, gainEt: 0, forNodeId: "", why: "" },
        body: { work: 3, carry: 3, move: 6 },
        count: 3,
        walk: 40,
        dist: 11
      },
      { priority: 225, replaceLead: 70 }
    );
    const [m2Spawn, mine2] = makeCrewedOp(
      "mine",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        sourceNodeId: "src:colony2",
        body: { work: 5, carry: 0, move: 5 },
        count: 1,
        walk: 45,
        sourceRate: 10
      },
      { priority: 385, replaceLead: 70 }
    );
    const [b2Hands, build2] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", "src:colony2", 10),
        site: { id: "spawnSite", room: COLONY, x: 25, y: 25, structureType: "spawn", cost: 15000, gainEt: 0, forNodeId: "", why: "" },
        body: { work: 3, carry: 3, move: 6 },
        count: 3,
        walk: 45,
        dist: 12
      },
      { priority: 225, replaceLead: 70 }
    );
    const ops: Op[] = [m1Spawn, mine1, b1Hands, build1, m2Spawn, mine2, b2Hands, build2];
    const plan: OpPlan = { tick: 100, room: ROOM, ops, expectedCpEt: 5, expectedMinedEt: 20, chains: [] };
    const m1 = {
      name: "m1",
      spawning: false,
      ticksToLive: 1500,
      getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 5 : 0),
      memory: { job: mine1.id }
    };
    const b1 = {
      name: "b1",
      spawning: false,
      ticksToLive: 1500,
      getActiveBodyparts: (t: string) => (t === "work" ? 3 : t === "carry" ? 3 : t === "move" ? 6 : 0),
      memory: { job: build1.id }
    };
    const m2 = {
      name: "m2",
      spawning: false,
      ticksToLive: 1500,
      getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 5 : 0),
      memory: { job: mine2.id }
    };

    const first = pickSpawn(g([]), plan);
    assert.equal(first.op?.id, mine1.id, `expected settling miner #1 first (${mine1.id}), got ${first.op?.id} (${first.rule})`);

    const second = pickSpawn(g([m1]), plan);
    assert.equal(
      second.op?.id,
      build1.id,
      `expected settling builder #1 (${build1.id}) once miner #1 is staffed, got ${second.op?.id} (${second.rule})`
    );

    const third = pickSpawn(g([m1, b1]), plan);
    assert.equal(
      third.op?.id,
      mine2.id,
      `expected settling miner #2 (${mine2.id}) ahead of settling builder #1's second creep, got ${third.op?.id} (${third.rule})`
    );

    const fourth = pickSpawn(g([m1, b1, m2]), plan);
    assert.equal(
      fourth.op?.id,
      build2.id,
      `expected settling builder #2 (${build2.id}) once miner #2 is staffed, got ${fourth.op?.id} (${fourth.rule})`
    );
  });
});

describe("young-colony: settling ops preempt unstaffed non-primary home-source haulers", () => {
  type TestCreep = {
    name: string;
    spawning: boolean;
    ticksToLive: number;
    getActiveBodyparts: (t: string) => number;
    memory: { job?: string };
  };
  const bodyFn = (work: number, carry: number, move: number) => (t: string) =>
    t === "work" ? work : t === "carry" ? carry : t === "move" ? move : 0;
  const makeFixture = (creeps: TestCreep[], bufferedEnergy: number, includeHome2Haul = true) => {
    const g = graphWith(creeps, bufferedEnergy);
    g.nodes["src:home0"] = { id: "src:home0", kind: "source", room: ROOM, x: 10, y: 25, edges: {} } as never;
    g.nodes["src:home1"] = { id: "src:home1", kind: "source", room: ROOM, x: 40, y: 25, edges: {} } as never;
    const [m0Spawn, m0] = makeCrewedOp(
      "mine",
      ROOM,
      { spawnNodeId: `spawn:${ROOM}`, sourceNodeId: "src:home0", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 10, sourceRate: 10 },
      { priority: 500, replaceLead: 30 }
    );
    const [h0Hands, h0] = makeCrewedOp(
      "haul",
      ROOM,
      { spawnNodeId: `spawn:${ROOM}`, supply: flow("energy", "src:home0", 10), toNodeId: `spawn:${ROOM}`, body: { work: 0, carry: 5, move: 5 }, count: 1, dist: 10, walk: 10 },
      { priority: 400, replaceLead: 30 }
    );
    const [m1Spawn, m1] = makeCrewedOp(
      "mine",
      ROOM,
      { spawnNodeId: `spawn:${ROOM}`, sourceNodeId: "src:home1", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 15, sourceRate: 10 },
      { priority: 490, replaceLead: 30 }
    );
    const [h1Hands, h1] = makeCrewedOp(
      "haul",
      ROOM,
      { spawnNodeId: `spawn:${ROOM}`, supply: flow("energy", "src:home1", 10), toNodeId: `spawn:${ROOM}`, body: { work: 0, carry: 5, move: 5 }, count: 1, dist: 15, walk: 15 },
      { priority: 390, replaceLead: 60 }
    );
    const [smSpawn, settleMine] = makeCrewedOp(
      "mine",
      ROOM,
      { spawnNodeId: `spawn:${ROOM}`, sourceNodeId: "src:colony", body: { work: 5, carry: 0, move: 5 }, count: 1, walk: 40, sourceRate: 10 },
      { priority: 385, replaceLead: 70 }
    );
    const [sbHands, settleBuild] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", "src:colony", 10),
        site: { id: "spawnSite", room: COLONY, x: 25, y: 25, structureType: "spawn", cost: 15000, gainEt: 0, forNodeId: "", why: "" },
        body: { work: 4, carry: 6, move: 10 },
        count: 3,
        walk: 40,
        dist: 11
      },
      { priority: 225, replaceLead: 70 }
    );
    const ops: Op[] = [m0Spawn, m0, h0Hands, h0, m1Spawn, m1, ...(includeHome2Haul ? [h1Hands, h1] : []), smSpawn, settleMine, sbHands, settleBuild];
    const plan: OpPlan = { tick: 100, room: ROOM, ops, expectedCpEt: 0, expectedMinedEt: 30, chains: [] };
    return { g, plan, m0, h0, m1, h1, settleMine, settleBuild };
  };

  it("picks unstaffed settling miner over unstaffed non-primary home-source hauler when buffered energy exists", () => {
    const base = makeFixture([], 500);
    const creeps: TestCreep[] = [
      { name: "m0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m0.id } },
      { name: "h0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(0, 5, 5), memory: { job: base.h0.id } },
      { name: "m1", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m1.id } }
    ];
    const { g, plan, settleMine } = makeFixture(creeps, 500);
    const pick = pickSpawn(g, plan);
    assert.equal(pick.op?.id, settleMine.id, `expected settling miner (${settleMine.id}), got ${pick.op?.id} (${pick.rule})`);
  });

  it("picks unstaffed settling builder over unstaffed non-primary home-source hauler once its settling miner is staffed", () => {
    const base = makeFixture([], 500);
    const creeps: TestCreep[] = [
      { name: "m0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m0.id } },
      { name: "h0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(0, 5, 5), memory: { job: base.h0.id } },
      { name: "m1", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m1.id } },
      { name: "sm", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 5), memory: { job: base.settleMine.id } }
    ];
    const { g, plan, settleBuild } = makeFixture(creeps, 500);
    const pick = pickSpawn(g, plan);
    assert.equal(pick.op?.id, settleBuild.id, `expected settling builder (${settleBuild.id}), got ${pick.op?.id} (${pick.rule})`);
  });

  it("does not preempt non-primary home-source hauler when bufferedEnergy and bankFlow are both zero", () => {
    const base = makeFixture([], 0);
    const creeps: TestCreep[] = [
      { name: "m0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m0.id } },
      { name: "h0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(0, 5, 5), memory: { job: base.h0.id } },
      { name: "m1", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m1.id } }
    ];
    const { g, plan, h1 } = makeFixture(creeps, 0);
    const pick = pickSpawn(g, plan);
    assert.equal(pick.op?.id, h1.id, `expected home2 hauler (${h1.id}) when unbuffered, got ${pick.op?.id} (${pick.rule})`);
  });

  it("does not preempt when primary feed hauler is missing", () => {
    const base = makeFixture([], 500);
    const creeps: TestCreep[] = [
      { name: "m0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m0.id } },
      { name: "m1", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m1.id } }
    ];
    const { g, plan, h0 } = makeFixture(creeps, 500);
    const pick = pickSpawn(g, plan);
    assert.equal(pick.op?.id, h0.id, `expected primary hauler (${h0.id}), got ${pick.op?.id} (${pick.rule})`);
  });

  it("does not preempt a live expiring non-primary home-source hauler", () => {
    const base = makeFixture([], 500);
    const creeps: TestCreep[] = [
      { name: "m0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m0.id } },
      { name: "h0", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(0, 5, 5), memory: { job: base.h0.id } },
      { name: "m1", spawning: false, ticksToLive: 1400, getActiveBodyparts: bodyFn(5, 0, 1), memory: { job: base.m1.id } },
      { name: "h1", spawning: false, ticksToLive: 40, getActiveBodyparts: bodyFn(0, 5, 5), memory: { job: base.h1.id } }
    ];
    const { g, plan, h1 } = makeFixture(creeps, 500);
    const pick = pickSpawn(g, plan);
    assert.equal(pick.op?.id, h1.id, `expected expiring home2 hauler (${h1.id}), got ${pick.op?.id} (${pick.rule})`);
  });
});

