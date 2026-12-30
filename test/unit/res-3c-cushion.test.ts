/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { runReserve, scoreReserve } from "../../src/ops/ops";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CLAIM, ERR_NO_PATH, OK, STRUCTURE_STORAGE } = constants;

function setupGlobals(): () => void {
  const g = global as any;
  const keys = [...Object.keys(constants), "Game"];
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  for (const k of keys) saved[k] = Object.getOwnPropertyDescriptor(global, k);
  Object.assign(g, constants);
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    }
  };
  return () => {
    for (const k of keys) {
      const desc = saved[k];
      if (desc) Object.defineProperty(global, k, desc);
      else delete g[k];
    }
  };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return {
    id,
    kind,
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    ...extra
  };
}

function join(a: WorldNode, b: WorldNode, dist: number): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded: false, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded: false, swampTiles: 0 };
}

function buildReserveGraph(energyCapacityAvailable: number, reservedUntil = 0): NodeGraph {
  const spawnNode = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    spawns: [{ id: "sp1" } as any, { id: "sp2" } as any],
    stores: [{ structureType: STRUCTURE_STORAGE, store: { energy: 50000 } } as any],
    bufferedEnergy: 50000
  });
  const homeCtrl = makeNode("ctrl:home", "controller", "W1N1", 25, 10, {
    owned: true,
    controller: { level: 6, ticksToDowngrade: 50000 } as any
  });
  const remCtrl = makeNode("ctrl:rem", "controller", "W0N1", 40, 25, {
    owned: false,
    reservedUntil
  });
  const homeSrc = makeNode("src:h0", "source", "W1N1", 30, 25, {
    controllerNodeId: homeCtrl.id,
    sourceCapEt: 10
  });
  const remSrc = makeNode("src:r0", "source", "W0N1", 42, 20, {
    controllerNodeId: remCtrl.id,
    sourceCapEt: 5
  });

  join(spawnNode, homeCtrl, 15);
  join(spawnNode, homeSrc, 5);
  join(homeSrc, homeCtrl, 15);
  join(spawnNode, remSrc, 35);
  join(remSrc, homeCtrl, 45);
  join(spawnNode, remCtrl, 35);

  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [homeCtrl.id]: homeCtrl,
    [remCtrl.id]: remCtrl,
    [homeSrc.id]: homeSrc,
    [remSrc.id]: remSrc
  };
  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: {
      W1N1: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        creeps: [],
        energyAvailable: energyCapacityAvailable,
        energyCapacityAvailable
      }
    },
    nodes,
    spawnNode,
    controllerNode: homeCtrl,
    controllerNodes: [homeCtrl, remCtrl],
    sourceNodes: [homeSrc, remSrc],
    relayNodes: [],
    miningRoomOf: { [homeSrc.id]: "W1N1", [remSrc.id]: "W1N1" },
    openSites: [],
    sitesById: {},
    built: { spawn: 2, extension: 40, storage: 1, link: 0 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as any;
}

function makeResCreep(opts: {
  room: string;
  x: number;
  y: number;
  owner: string;
  claims: number;
  ttl?: number;
  memory?: Record<string, any>;
  onReserve: () => number;
}): any {
  return {
    name: "res1",
    room: { name: opts.room },
    pos: {
      x: opts.x,
      y: opts.y,
      roomName: opts.room,
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      getRangeTo: (t: { x: number; y: number }) => Math.max(Math.abs(opts.x - t.x), Math.abs(opts.y - t.y))
    },
    owner: { username: opts.owner },
    ticksToLive: opts.ttl ?? 500,
    memory: opts.memory ?? {},
    getActiveBodyparts: (type: string) => (type === CLAIM ? opts.claims : 0),
    reserveController: opts.onReserve,
    moveTo: () => OK
  };
}

describe("RESERVE-CLAIM-SCALING: reserver sizing, uniform 1500t cushion, and cap-skip", () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = setupGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  it("sizes reserver body as 1C1M (<1300), 2C2M (1300..9999), and 6C6M (>=10000)", () => {
    const cases = [
      { budget: 800, wantClaim: 1, wantMove: 1 },
      { budget: 1300, wantClaim: 2, wantMove: 2 },
      { budget: 1800, wantClaim: 2, wantMove: 2 },
      { budget: 1950, wantClaim: 2, wantMove: 2 },
      { budget: 2300, wantClaim: 2, wantMove: 2 },
      { budget: 2499, wantClaim: 2, wantMove: 2 },
      { budget: 2500, wantClaim: 2, wantMove: 2 },
      { budget: 5600, wantClaim: 2, wantMove: 2 },
      { budget: 9999, wantClaim: 2, wantMove: 2 },
      { budget: 10000, wantClaim: 6, wantMove: 6 },
      { budget: 12900, wantClaim: 6, wantMove: 6 }
    ];
    for (const c of cases) {
      const plan = planRoom(buildReserveGraph(c.budget));
      const resOp = plan.ops.find((o): o is OpOf<"reserve"> => o.kind === "reserve");
      assert.exists(resOp, `budget ${c.budget}: expected reserve op`);
      assert.equal(resOp!.body.claim, c.wantClaim, `budget ${c.budget}: claim parts`);
      assert.equal(resOp!.body.move, c.wantMove, `budget ${c.budget}: move parts`);
    }
  });

  it("applies uniform RESERVE_CUSHION=1500 target gating across 2C2M (RCL6/RCL7) and 6C6M (RCL8)", () => {
    for (const budget of [2300, 5600, 12900]) {
      for (const { rem, wantTarget } of [
        { rem: 0, wantTarget: 1 },
        { rem: 1500, wantTarget: 1 },
        { rem: 1501, wantTarget: 0 },
        { rem: 2500, wantTarget: 0 },
        { rem: 3499, wantTarget: 0 }
      ]) {
        const plan = planRoom(buildReserveGraph(budget, 1000 + rem));
        const resOp = plan.ops.find((o): o is OpOf<"reserve"> => o.kind === "reserve");
        assert.exists(resOp, `budget ${budget} rem=${rem}: expected reserve op`);
        assert.equal(resOp!.target, wantTarget, `budget ${budget} rem=${rem}: target`);
      }
    }
  });

  it("scoreReserve scales cpuPerTick as 1/claim across 2C2M, 3C3M, and 6C6M with identical amortized energy and spawn cost", () => {
    const s2 = scoreReserve({ work: 0, carry: 0, move: 2, claim: 2 }, 50, 2);
    const s3 = scoreReserve({ work: 0, carry: 0, move: 3, claim: 3 }, 50, 2);
    const s6 = scoreReserve({ work: 0, carry: 0, move: 6, claim: 6 }, 50, 2);
    assert.closeTo(s3.consumes.energyEt, s2.consumes.energyEt, 1e-9);
    assert.closeTo(s3.consumes.spawnPartsEt, s2.consumes.spawnPartsEt, 1e-9);
    assert.closeTo(s3.consumes.cpuPerTick, (s2.consumes.cpuPerTick * 2) / 3, 1e-9);
    assert.closeTo(s6.consumes.energyEt, s2.consumes.energyEt, 1e-9);
    assert.closeTo(s6.consumes.spawnPartsEt, s2.consumes.spawnPartsEt, 1e-9);
    assert.closeTo(s6.consumes.cpuPerTick, s2.consumes.cpuPerTick / 3, 1e-9);
  });

  it("runReserve skips reserveController when own reservation is >= 4996 and still records arrival ttl", () => {
    for (const ticksToEnd of [4996, 4999, 5000]) {
      let called = 0;
      const ctrlNode = makeNode("ctrl:rem", "controller", "W0N1", 40, 25, {
        owned: false,
        controller: { id: "c1", reservation: { username: "DarkPhoenix", ticksToEnd } } as any
      });
      const creep = makeResCreep({
        room: "W0N1",
        x: 39,
        y: 25,
        owner: "DarkPhoenix",
        claims: 3,
        ttl: 520,
        onReserve: () => {
          called++;
          return OK;
        }
      });
      const report = runReserve(ctrlNode, creep);
      assert.equal(called, 0, `expected skip at own ticksToEnd=${ticksToEnd}`);
      assert.equal(report.gave[0].amount, 0);
      assert.equal(report.deliveredTtl, 520);
      assert.isTrue(creep.memory.arrived);
    }
  });

  it("runReserve calls reserveController at own ticksToEnd <= 4995, unreserved, and enemy ticksToEnd >= 4996", () => {
    const scenarios = [
      { label: "own 4995", reservation: { username: "DarkPhoenix", ticksToEnd: 4995 } },
      { label: "unreserved", reservation: undefined },
      { label: "enemy 4999", reservation: { username: "Enemy", ticksToEnd: 4999 } }
    ];
    for (const s of scenarios) {
      let called = 0;
      const ctrlNode = makeNode("ctrl:rem", "controller", "W0N1", 40, 25, {
        owned: false,
        controller: { id: "c1", reservation: s.reservation } as any
      });
      const creep = makeResCreep({
        room: "W0N1",
        x: 39,
        y: 25,
        owner: "DarkPhoenix",
        claims: 3,
        onReserve: () => {
          called++;
          return OK;
        }
      });
      const report = runReserve(ctrlNode, creep);
      assert.equal(called, 1, `expected reserveController call for ${s.label}`);
      assert.equal(report.gave[0].amount, 3);
    }
  });
});
