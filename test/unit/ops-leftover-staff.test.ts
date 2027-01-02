/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Home, assignCreeps, bestAdoption, bodyShare, pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

interface Parts {
  work?: number;
  carry?: number;
  move?: number;
}

function makeCreep(
  name: string,
  parts: Parts,
  job: string,
  { ttl = 1000, room = "W1N1", adopted }: { ttl?: number; room?: string; adopted?: boolean } = {}
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: adopted === undefined ? { job } : { job, adopted },
    pos: { x: 25, y: 20, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeBuildOps(structureType: string, count: number, body = { work: 3, carry: 5, move: 4 }, replaceLead = 48): any[] {
  return makeCrewedOp(
    "build",
    "W1N1",
    {
      spawnNodeId: "spawn:W1N1",
      supply: { good: "energy", at: "spawn:W1N1", rate: 10 } as any,
      site: {
        id: `W1N1:27,27:${structureType}`,
        room: "W1N1",
        x: 27,
        y: 27,
        structureType,
        cost: 3000
      } as any,
      body,
      count,
      walk: 2,
      dist: 2
    },
    { priority: 220, replaceLead }
  );
}

function makeHome(room: string, ops: any[], creeps: any[] = [], idle: any[] = []): Home {
  const hub = { id: `spawn:${room}`, kind: "spawn", room, x: 25, y: 25, edges: {}, bufferedEnergy: 5000 };
  const ctrl = { id: `ctrl:${room}`, kind: "controller", room, x: 25, y: 10, edges: {}, bufferedEnergy: 0 };
  const graph: any = {
    tick: 1,
    roomName: room,
    nodes: { [hub.id]: hub, [ctrl.id]: ctrl },
    spawnNode: hub,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: {},
    rooms: { [room]: { creeps, energyAvailable: 750, energyCapacityAvailable: 750, rcl: 3 } }
  };
  return { graph, plan: { tick: 1, room, ops, expectedMinedEt: 20 } as any, idle };
}

describe("ops leftover build staffing and borrow parity", () => {
  it("counts three 0.60-share builders (pooled 1.80) as filling a target-2 build op", () => {
    const ops = makeBuildOps(STRUCTURE_EXTENSION, 2);
    const buildOp = ops.find(o => o.kind === "build")!;
    const b1 = makeCreep("b1", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const b2 = makeCreep("b2", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const idler = makeCreep("idler", { work: 3, carry: 3, move: 3 }, buildOp.id, { adopted: true });

    assert.closeTo(bodyShare(b1, buildOp), 0.6, 1e-9);
    assert.closeTo(bodyShare(idler, buildOp), 0.6, 1e-9);

    const to = makeHome("W1N1", ops, [b1, b2, idler]);
    const spare = makeCreep("spare", { work: 3, carry: 3, move: 3 }, `build:W2N1:gone`, { room: "W2N1" });
    const from = makeHome("W2N1", [], [spare], [spare]);

    assert.isNull(pickSpawn(to.graph, to.plan), "1.80 pooled design share must satisfy target=2 without hiring a fourth builder");
    assert.isUndefined(bestAdoption([from, to], () => 10));
  });

  it("still hires a full builder when pooled share is 1.40 and offers adoption when share is 1.20", () => {
    const ops = makeBuildOps(STRUCTURE_EXTENSION, 2);
    const buildOp = ops.find(o => o.kind === "build")!;
    const b1 = makeCreep("b1", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const b2 = makeCreep("b2", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const tiny = makeCreep("idler", { work: 1, carry: 1, move: 2 }, buildOp.id, { adopted: true });

    assert.closeTo(bodyShare(tiny, buildOp), 0.2, 1e-9);

    const under = makeHome("W1N1", ops, [b1, b2]);
    const spare = makeCreep("spare", { work: 3, carry: 3, move: 3 }, `build:W2N1:gone`, { room: "W2N1" });
    const from = makeHome("W2N1", [], [spare], [spare]);
    assert.equal(bestAdoption([from, under], () => 10)?.creep.name, "spare");

    const withTiny = makeHome("W1N1", ops, [b1, b2, tiny]);
    const pick = pickSpawn(withTiny.graph, withTiny.plan);
    assert.isNotNull(pick, "1.40 pooled share must still spawn a full builder");
    assert.equal(pick!.op.id, buildOp.id);
  });

  it("assignCreeps borrows a builder-shaped upgrader when pooled build share falls below target and stops once filled", () => {
    const ops = makeBuildOps(STRUCTURE_EXTENSION, 2);
    const buildOp = ops.find(o => o.kind === "build")!;
    const b1 = makeCreep("b1", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const b2 = makeCreep("b2", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const u1 = makeCreep("u1", { work: 3, carry: 3, move: 3 }, "upgrade:ctrl:W1N1");
    const u2 = makeCreep("u2", { work: 3, carry: 3, move: 3 }, "upgrade:ctrl:W1N1");
    const home = makeHome("W1N1", ops, [b1, b2, u1, u2]);

    const moves = assignCreeps(home.graph, home.plan, []);
    assert.equal(moves.get(u1), buildOp.id, "must borrow one surviving builder from upgrading to reach 1.80 >= 1.75");
    assert.isUndefined(moves.get(u2), "must stop borrowing once pooled share reaches target");
  });

  it("assignCreeps does not borrow extra upgraders onto a road site when smallBuildStaff counts builders whole", () => {
    const ops = makeBuildOps(STRUCTURE_ROAD, 2);
    const buildOp = ops.find(o => o.kind === "build")!;
    const b1 = makeCreep("b1", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const b2 = makeCreep("b2", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const u1 = makeCreep("u1", { work: 3, carry: 3, move: 3 }, "upgrade:ctrl:W1N1");
    const home = makeHome("W1N1", ops, [b1, b2, u1]);

    const moves = assignCreeps(home.graph, home.plan, []);
    assert.isUndefined(moves.get(u1));
  });

  it("assignCreeps skips upgraders whose TTL does not exceed build.replaceLead when borrowing", () => {
    const ops = makeBuildOps(STRUCTURE_EXTENSION, 2, { work: 3, carry: 5, move: 4 }, 100);
    const buildOp = ops.find(o => o.kind === "build")!;
    const b1 = makeCreep("b1", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const b2 = makeCreep("b2", { work: 3, carry: 3, move: 3 }, buildOp.id);
    const shortLived = makeCreep("u_short", { work: 3, carry: 3, move: 3 }, "upgrade:ctrl:W1N1", { ttl: 80 });
    const healthy = makeCreep("u_ok", { work: 3, carry: 3, move: 3 }, "upgrade:ctrl:W1N1", { ttl: 500 });
    const home = makeHome("W1N1", ops, [b1, b2, shortLived, healthy]);

    const moves = assignCreeps(home.graph, home.plan, []);
    assert.isUndefined(moves.get(shortLived));
    assert.equal(moves.get(healthy), buildOp.id);
  });
});
