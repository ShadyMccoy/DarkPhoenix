/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { LEAVES_WITHIN } from "../../src/ops/colonies";
import type { OpOf } from "../../src/ops/contract";
import { Imagined, imagine } from "../../src/ops/imagine";
import { planRoom } from "../../src/ops/planner";
import { keepStock } from "../../src/ops/stock";
import type { OpPlan } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM: Imagined = { rcl: 5, sources: [8, 12], bank: 30000, neighbour: { walk: 50, rcl: 6 } };

describe("LEAVING-ROOM: what a room is worth investing in while we still hold it", () => {
  const saved: Record<string, any> = {};
  before(() => {
    const g = global as any;
    for (const k of ["Game", "Memory", ...Object.keys(C)]) saved[k] = g[k];
    Object.assign(g, C);
    g.Memory = {};
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {},
      creeps: {},
      map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }) }
    };
  });
  after(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = saved[k];
    }
  });

  /** Not all of its extensions stand. */
  const young = (room: Imagined) => {
    const graph = imagine(room);
    return { ...graph, built: { ...graph.built, extension: 20 } };
  };
  const planned = (over: object, room = ROOM): OpPlan => planRoom({ ...young(room), ...over });
  const buildOf = (p: OpPlan) => p.ops.find((o): o is OpOf<"build"> => o.kind === "build");
  const sentEt = (p: OpPlan): number =>
    p.ops.reduce((n, o) => (o.kind === "haul" && o.inputs.toNodeId.startsWith("bank:") ? n + o.inputs.supply.rate : n), 0);
  const upgrades = (p: OpPlan): boolean => p.ops.some(o => o.kind === "upgrade");
  const payback = (b: OpOf<"build">): number => b.inputs.site.cost / b.inputs.site.gainEt;

  it("builds only what pays back before it goes", () => {
    const site = buildOf(planned({}))!;
    assert.isOk(site, "a room that stays builds");
    const due = payback(site);
    assert.isOk(buildOf(planned({ leavesIn: due + 1 })), "a room that stays long enough builds it too");
    const last = buildOf(planned({ leavesIn: due - 1 }));
    assert.isTrue(!last || payback(last) < due - 1, "nothing that would not pay back");
  });

  it("leaves a standing site that cannot pay back what it still takes, and finishes one that can", () => {
    const { inputs } = buildOf(planned({}))!;
    const { site } = inputs;
    const standing = (progress: number) => ({
      id: "standing",
      structureType: site.structureType,
      pos: { x: site.x, y: site.y, roomName: site.room },
      progress,
      progressTotal: site.cost
    });
    const prior = planned({});
    const next = (progress: number): OpPlan =>
      planRoom({ ...young(ROOM), openSites: [standing(progress)] as any, leavesIn: 100 }, prior);
    assert.isUndefined(buildOf(next(0)));
    assert.equal(buildOf(next(site.cost - 50 * site.gainEt))?.inputs.site.id, site.id);
  });

  it("feeds a neighbour that is short instead of its own controller", () => {
    const stays = planned({});
    const leaves = planned({ leavesIn: LEAVES_WITHIN });
    assert.isTrue(upgrades(stays));
    assert.isFalse(upgrades(leaves));
    assert.isAbove(sentEt(leaves), sentEt(stays));
  });

  it("still upgrades when no neighbour can be fed", () => {
    assert.isTrue(upgrades(planned({ leavesIn: LEAVES_WITHIN }, { ...ROOM, neighbour: undefined })));
  });

  it("keeps a stock only for the time it stays", () => {
    assert.equal(keepStock(10, 0.1, 2000), 2000);
    assert.equal(keepStock(10, 0.1), 200000);
  });
});
