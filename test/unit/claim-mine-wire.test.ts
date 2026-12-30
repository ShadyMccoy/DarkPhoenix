/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { NodeGraph, Op, OpOf } from "../../src/ops/types";
import { CLAIM_REFRESH_MARGIN } from "../../src/ops/colonies";
import { pickSpawn, planRoom } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

function makeRoomGraph(opts?: {
  claimMine?: { room: string; controllerNodeId: string; sources: number }[];
  colony?: { room: string; controllerNodeId: string; owned: boolean };
  targetOwned?: boolean;
  targetMy?: boolean;
  targetTtd?: number;
  targetWalk?: number;
  colonyWalk?: number;
  extraReserveRoom?: string;
}): NodeGraph {
  const home = "W1N1";
  const targetRoom = "W1N2";
  const targetCtrlId = `ctrl:${targetRoom}`;
  const targetWalk = opts?.targetWalk ?? 40;
  const colonyWalk = opts?.colonyWalk ?? 35;
  const spawnId = `spawn:${home}`;
  const homeCtrlId = `ctrl:${home}`;
  const homeSrcId = `src:${home}:0`;
  const targetSrcId = `src:${targetRoom}:0`;

  const spawnNode: any = {
    id: spawnId,
    kind: "spawn",
    room: home,
    x: 25,
    y: 25,
    spots: 8,
    edges: {
      [homeSrcId]: { to: homeSrcId, dist: 5, steps: 5 },
      [homeCtrlId]: { to: homeCtrlId, dist: 8, steps: 8 },
      [targetSrcId]: { to: targetSrcId, dist: targetWalk + 5, steps: targetWalk + 5 },
      [targetCtrlId]: { to: targetCtrlId, dist: targetWalk, steps: targetWalk }
    },
    bufferedEnergy: 5000,
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: 25, y: 25, roomName: home }, store: { energy: 300 } }],
    refills: [],
    piles: [],
    stores: [],
    walks: {
      Spawn1: {
        [homeSrcId]: 5,
        [homeCtrlId]: 8,
        [targetSrcId]: targetWalk + 5,
        [targetCtrlId]: targetWalk
      }
    }
  };

  const homeCtrl: any = {
    id: homeCtrlId,
    kind: "controller",
    room: home,
    x: 25,
    y: 17,
    spots: 4,
    edges: { [spawnId]: { to: spawnId, dist: 8, steps: 8 } },
    bufferedEnergy: 0,
    owned: true,
    controller: { id: "c_home", my: true, level: 4, ticksToDowngrade: 20000, pos: { x: 25, y: 17, roomName: home } }
  };

  const homeSrc: any = {
    id: homeSrcId,
    kind: "source",
    room: home,
    x: 25,
    y: 30,
    spots: 3,
    edges: { [spawnId]: { to: spawnId, dist: 5, steps: 5 } },
    bufferedEnergy: 0,
    controllerNodeId: homeCtrlId,
    sourceCapEt: 10
  };

  const targetOwned = opts?.targetOwned ?? false;
  const targetMy = opts?.targetMy ?? targetOwned;
  const targetCtrl: any = {
    id: targetCtrlId,
    kind: "controller",
    room: targetRoom,
    x: 25,
    y: 25,
    spots: 4,
    edges: { [spawnId]: { to: spawnId, dist: targetWalk, steps: targetWalk } },
    bufferedEnergy: 0,
    owned: targetOwned,
    controller: {
      id: "c_target",
      my: targetMy,
      level: targetMy ? 1 : 0,
      ticksToDowngrade: opts?.targetTtd,
      pos: { x: 25, y: 25, roomName: targetRoom }
    }
  };

  const targetSrc: any = {
    id: targetSrcId,
    kind: "source",
    room: targetRoom,
    x: 20,
    y: 25,
    spots: 3,
    edges: {
      [spawnId]: { to: spawnId, dist: targetWalk + 5, steps: targetWalk + 5 },
      [homeCtrlId]: { to: homeCtrlId, dist: targetWalk + 10, steps: targetWalk + 10 }
    },
    bufferedEnergy: 0,
    controllerNodeId: targetCtrlId,
    sourceCapEt: targetOwned ? 10 : 5
  };

  const nodes: Record<string, any> = {
    [spawnId]: spawnNode,
    [homeCtrlId]: homeCtrl,
    [homeSrcId]: homeSrc,
    [targetCtrlId]: targetCtrl,
    [targetSrcId]: targetSrc
  };
  const controllerNodes = [homeCtrl, targetCtrl];
  const sourceNodes = [homeSrc, targetSrc];
  const miningRoomOf: Record<string, string> = {
    [homeSrcId]: home,
    [targetSrcId]: home
  };

  if (opts?.colony) {
    const cRoom = opts.colony.room;
    const cId = opts.colony.controllerNodeId;
    const cNode: any = {
      id: cId,
      kind: "controller",
      room: cRoom,
      x: 25,
      y: 25,
      spots: 4,
      edges: { [spawnId]: { to: spawnId, dist: colonyWalk, steps: colonyWalk } },
      bufferedEnergy: 0,
      owned: opts.colony.owned,
      controller: { id: "c_col", my: opts.colony.owned, level: opts.colony.owned ? 1 : 0, pos: { x: 25, y: 25, roomName: cRoom } }
    };
    spawnNode.edges[cId] = { to: cId, dist: colonyWalk, steps: colonyWalk };
    spawnNode.walks.Spawn1[cId] = colonyWalk;
    nodes[cId] = cNode;
    controllerNodes.push(cNode);
  }

  if (opts?.extraReserveRoom) {
    const rRoom = opts.extraReserveRoom;
    const rCtrlId = `ctrl:${rRoom}`;
    const rSrcId = `src:${rRoom}:0`;
    const rCtrl: any = {
      id: rCtrlId,
      kind: "controller",
      room: rRoom,
      x: 25,
      y: 25,
      spots: 4,
      edges: { [spawnId]: { to: spawnId, dist: 30, steps: 30 } },
      bufferedEnergy: 0,
      owned: false,
      controller: { id: `c_${rRoom}`, my: false, level: 0, pos: { x: 25, y: 25, roomName: rRoom } }
    };
    const rSrc: any = {
      id: rSrcId,
      kind: "source",
      room: rRoom,
      x: 20,
      y: 25,
      spots: 3,
      edges: { [spawnId]: { to: spawnId, dist: 35, steps: 35 } },
      bufferedEnergy: 0,
      controllerNodeId: rCtrlId,
      sourceCapEt: 5
    };
    spawnNode.edges[rCtrlId] = { to: rCtrlId, dist: 30, steps: 30 };
    spawnNode.edges[rSrcId] = { to: rSrcId, dist: 35, steps: 35 };
    spawnNode.walks.Spawn1[rCtrlId] = 30;
    spawnNode.walks.Spawn1[rSrcId] = 35;
    nodes[rCtrlId] = rCtrl;
    nodes[rSrcId] = rSrc;
    controllerNodes.push(rCtrl);
    sourceNodes.push(rSrc);
    miningRoomOf[rSrcId] = home;
  }

  return {
    tick: 100,
    roomName: home,
    miningRoomOf,
    colony: opts?.colony,
    claimMine: opts?.claimMine,
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      [home]: {
        rcl: 4,
        rclProgress: 0,
        rclProgressTotal: 45000,
        energyAvailable: 1300,
        energyCapacityAvailable: 1300,
        creeps: []
      }
    },
    nodes,
    spawnNode,
    controllerNode: homeCtrl,
    controllerNodes,
    sourceNodes,
    relayNodes: [],
    mineralNode: null,
    terminalNode: null,
    labNode: null,
    openSites: [],
    sitesById: {},
    built: { spawn: 1, extension: 20 },
    hasStorage: false,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

const claimsOf = (ops: Op[]): OpOf<"claim">[] => ops.filter((o): o is OpOf<"claim"> => o.kind === "claim");
const reservesOf = (ops: Op[]): OpOf<"reserve">[] => ops.filter((o): o is OpOf<"reserve"> => o.kind === "reserve");

describe("CLAIM-MINE-WIRE (planRoom & pickSpawn)", () => {
  it("emits a 1C1M claim op for unowned claimMine targets with no Spawn1 build op and no reserve op", () => {
    const graph = makeRoomGraph({
      claimMine: [{ room: "W1N2", controllerNodeId: "ctrl:W1N2", sources: 1 }]
    });
    const plan = planRoom(graph);

    const claims = claimsOf(plan.ops);
    assert.lengthOf(claims, 1);
    assert.equal(claims[0].id, "claim:ctrl:W1N2");
    assert.deepEqual(claims[0].body, { work: 0, carry: 0, move: 1, claim: 1 });
    assert.equal(claims[0].target, 1);
    assert.equal(claims[0].priority, 381);

    const spawnBuilds = plan.ops.filter(
      o => o.kind === "build" && o.inputs.site.room === "W1N2" && o.inputs.site.structureType === "spawn"
    );
    assert.lengthOf(spawnBuilds, 0);

    const reserves = reservesOf(plan.ops).filter(o => o.inputs.controllerNodeId === "ctrl:W1N2");
    assert.lengthOf(reserves, 0);

    const targetMine = plan.ops.find(
      (o): o is OpOf<"mine"> => o.kind === "mine" && o.inputs.sourceNodeId === "src:W1N2:0"
    );
    if (targetMine) {
      assert.equal(targetMine.inputs.sourceRate, 10);
    }
  });

  it("skips claim for owned claimMine targets with safe timer and emits refresh claim when needsClaimRefresh is true", () => {
    const walk = 40;
    const safeGraph = makeRoomGraph({
      claimMine: [{ room: "W1N2", controllerNodeId: "ctrl:W1N2", sources: 1 }],
      targetOwned: true,
      targetMy: true,
      targetWalk: walk,
      targetTtd: walk + CLAIM_REFRESH_MARGIN + 1
    });
    assert.lengthOf(claimsOf(planRoom(safeGraph).ops), 0);

    const undefinedTimerGraph = makeRoomGraph({
      claimMine: [{ room: "W1N2", controllerNodeId: "ctrl:W1N2", sources: 1 }],
      targetOwned: true,
      targetMy: true,
      targetWalk: walk,
      targetTtd: undefined
    });
    assert.lengthOf(claimsOf(planRoom(undefinedTimerGraph).ops), 0);

    const dueGraph = makeRoomGraph({
      claimMine: [{ room: "W1N2", controllerNodeId: "ctrl:W1N2", sources: 1 }],
      targetOwned: true,
      targetMy: true,
      targetWalk: walk,
      targetTtd: walk + CLAIM_REFRESH_MARGIN
    });
    const dueClaims = claimsOf(planRoom(dueGraph).ops);
    assert.lengthOf(dueClaims, 1);
    assert.equal(dueClaims[0].id, "claim:ctrl:W1N2");
    assert.deepEqual(dueClaims[0].body, { work: 0, carry: 0, move: 1, claim: 1 });
    assert.equal(dueClaims[0].priority, 381);
  });

  it("keeps real colony claim strictly ahead of claimMine claim, and claimMine claim ahead of reserve", () => {
    const graph = makeRoomGraph({
      colony: { room: "W0N1", controllerNodeId: "ctrl:W0N1", owned: false },
      claimMine: [
        { room: "W1N2", controllerNodeId: "ctrl:W1N2", sources: 1 },
        { room: "W0N1", controllerNodeId: "ctrl:W0N1", sources: 1 }
      ],
      extraReserveRoom: "W2N1"
    });
    const plan = planRoom(graph);
    const claims = claimsOf(plan.ops);
    assert.lengthOf(claims, 2);
    const colonyClaim = claims.find(c => c.inputs.controllerNodeId === "ctrl:W0N1")!;
    const mineClaim = claims.find(c => c.inputs.controllerNodeId === "ctrl:W1N2")!;
    assert.isAbove(colonyClaim.priority, mineClaim.priority);

    const extraReserve = reservesOf(plan.ops).find(r => r.inputs.controllerNodeId === "ctrl:W2N1");
    if (extraReserve) {
      assert.isAbove(mineClaim.priority, extraReserve.priority);
    }

    const withHomeStaffed: any = {
      ...graph,
      rooms: {
        ...graph.rooms,
        W1N1: {
          ...graph.rooms.W1N1,
          creeps: plan.ops
            .filter(o => o.kind === "mine" || o.kind === "haul" || o.kind === "roadHaul" || o.kind === "fill")
            .flatMap(op =>
              Array.from({ length: op.target }, (_, i) => ({
                name: `${op.id}_${i}`,
                spawning: true,
                ticksToLive: 1500,
                memory: { job: op.id },
                room: { name: "W1N1" },
                body: [],
                getActiveBodyparts: () => 5
              }))
            )
        }
      }
    };

    const pickBoth = pickSpawn(withHomeStaffed, plan);
    assert.equal(pickBoth?.op?.id, "claim:ctrl:W0N1");

    const withoutColonyPlan = {
      ...plan,
      ops: plan.ops.filter(o => o.id !== "claim:ctrl:W0N1" && o.id !== "spawn:claim:ctrl:W0N1")
    };
    const pickVsReserve = pickSpawn(
      { ...withHomeStaffed, colony: undefined },
      withoutColonyPlan
    );
    assert.equal(pickVsReserve?.op?.id, "claim:ctrl:W1N2");
  });

  it("leaves the plan identical when graph.claimMine is omitted or empty", () => {
    const omitted = planRoom(makeRoomGraph());
    const empty = planRoom(makeRoomGraph({ claimMine: [] }));
    assert.deepEqual(empty, omitted);
    assert.lengthOf(claimsOf(omitted.ops), 0);
  });
});
