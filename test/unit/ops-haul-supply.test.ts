import { assert } from "chai";
import { assignCreeps, feedsSpawn } from "../../src/ops/planner";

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
    const hauler = creep("haul:mined->spawn", HAULER);
    const moves = assignCreeps(room([creep("mine:mined", MINER), hauler], 500), PLAN);
    assert.equal(moves.get(hauler), "haul:near->spawn");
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
