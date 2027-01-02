import { assert } from "chai";
import { assignCreeps, keepCrews } from "../../src/ops/planner";

type Body = { work?: number; carry?: number; move?: number };

const MINER: Body = { work: 5, move: 1 };
const CARRY_MINER: Body = { work: 5, carry: 1, move: 1 };
const POST_MINER: Body = { work: 5, carry: 1, move: 0 };
const HAULER: Body = { carry: 6, move: 3 };
const PURE_HAULER: Body = { carry: 6, move: 6 };

const creep = (
  name: string,
  job: string,
  body: Body,
  opts: { room?: string; ttl?: number; spawning?: boolean; lendTo?: string; recycle?: boolean } = {}
): any => ({
  name,
  memory: {
    job,
    ...(opts.lendTo ? { lendTo: opts.lendTo } : {}),
    ...(opts.recycle ? { recycle: true } : {})
  },
  spawning: opts.spawning ?? false,
  ticksToLive: opts.ttl ?? 141,
  room: { name: opts.room ?? "W0N0" },
  store: { energy: 0, getUsedCapacity: () => 0 },
  body: [
    ...Array(body.work ?? 0).fill({ type: "work", hits: 100 }),
    ...Array(body.carry ?? 0).fill({ type: "carry", hits: 100 }),
    ...Array(body.move ?? 0).fill({ type: "move", hits: 100 })
  ],
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const op = (id: string, priority: number, inputs: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  target: 1,
  priority,
  replaceLead: 0,
  inputs,
  score: { gives: [] }
});

function makeGraph(
  creeps: any[],
  overrides: {
    rcl?: number;
    spawnNode?: any;
    miningRoomOf?: Record<string, string>;
    raids?: Record<string, any>;
    cutOff?: Record<string, true>;
    nodes?: Record<string, any>;
    colony?: any;
  } = {}
): any {
  const spawnNode =
    "spawnNode" in overrides
      ? overrides.spawnNode
      : {
          id: "spawn:W1N1",
          kind: "spawn",
          room: "W1N1",
          x: 25,
          y: 25,
          bufferedEnergy: 0,
          edges: {},
          walks: { Spawn1: { "src:02": 35, "src:home": 5 } }
        };
  const nodes = overrides.nodes ?? {
    "src:02": {
      id: "src:02",
      kind: "source",
      room: "W0N0",
      x: 11,
      y: 9,
      bufferedEnergy: 0,
      sourceCapEt: 10,
      spots: 2,
      edges: {
        "spawn:W1N1": { to: "spawn:W1N1", dist: 36, steps: 35 },
        "ctrl:01": { to: "ctrl:01", dist: 38, steps: 37 }
      }
    },
    "src:road": {
      id: "src:road",
      kind: "source",
      room: "W0N0",
      x: 20,
      y: 9,
      bufferedEnergy: 0,
      sourceCapEt: 10,
      spots: 2,
      edges: {
        "spawn:W1N1": { to: "spawn:W1N1", dist: 20, steps: 20, roaded: true, swampTiles: 4 }
      }
    },
    "src:home": {
      id: "src:home",
      kind: "source",
      room: "W1N1",
      x: 24,
      y: 24,
      bufferedEnergy: 0,
      sourceCapEt: 10,
      spots: 1,
      posts: [{ x: 25, y: 24 }],
      edges: {
        "spawn:W1N1": { to: "spawn:W1N1", dist: 1, steps: 1 }
      }
    },
    "spawn:W1N1": spawnNode,
    "ctrl:01": { id: "ctrl:01", kind: "controller", room: "W1N1", x: 25, y: 10, bufferedEnergy: 0, edges: {} },
    "terminal:t1": { id: "terminal:t1", kind: "terminal", room: "W1N1", x: 26, y: 26, bufferedEnergy: 0, edges: {} }
  };
  return {
    roomName: "W1N1",
    raids: overrides.raids ?? {},
    cutOff: overrides.cutOff,
    hostiles: {},
    towers: [],
    unseen: [],
    tick: 13002,
    colony: overrides.colony,
    rooms: {
      W1N1: { creeps, energyAvailable: 300, energyCapacityAvailable: 1800, rcl: overrides.rcl ?? 4 }
    },
    relayNodes: [],
    sourceNodes: [],
    miningRoomOf: overrides.miningRoomOf ?? { "src:02": "W1N1", "src:road": "W1N1", "src:home": "W1N1" },
    nodes,
    spawnNode,
    controllerNode: nodes["ctrl:01"]
  };
}

const BASE_PLAN = {
  tick: 13002,
  room: "W1N1",
  chains: [],
  ops: [
    op("mine:src:other", 500, { sourceNodeId: "src:other" }),
    op("haul:src:other->spawn:W1N1", 400, { supply: { at: "src:other" }, toNodeId: "spawn:W1N1" })
  ]
} as any;

describe("ops keepCrews cold reset", () => {
  it("reconstructs retiring mine and paired haul ops when prior is undefined", () => {
    const miner = creep("mine_11627_Spawn1", "mine:src:02", MINER, { ttl: 141 });
    const hauler1 = creep("haul_12518_Spawn1", "haul:src:02->spawn:W1N1", PURE_HAULER, { ttl: 1051 });
    const hauler2 = creep("haul_12636_Spawn1", "haul:src:02->spawn:W1N1", PURE_HAULER, { room: "W1N1", ttl: 1211 });
    const graph = makeGraph([miner, hauler1, hauler2]);

    const merged = keepCrews(graph, BASE_PLAN, undefined);
    const mineOp = merged.ops.find(o => o.id === "mine:src:02") as any;
    const haulOp = merged.ops.find(o => o.id === "haul:src:02->spawn:W1N1") as any;

    assert.isDefined(mineOp, "dropped remote mine op must be reconstructed on cold reset");
    assert.isTrue(Boolean(mineOp?.retiring), "reconstructed mine op must be retiring");
    assert.equal(mineOp.target, 1);
    assert.equal(mineOp.inputs.sourceNodeId, "src:02");
    assert.equal(mineOp.inputs.crew.walk, 35);

    assert.isDefined(haulOp, "paired haul op must be reconstructed on cold reset");
    assert.isTrue(Boolean(haulOp?.retiring), "reconstructed haul op must be retiring");
    assert.equal(haulOp.target, 2);
    assert.equal(haulOp.inputs.supply.at, "src:02");
    assert.equal(haulOp.inputs.toNodeId, "spawn:W1N1");
    assert.equal(haulOp.inputs.dist, 36);
    assert.isFalse(merged.ops.some(o => o.kind === "spawn"), "retiring ops must never emit spawn ops");

    const idle: Creep[] = [];
    const moves = assignCreeps(graph, merged, idle);
    assert.isFalse(moves.has(miner), "miner must stay on its retiring op");
    assert.isFalse(moves.has(hauler1), "hauler1 must stay on its retiring op");
    assert.isFalse(moves.has(hauler2), "hauler2 must stay on its retiring op");
    assert.deepEqual(idle, []);

    const next = keepCrews(graph, BASE_PLAN, merged);
    assert.isTrue(next.ops.some(o => o.id === "mine:src:02" && o.retiring));
    assert.isTrue(next.ops.some(o => o.id === "haul:src:02->spawn:W1N1" && o.retiring));
  });

  it("reconstructs paired roadHaul ops using edge steps and swampTiles", () => {
    const miner = creep("m", "mine:src:road", MINER);
    const hauler = creep("h", "roadHaul:src:road->spawn:W1N1", HAULER);
    const merged = keepCrews(makeGraph([miner, hauler]), BASE_PLAN, undefined);
    const roadOp = merged.ops.find(o => o.id === "roadHaul:src:road->spawn:W1N1") as any;
    assert.isDefined(roadOp);
    assert.isTrue(Boolean(roadOp.retiring));
    assert.equal(roadOp.kind, "roadHaul");
    assert.equal(roadOp.inputs.tiles, 20);
    assert.equal(roadOp.inputs.swampTiles, 4);
  });

  it("does not reconstruct an old haul when the new plan already hauls the same source elsewhere", () => {
    const miner = creep("m", "mine:src:02", MINER);
    const hauler = creep("h", "haul:src:02->spawn:W1N1", PURE_HAULER);
    const reroutedPlan = {
      ...BASE_PLAN,
      ops: [
        ...BASE_PLAN.ops,
        op("mine:src:02", 490, { sourceNodeId: "src:02" }),
        op("haul:src:02->ctrl:01", 390, { supply: { at: "src:02" }, toNodeId: "ctrl:01" })
      ]
    };
    const merged = keepCrews(makeGraph([miner, hauler]), reroutedPlan, undefined);
    assert.isUndefined(merged.ops.find(o => o.id === "haul:src:02->spawn:W1N1"));
  });

  it("keeps home post miners with handTo and walk 0", () => {
    const miner = creep("pm", "mine:src:home", POST_MINER, { room: "W1N1" });
    const merged = keepCrews(makeGraph([miner]), BASE_PLAN, undefined);
    const mineOp = merged.ops.find(o => o.id === "mine:src:home") as any;
    assert.isDefined(mineOp);
    assert.isTrue(Boolean(mineOp.retiring));
    assert.equal(mineOp.inputs.handTo, "spawn:W1N1");
    assert.equal(mineOp.inputs.crew.walk, 0);
  });

  it("drops mine or haul when source node is missing, sealed without energy, or destination is missing", () => {
    const graph = makeGraph([
      creep("mGone", "mine:src:gone", MINER),
      creep("hGone", "haul:src:gone->spawn:W1N1", PURE_HAULER),
      creep("mSealed", "mine:src:sealed", MINER),
      creep("hBadDest", "haul:src:02->spawn:gone", PURE_HAULER),
      creep("mOk", "mine:src:02", MINER)
    ]);
    graph.nodes["src:sealed"] = {
      id: "src:sealed",
      kind: "source",
      room: "W0N0",
      x: 5,
      y: 5,
      sealed: true,
      bufferedEnergy: 0,
      edges: {}
    };
    const merged = keepCrews(graph, BASE_PLAN, undefined);
    assert.deepEqual(
      merged.ops.filter(o => o.retiring).map(o => o.id),
      ["mine:src:02"]
    );
  });

  it("drops haul when nobody mines its source and nothing lies there, but keeps it when energy lies there", () => {
    const dry = keepCrews(makeGraph([creep("h", "haul:src:02->spawn:W1N1", PURE_HAULER)]), BASE_PLAN, undefined);
    assert.deepEqual(
      dry.ops.filter(o => o.retiring).map(o => o.id),
      []
    );

    const wetGraph = makeGraph([creep("h", "haul:src:02->spawn:W1N1", PURE_HAULER)]);
    wetGraph.nodes["src:02"].bufferedEnergy = 300;
    const wet = keepCrews(wetGraph, BASE_PLAN, undefined);
    assert.deepEqual(
      wet.ops.filter(o => o.retiring).map(o => o.id),
      ["haul:src:02->spawn:W1N1"]
    );
  });

  it("ignores dead, zero-part, lent, and recycling creeps and non-source hauls", () => {
    const graph = makeGraph([
      creep("deadM", "mine:src:02", MINER, { ttl: 0 }),
      creep("zeroWork", "mine:src:02", { carry: 1, move: 1 }),
      creep("lentM", "mine:src:02", MINER, { lendTo: "W2N2" }),
      creep("recM", "mine:src:02", MINER, { recycle: true }),
      creep("zeroCarry", "haul:src:02->spawn:W1N1", { move: 1 }),
      creep("termLoad", "haul:spawn:W1N1->terminal:t1", PURE_HAULER, { room: "W1N1" }),
      creep("bridge", "haul:spawn:W1N1->ctrl:01", PURE_HAULER, { room: "W1N1" })
    ]);
    const merged = keepCrews(graph, BASE_PLAN, undefined);
    assert.deepEqual(
      merged.ops.filter(o => o.retiring).map(o => o.id),
      []
    );
  });

  it("does not resurrect during recovery or on an empty plan", () => {
    const miner = creep("m", "mine:src:02", MINER);
    const recovery = { ...BASE_PLAN, ops: [{ ...op("work:src:home", 1000), heartbeat: true }] };
    assert.deepEqual(
      keepCrews(makeGraph([miner]), recovery, undefined).ops.filter(o => o.retiring),
      []
    );
    assert.deepEqual(keepCrews(makeGraph([miner]), { ...BASE_PLAN, ops: [] }, undefined).ops, []);
  });

  it("does not resurrect when unowned, missing spawnNode, or owned by another home", () => {
    const miner = creep("m", "mine:src:02", MINER);
    const hauler = creep("h", "haul:src:02->spawn:W1N1", PURE_HAULER);
    assert.deepEqual(
      keepCrews(makeGraph([miner, hauler], { rcl: 0 }), BASE_PLAN, undefined).ops.filter(o => o.retiring),
      []
    );
    assert.deepEqual(
      keepCrews(makeGraph([miner, hauler], { spawnNode: null }), BASE_PLAN, undefined).ops.filter(o => o.retiring),
      []
    );
    assert.deepEqual(
      keepCrews(makeGraph([miner, hauler], { miningRoomOf: { "src:02": "W2N2" } }), BASE_PLAN, undefined).ops.filter(
        o => o.retiring
      ),
      []
    );
  });

  it("does not resurrect remote mine/haul in raided or cutOff rooms, but keeps home miners during a home raid", () => {
    const remM = creep("rm", "mine:src:02", MINER);
    const remH = creep("rh", "haul:src:02->spawn:W1N1", PURE_HAULER);
    const homeM = creep("hm", "mine:src:home", POST_MINER, { room: "W1N1" });
    assert.deepEqual(
      keepCrews(makeGraph([remM, remH], { raids: { W0N0: { npc: true } } }), BASE_PLAN, undefined).ops.filter(
        o => o.retiring
      ),
      []
    );
    assert.deepEqual(
      keepCrews(makeGraph([remM, remH], { cutOff: { W0N0: true } }), BASE_PLAN, undefined).ops.filter(o => o.retiring),
      []
    );
    const homeRaid = keepCrews(
      makeGraph([homeM], { raids: { W1N1: { npc: true } } }),
      BASE_PLAN,
      undefined
    );
    assert.deepEqual(
      homeRaid.ops.filter(o => o.retiring).map(o => o.id),
      ["mine:src:home"]
    );
  });

  it("lets one carrying miner go to be the first builder of an unbuilt non-colony site", () => {
    const buildPlan = { ...BASE_PLAN, ops: [...BASE_PLAN.ops, op("build:site", 220, { site: { room: "W1N1" } })] };
    const released = keepCrews(makeGraph([creep("cm", "mine:src:02", CARRY_MINER)]), buildPlan, undefined);
    assert.deepEqual(
      released.ops.filter(o => o.retiring).map(o => o.id),
      []
    );
    const keptZeroCarry = keepCrews(makeGraph([creep("m", "mine:src:02", MINER)]), buildPlan, undefined);
    assert.deepEqual(
      keptZeroCarry.ops.filter(o => o.retiring).map(o => o.id),
      ["mine:src:02"]
    );
  });
});
