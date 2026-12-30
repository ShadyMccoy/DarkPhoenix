/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom, pickSpawn } from "../../src/ops/planner";
import { rateOf } from "../../src/ops/flow";
import { imagine } from "../sim/imagine";
import type { Op, OpOf } from "../../src/ops/contract";
import type { NodeGraph } from "../../src/ops/types";

function makeCreep(name: string, job: string, body: BodyPartConstant[], room: string, ttl = 1400): Creep {
  const parts = body.map(type => ({ type, hits: 100 }));
  const carryCap = parts.filter(p => p.type === CARRY).length * CARRY_CAPACITY;
  return {
    id: name,
    name,
    memory: { job, opRoom: room },
    spawning: false,
    ticksToLive: ttl,
    room: { name: room },
    pos: { x: 25, y: 25, roomName: room, getRangeTo: () => 1 },
    body: parts,
    store: {
      [RESOURCE_ENERGY]: 0,
      getCapacity: () => carryCap,
      getFreeCapacity: () => carryCap,
      getUsedCapacity: () => 0
    },
    getActiveBodyparts: (type: BodyPartConstant) => parts.filter(p => p.hits > 0 && p.type === type).length
  } as unknown as Creep;
}

function buildScenario(opts: {
  ctrlEnergy: number;
  remoteMinerTtl?: number;
  includeHomeLink?: boolean;
  includeHandTo?: boolean;
  withPriorSite?: boolean;
}): { graph: NodeGraph; remoteSrcId: string; ctrlId: string; spawnId: string; homeSrcIds: string[] } {
  const remoteRoom = "W92N91";
  const graph: any = imagine({
    rcl: 3,
    sources: opts.includeHandTo ? [1, 6, 6] : [6, 6, 6],
    remotes: [{ room: remoteRoom, walk: 18 }],
    ...(opts.includeHomeLink ? { links: { controller: true, sources: [2] } } : {})
  });
  const { spawnNode, controllerNode, roomName } = graph;
  const ctrlId = controllerNode.id;
  const spawnId = spawnNode.id;
  const remoteSrc = graph.sourceNodes.find((s: any) => s.room === remoteRoom);
  const homeSrcs = graph.sourceNodes.filter((s: any) => s.room === roomName);

  remoteSrc.edges[ctrlId] = { to: ctrlId, dist: 16, steps: 16 };
  controllerNode.edges[remoteSrc.id] = { to: remoteSrc.id, dist: 16, steps: 16 };
  for (const src of homeSrcs) {
    src.edges[ctrlId] = { to: ctrlId, dist: 20, steps: 20 };
    controllerNode.edges[src.id] = { to: src.id, dist: 20, steps: 20 };
  }
  controllerNode.bufferedEnergy = opts.ctrlEnergy;
  controllerNode.store = { energy: opts.ctrlEnergy };

  const creeps: Creep[] = [];
  for (const src of homeSrcs) {
    creeps.push(makeCreep(`m_${src.id}`, `mine:${src.id}`, [WORK, WORK, WORK, WORK, WORK, MOVE], roomName));
    if (!(opts.includeHandTo && src === homeSrcs[0])) {
      creeps.push(
        makeCreep(
          `h_${src.id}`,
          `haul:${src.id}->${spawnId}`,
          [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE],
          roomName
        )
      );
    }
  }
  if (opts.remoteMinerTtl !== undefined) {
    creeps.push(
      makeCreep(
        `m_${remoteSrc.id}`,
        `mine:${remoteSrc.id}`,
        [WORK, WORK, WORK, WORK, WORK, MOVE],
        roomName,
        opts.remoteMinerTtl
      )
    );
  }
  creeps.push(
    makeCreep(
      `f_0`,
      `fill:${spawnId}`,
      [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE],
      roomName
    )
  );
  creeps.push(
    makeCreep(`u_0`, `upgrade:${ctrlId}`, [WORK, WORK, WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE, MOVE], roomName)
  );
  graph.rooms[roomName].creeps = creeps;
  if (opts.withPriorSite) {
    graph.openSites = [];
    graph.built[STRUCTURE_EXTENSION] = 5;
  }
  return { graph, remoteSrcId: remoteSrc.id, ctrlId, spawnId, homeSrcIds: homeSrcs.map((s: any) => s.id) };
}

const findOp = <K extends Op["kind"]>(ops: Op[], id: string): OpOf<K> | undefined =>
  ops.find(o => o.id === id) as OpOf<K> | undefined;

describe("remote miner cover gate", () => {
  it("caps an unstaffed mine and its spawn op to 0 when its ->ctrl haul is gated 0/0 by covers()", () => {
    const { graph: uncovered, remoteSrcId, ctrlId } = buildScenario({ ctrlEnergy: 0 });
    const openPlan = planRoom(uncovered);
    const openHaul = findOp<"haul" | "roadHaul">(openPlan.ops, `haul:${remoteSrcId}->${ctrlId}`);
    const openMine = findOp<"mine">(openPlan.ops, `mine:${remoteSrcId}`);
    const openMineSpawn = findOp<"spawn">(openPlan.ops, `spawn:mine:${remoteSrcId}`);
    assert.isDefined(openHaul, "expected remote source to route directly to controller");
    assert.isAtLeast(openHaul!.target, 1);
    assert.isDefined(openMine);
    assert.isAtLeast(openMine!.target, 1);
    assert.isDefined(openMineSpawn);

    const { graph: covered } = buildScenario({ ctrlEnergy: 12000 });
    const gatedPlan = planRoom(covered, openPlan);
    const gatedHaul = findOp<"haul" | "roadHaul">(gatedPlan.ops, `haul:${remoteSrcId}->${ctrlId}`);
    const gatedMine = findOp<"mine">(gatedPlan.ops, `mine:${remoteSrcId}`);
    const gatedMineSpawn = findOp<"spawn">(gatedPlan.ops, `spawn:mine:${remoteSrcId}`);
    assert.isDefined(gatedHaul);
    assert.equal(gatedHaul!.target, 0);
    assert.isDefined(gatedMine);
    assert.equal(gatedMine!.target, 0);
    assert.isDefined(gatedMineSpawn);
    assert.equal(gatedMineSpawn!.inputs.count, 0);

    const expectedMineDelta = rateOf(openMine!.score, "energy");
    assert.closeTo(gatedPlan.expectedMinedEt, openPlan.expectedMinedEt - expectedMineDelta, 0.01);
    assert.isBelow(gatedPlan.expectedSpawnLoad, openPlan.expectedSpawnLoad);
  });

  it("keeps a living remote miner at living instead of dropping it to 0", () => {
    const { graph: uncovered } = buildScenario({ ctrlEnergy: 0 });
    const openPlan = planRoom(uncovered);

    const { graph: covered, remoteSrcId, ctrlId } = buildScenario({ ctrlEnergy: 12000, remoteMinerTtl: 1400 });
    const gatedPlan = planRoom(covered, openPlan);
    const gatedHaul = findOp<"haul" | "roadHaul">(gatedPlan.ops, `haul:${remoteSrcId}->${ctrlId}`);
    const gatedMine = findOp<"mine">(gatedPlan.ops, `mine:${remoteSrcId}`);
    assert.isDefined(gatedHaul);
    assert.equal(gatedHaul!.target, 0);
    assert.isDefined(gatedMine);
    assert.equal(gatedMine!.target, 1);

    const { graph: dying } = buildScenario({ ctrlEnergy: 12000, remoteMinerTtl: 5 });
    const dyingPlan = planRoom(dying, openPlan);
    const dyingMine = findOp<"mine">(dyingPlan.ops, `mine:${remoteSrcId}`);
    assert.isDefined(dyingMine);
    assert.equal(dyingMine!.target, 0);
  });

  it("does not cap mines served by a ->spawn haul, a link, or handTo", () => {
    const { graph: uncovered } = buildScenario({
      ctrlEnergy: 0,
      includeHomeLink: true,
      includeHandTo: true
    });
    const openPlan = planRoom(uncovered);

    const { graph: covered, remoteSrcId, ctrlId, homeSrcIds } = buildScenario({
      ctrlEnergy: 12000,
      includeHomeLink: true,
      includeHandTo: true
    });
    const gatedPlan = planRoom(covered, openPlan);

    const remoteHaul = findOp<"haul" | "roadHaul">(gatedPlan.ops, `haul:${remoteSrcId}->${ctrlId}`);
    const remoteMine = findOp<"mine">(gatedPlan.ops, `mine:${remoteSrcId}`);
    assert.isDefined(remoteHaul);
    assert.equal(remoteHaul!.target, 0);
    assert.isDefined(remoteMine);
    assert.equal(remoteMine!.target, 0);

    const handMine = findOp<"mine">(gatedPlan.ops, `mine:${homeSrcIds[0]}`);
    assert.isDefined(handMine);
    assert.isAtLeast(handMine!.target, 1);

    const spawnMine = findOp<"mine">(gatedPlan.ops, `mine:${homeSrcIds[1]}`);
    assert.isDefined(spawnMine);
    assert.isAtLeast(spawnMine!.target, 1);

    const linkMine = findOp<"mine">(gatedPlan.ops, `mine:${homeSrcIds[2]}`);
    assert.isDefined(linkMine);
    assert.isAtLeast(linkMine!.target, 1);
  });

  it("resumes both mine and haul with mine hired first once covers() turns off", () => {
    const { graph: uncovered, remoteSrcId, ctrlId } = buildScenario({ ctrlEnergy: 0 });
    const openPlan = planRoom(uncovered);

    const { graph: covered } = buildScenario({ ctrlEnergy: 12000 });
    const gatedPlan = planRoom(covered, openPlan);
    assert.equal(findOp<"mine">(gatedPlan.ops, `mine:${remoteSrcId}`)?.target, 0);
    assert.equal(findOp<"haul" | "roadHaul">(gatedPlan.ops, `haul:${remoteSrcId}->${ctrlId}`)?.target, 0);

    const { graph: resumed } = buildScenario({ ctrlEnergy: 0 });
    const resumedPlan = planRoom(resumed, gatedPlan);
    const resumedMine = findOp<"mine">(resumedPlan.ops, `mine:${remoteSrcId}`);
    const resumedHaul = findOp<"haul" | "roadHaul">(resumedPlan.ops, `haul:${remoteSrcId}->${ctrlId}`);
    assert.isDefined(resumedMine);
    assert.isAtLeast(resumedMine!.target, 1);
    assert.isDefined(resumedHaul);
    assert.isAtLeast(resumedHaul!.target, 1);

    const pick = pickSpawn(resumed, resumedPlan);
    assert.isDefined(pick?.op);
    assert.equal(pick!.op!.id, `mine:${remoteSrcId}`);
  });

  it("does not double-subtract expectedMinedEt when planUpgrade retries after proposing a build site", () => {
    const { graph: uncovered, remoteSrcId, ctrlId } = buildScenario({ ctrlEnergy: 0, withPriorSite: true });
    const openPlan = planRoom(uncovered);
    const { graph: covered } = buildScenario({ ctrlEnergy: 12000, withPriorSite: true });
    const donePos = { x: 26, y: 26 };
    covered.occupiedPositions.add(donePos.x * 50 + donePos.y);
    const priorWithSite = {
      ...openPlan,
      ops: [
        ...openPlan.ops.filter(o => o.kind !== "build"),
        {
          id: `build:${covered.roomName}:${donePos.x},${donePos.y}:extension`,
          kind: "build",
          room: covered.roomName,
          priority: 220,
          replaceLead: 0,
          target: 1,
          body: { work: 2, carry: 2, move: 2 },
          inputs: {
            site: {
              room: covered.roomName,
              x: donePos.x,
              y: donePos.y,
              structureType: STRUCTURE_EXTENSION,
              cost: 3000,
              gainEt: 1,
              why: "ext"
            },
            supply: { resource: RESOURCE_ENERGY, at: covered.spawnNode!.id, rate: 5 }
          },
          score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0 }
        } as unknown as Op
      ]
    };
    const gatedPlan = planRoom(covered, priorWithSite);
    const buildIdx = gatedPlan.ops.findIndex(o => o.kind === "build");
    const upgradeIdx = gatedPlan.ops.findIndex(o => o.kind === "upgrade");
    assert.isAbove(buildIdx, -1, "expected planUpgrade retry path to propose a build op");
    assert.isBelow(buildIdx, upgradeIdx, "expected build to be emitted before the retried planUpgrade call");
    assert.equal(findOp<"haul" | "roadHaul">(gatedPlan.ops, `haul:${remoteSrcId}->${ctrlId}`)?.target, 0);
    assert.equal(findOp<"mine">(gatedPlan.ops, `mine:${remoteSrcId}`)?.target, 0);
    const actualMined = gatedPlan.ops
      .filter(o => o.kind === "mine" || o.kind === "work")
      .reduce((sum, o) => sum + rateOf(o.score, "energy"), 0);
    assert.closeTo(gatedPlan.expectedMinedEt, actualMined, 0.01);
  });
});
