/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { bodyShare, pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

function makeCreep(
  name: string,
  parts: { work?: number; carry?: number; move?: number },
  job: string,
  adopted?: boolean
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive: 1000,
    memory: adopted === undefined ? { job } : { job, adopted },
    pos: { x: 25, y: 20, roomName: "W1N1" },
    room: { name: "W1N1" },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeBuildGraph(creeps: any[]): any {
  const hub = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, edges: {}, bufferedEnergy: 5000 };
  const ctrl = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, edges: {}, bufferedEnergy: 0 };
  return {
    tick: 1,
    roomName: "W1N1",
    nodes: { [hub.id]: hub, [ctrl.id]: ctrl },
    spawnNode: hub,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: {},
    rooms: { W1N1: { creeps, energyAvailable: 5000, energyCapacityAvailable: 5000, rcl: 6 } }
  };
}

function makeBuildOps(): any[] {
  return makeCrewedOp(
    "build",
    "W1N1",
    {
      spawnNodeId: "spawn:W1N1",
      supply: { good: "energy", at: "spawn:W1N1", rate: 10 } as any,
      site: { id: "site-548", room: "W1N1", x: 20, y: 20, structureType: "lab", progressLeft: 50000 } as any,
      body: { work: 4, carry: 4, move: 4 },
      count: 1,
      walk: 5,
      dist: 5
    },
    { priority: 220, replaceLead: 20 }
  );
}

describe("build op design staffing", () => {
  it("counts a tiny borrowed non-adopted creep by bodyShare instead of as a full builder", () => {
    const ops = makeBuildOps();
    const buildOp = ops.find(o => o.kind === "build");
    const tiny = makeCreep("upgrade_455_Spawn1", { work: 1, carry: 1, move: 1 }, buildOp.id);

    assert.equal(tiny.memory.adopted, undefined);
    assert.closeTo(bodyShare(tiny, buildOp), 0.25, 1e-9);

    const graph = makeBuildGraph([tiny]);
    const plan: any = { tick: 1, room: "W1N1", ops, expectedMinedEt: 20 };
    const pick = pickSpawn(graph, plan);

    assert.isNotNull(pick, "undersized borrowed creep must not suppress spawning a full builder");
    assert.equal(pick!.op.id, buildOp.id);
  });

  it("pools undersized non-adopted creeps via jobDesignStaff once their bodyShares reach 1", () => {
    const ops = makeBuildOps();
    const buildOp = ops.find(o => o.kind === "build");
    const helpers = [0, 1, 2, 3].map(i => makeCreep(`helper_${i}`, { work: 1, carry: 1, move: 1 }, buildOp.id));

    const graph = makeBuildGraph(helpers);
    const plan: any = { tick: 1, room: "W1N1", ops, expectedMinedEt: 20 };

    assert.isNull(pickSpawn(graph, plan));
  });
});
