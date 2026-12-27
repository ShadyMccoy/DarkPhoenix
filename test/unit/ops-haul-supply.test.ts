import { assert } from "chai";
import { assignCreeps, feedsSpawn, keepCrews } from "../../src/ops/planner";

type Body = { work?: number; carry?: number; move?: number };

const MINER: Body = { work: 5, move: 1 };
const HAULER: Body = { carry: 3, move: 3 };

const creep = (job: string, body: Body): any => ({
  name: job,
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: "W0N0" },
  store: { energy: 0 },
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

/** Two sources: the far one is mined, the near one waits for a miner the spawn cannot pay for yet. */
function room(creeps: any[], nearPile = 0): any {
  return {
    roomName: "W0N0",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    tick: 1,
    rooms: { W0N0: { creeps, energyAvailable: 300, energyCapacityAvailable: 1300, rcl: 4 } },
    relayNodes: [],
    sourceNodes: [],
    miningRoomOf: {},
    nodes: {
      near: { id: "near", kind: "source", room: "W0N0", bufferedEnergy: nearPile, spots: 3, edges: {} },
      mined: { id: "mined", kind: "source", room: "W0N0", bufferedEnergy: 0, spots: 3, edges: {} },
      spawn: { id: "spawn", kind: "spawn", room: "W0N0", bufferedEnergy: 0, edges: {} },
      ctrl: { id: "ctrl", kind: "controller", room: "W0N0", bufferedEnergy: 0, edges: {} }
    },
    spawnNode: { id: "spawn", bufferedEnergy: 0, edges: {} },
    controllerNode: { id: "ctrl", edges: {} }
  };
}

const PLAN = {
  ops: [
    op("mine:near", 500, { sourceNodeId: "near" }),
    op("haul:near->spawn", 400, { supply: { at: "near" }, toNodeId: "spawn" }),
    op("mine:mined", 490, { sourceNodeId: "mined" }),
    op("haul:mined->ctrl", 390, { supply: { at: "mined" }, toNodeId: "ctrl" })
  ]
} as any;

describe("ops haul supply", () => {
  it("a hauler whose route left the plan is sent to the haul whose source is mined, not to one with no miner", () => {
    const hauler = creep("haul:mined->spawn", HAULER);
    const moves = assignCreeps(room([creep("mine:mined", MINER), hauler]), PLAN);
    assert.equal(moves.get(hauler), "haul:mined->ctrl", "the hauler waits at a source nobody mines");
  });

  it("energy lying at an unmined source is still worth a hauler", () => {
    const hauler = creep("haul:gone->spawn", HAULER);
    const moves = assignCreeps(room([creep("mine:mined", MINER), hauler], 500), PLAN);
    assert.equal(moves.get(hauler), "haul:near->spawn");
  });

  it("a hauler whose own source is still hauled stays with it, whatever lies elsewhere", () => {
    const hauler = creep("haul:mined->spawn", HAULER);
    const moves = assignCreeps(room([creep("mine:mined", MINER), hauler], 500), PLAN);
    assert.equal(moves.get(hauler), "haul:mined->ctrl");
  });

  it("a hauler leaves its own source when nobody mines it and nothing lies there", () => {
    const hauler = creep("haul:near->ctrl", HAULER);
    const moves = assignCreeps(room([creep("mine:mined", MINER), hauler]), PLAN);
    assert.equal(moves.get(hauler), "haul:mined->ctrl");
  });

  describe("a haul the plan dropped", () => {
    const dropped = op("haul:mined->spawn", 400, { supply: { at: "mined" }, toNodeId: "spawn" });
    const prior = { ops: [dropped] } as any;
    const without = { ops: PLAN.ops.filter((o: any) => !o.id.includes("mined")) } as any;
    const kept = (creeps: any[], plan = without): string[] =>
      keepCrews(room(creeps), plan, prior)
        .ops.filter(o => o.retiring)
        .map(o => o.id);

    it("is kept while its crew lives", () => {
      assert.deepEqual(kept([creep("mine:mined", MINER), creep(dropped.id, HAULER)]), [dropped.id]);
      assert.deepEqual(kept([creep("mine:mined", MINER)]), []);
    });

    it("is let go when nobody mines its source and nothing lies there", () => {
      assert.deepEqual(kept([creep(dropped.id, HAULER)]), []);
    });

    it("is let go when the room is in recovery", () => {
      const recovery = { ops: [{ ...op("work:near", 1000), heartbeat: true }] } as any;
      assert.deepEqual(kept([creep("mine:mined", MINER), creep(dropped.id, HAULER)], recovery), []);
    });

    it("is let go when its source is still hauled, to wherever the plan now delivers", () => {
      const moved = { ops: [op("haul:mined->ctrl", 390, { supply: { at: "mined" }, toNodeId: "ctrl" })] } as any;
      assert.deepEqual(kept([creep("mine:mined", MINER), creep(dropped.id, HAULER)], moved), []);
    });
  });

  describe("a mine the plan dropped", () => {
    const BUILDER: Body = { work: 5, carry: 1, move: 1 };
    const dropped = op("mine:mined", 490, { sourceNodeId: "mined" });
    const kept = (creeps: any[], siteRoom = "W0N0", colony?: any): string[] =>
      keepCrews(
        { ...room(creeps), colony } as any,
        { ops: [op("build:site", 220, { site: { room: siteRoom } })] } as any,
        { ops: [dropped] } as any
      )
        .ops.filter(o => o.retiring)
        .map(o => o.id);

    it("lets its miner go to be the first builder", () => {
      const miner = creep(dropped.id, BUILDER);
      assert.deepEqual(kept([miner]), []);
    });

    it("keeps its miner when the site is the first spawn of the room being settled", () => {
      assert.deepEqual(kept([creep(dropped.id, BUILDER)], "W1N0", { room: "W1N0" }), [dropped.id]);
    });

    it("keeps its miner when someone already builds, or when the miner cannot carry", () => {
      assert.deepEqual(kept([creep(dropped.id, BUILDER), creep("build:site", BUILDER)]), [dropped.id]);
      assert.deepEqual(kept([creep(dropped.id, MINER)]), [dropped.id]);
    });
  });

  it("a hauler at a source nobody mines and with nothing lying there does not feed the spawn", () => {
    const graph = room([creep("mine:mined", MINER), creep("haul:near->spawn", HAULER)]);
    assert.isFalse(feedsSpawn(graph, []), "the heartbeat stays silent while nothing can reach the spawn");
  });

  it("a hauler at the mined source feeds the spawn", () => {
    const graph = room([creep("mine:mined", MINER), creep("haul:mined->spawn", HAULER)]);
    assert.isTrue(feedsSpawn(graph, []));
  });
});
