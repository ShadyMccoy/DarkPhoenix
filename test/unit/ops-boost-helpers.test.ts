/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  boostOf,
  labWorld,
  moveToBoostLab,
  prepareLabs,
  runUpgrading,
  tryBoostCreep,
  upgradeCp
} from "../../src/ops/ops";
import { BoostRequest } from "../../src/ops/labs";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";

const posAt = (x: number, y: number, roomName = ROOM): any => ({
  x,
  y,
  roomName,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r,
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1
});

const workBody = (count: number, boost?: string, extra: string[] = []): any[] => [
  ...Array.from({ length: count }, () => ({ type: "work", hits: 100, ...(boost ? { boost } : {}) })),
  ...extra.map(type => ({ type, hits: 100 }))
];

const makeLab = (
  id: string,
  x: number,
  y: number,
  opts: {
    mineralType?: string | null;
    store?: Record<string, number>;
    storeCapacityResource?: Record<string, number | null>;
    cooldown?: number;
    boostCreep?: (creep: any, count?: number) => number;
    runReaction?: (a: any, b: any) => number;
    room?: any;
  } = {}
): any => ({
  id,
  pos: posAt(x, y),
  mineralType: opts.mineralType ?? null,
  store: opts.store ?? {},
  storeCapacityResource: opts.storeCapacityResource ?? {},
  cooldown: opts.cooldown ?? 0,
  room: opts.room,
  boostCreep: opts.boostCreep ?? (() => C.OK),
  runReaction: opts.runReaction ?? (() => C.OK)
});

const makeCreep = (
  id: string,
  x: number,
  y: number,
  body: any[],
  opts: {
    energy?: number;
    capacity?: number;
    ttl?: number;
    spawning?: boolean;
    memory?: Record<string, any>;
    room?: any;
    moveTo?: (...args: any[]) => number;
  } = {}
): any => {
  const energy = opts.energy ?? 50;
  const capacity = opts.capacity ?? 200;
  return {
    id,
    name: id,
    my: true,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1000,
    fatigue: 0,
    memory: opts.memory ?? {},
    pos: posAt(x, y),
    room: opts.room ?? { name: ROOM, lookForAt: () => [], lookForAtArea: () => [] },
    body,
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, capacity - energy),
      getCapacity: () => capacity,
      getUsedCapacity: () => energy
    },
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    withdraw: () => C.OK,
    transfer: () => C.OK,
    upgradeController: () => C.OK,
    moveTo: opts.moveTo ?? (() => C.OK)
  };
};

describe("ops boost helpers (MIN-BOOST PR2b-ops)", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const constantKeys = Object.keys(C);

  before(() => {
    for (const k of constantKeys) saved[k] = g[k];
    saved.Game = g.Game;
  });

  beforeEach(() => {
    Object.assign(g, C);
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] }
    };
  });

  afterEach(() => {
    for (const k of constantKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    if (saved.Game === undefined) delete g.Game;
    else g.Game = saved.Game;
  });

  describe("labWorld", () => {
    const baseNode = (labs: any[]): any => ({
      id: "lab:node",
      kind: "lab",
      room: ROOM,
      x: 10,
      y: 10,
      edges: {},
      spots: 2,
      live: true,
      terminal: { id: "term", pos: posAt(10, 11), store: { energy: 5000, GH: 1000 } },
      labs,
      posts: [
        { x: 11, y: 11 },
        { x: 12, y: 11 }
      ]
    });

    it("sets energy on each LabView (falling back to 0) and omits boostRequest when absent", () => {
      const node = baseNode([
        makeLab("l0", 10, 10, { mineralType: "GH", store: { GH: 300, energy: 200 } }),
        makeLab("l1", 11, 10, { mineralType: null, store: {} })
      ]);
      const world = labWorld(node, [])!;
      assert.isNotNull(world);
      assert.equal(world.labs[0].energy, 200);
      assert.equal(world.labs[0].mineral, "GH");
      assert.equal(world.labs[0].amount, 300);
      assert.equal(world.labs[1].energy, 0);
      assert.isNull(world.labs[1].mineral);
      assert.equal(world.labs[1].amount, 0);
      assert.notProperty(world, "boostRequest");
    });

    it("attaches boostRequest only when supplied", () => {
      const node = baseNode([makeLab("l0", 10, 10, { mineralType: "GH", store: { GH: 300, energy: 200 } })]);
      const req: BoostRequest = { mineral: "GH", creepId: "u1", parts: 10 };
      const world = labWorld(node, [], req)!;
      assert.deepEqual(world.boostRequest, req);
    });
  });

  describe("boostOf", () => {
    it("returns boost table entries when BOOSTS exists and empty object when missing or unknown", () => {
      assert.deepEqual(boostOf({ type: "work", hits: 100, boost: "GH" } as any), { upgradeController: 1.5 });
      assert.deepEqual(boostOf({ type: "work", hits: 100 } as any), {});
      assert.deepEqual(boostOf({ type: "work", hits: 100, boost: "FAKE" as any } as any), {});
      assert.deepEqual(boostOf({ type: "unknown" as any, hits: 100, boost: "GH" } as any), {});

      delete g.BOOSTS;
      assert.deepEqual(boostOf({ type: "work", hits: 100, boost: "GH" } as any), {});
    });
  });

  describe("upgradeCp and runUpgrading", () => {
    it("matches engine Math.floor quirk on odd GH-boosted WORK (9W GH -> 13) and leaves unboosted identical", () => {
      const unboosted10 = makeCreep("u0", 25, 13, workBody(10, undefined, ["carry", "move"]), { energy: 50 });
      assert.equal(upgradeCp(unboosted10, 10, 50), 10);

      const boosted9 = makeCreep("u9", 25, 13, workBody(9, "GH", ["carry", "move"]), { energy: 50 });
      assert.equal(upgradeCp(boosted9, 9, 50), 13);

      const boosted10 = makeCreep("u10", 25, 13, workBody(10, "GH", ["carry", "move"]), { energy: 50 });
      assert.equal(upgradeCp(boosted10, 10, 50), 15);

      const limited = makeCreep("uLim", 25, 13, workBody(10, "GH", ["carry", "move"]), { energy: 5 });
      assert.equal(upgradeCp(limited, 10, 5), 7);

      const mixed = makeCreep(
        "uMix",
        25,
        13,
        [...workBody(5, "GH"), ...workBody(5, undefined), { type: "carry", hits: 100 }],
        { energy: 4 }
      );
      assert.equal(upgradeCp(mixed, 10, 4), 6);

      const rcl8 = makeCreep("u8", 25, 13, workBody(20, "GH", ["carry", "move"]), { energy: 50 });
      assert.equal(upgradeCp(rcl8, 15, 50), 22);

      // Missing body falls back to unboosted energy spend.
      const bare = { ...unboosted10, body: undefined };
      assert.equal(upgradeCp(bare, 10, 50), 10);

      // Missing BOOSTS global falls back safely without throwing.
      delete g.BOOSTS;
      assert.equal(upgradeCp(boosted9, 9, 50), 9);
    });

    it("reports boosted CP via runUpgrading (9W GH -> 13, unboosted 10W -> 10)", () => {
      const ctrlObj = { id: "c", level: 6, my: true, pos: posAt(25, 10) };
      const ctrlNode: any = {
        id: "ctrl",
        kind: "controller",
        room: ROOM,
        x: 25,
        y: 10,
        edges: {},
        spots: 8,
        live: true,
        bufferedEnergy: 0,
        controller: ctrlObj
      };
      const supplyNode: any = { ...ctrlNode, id: "supply" };

      const boosted = makeCreep("upG", 25, 13, workBody(9, "GH", ["carry", "move"]), {
        energy: 50,
        memory: { d: true }
      });
      const boostedReport = runUpgrading(supplyNode, ctrlNode, boosted);
      assert.equal(boostedReport.gave[0].amount, 13);

      const plain = makeCreep("upP", 25, 13, workBody(10, undefined, ["carry", "move"]), {
        energy: 50,
        memory: { d: true }
      });
      const plainReport = runUpgrading(supplyNode, ctrlNode, plain);
      assert.equal(plainReport.gave[0].amount, 10);
    });
  });

  describe("tryBoostCreep, moveToBoostLab, and prepareLabs", () => {
    it("refuses partial boosts when energy < 20*parts or mineral < 30*parts and succeeds at full thresholds", () => {
      const creep = makeCreep("u1", 10, 11, workBody(10, undefined, ["carry", "move"]));
      let calls: any[] = [];
      const spy = (c: any, count?: number) => {
        calls.push({ c, count });
        return C.OK;
      };

      const shortEnergy = makeLab("l0", 10, 10, {
        mineralType: "GH",
        store: { energy: 199, GH: 300 },
        boostCreep: spy
      });
      assert.isNull(tryBoostCreep(shortEnergy, creep, "GH", 10));
      assert.lengthOf(calls, 0);

      const shortMineral = makeLab("l0", 10, 10, {
        mineralType: "GH",
        store: { energy: 200, GH: 299 },
        boostCreep: spy
      });
      assert.isNull(tryBoostCreep(shortMineral, creep, "GH", 10));
      assert.lengthOf(calls, 0);

      const wrongMineral = makeLab("l0", 10, 10, {
        mineralType: "OH",
        store: { energy: 200, GH: 300, OH: 50 },
        boostCreep: spy
      });
      assert.isNull(tryBoostCreep(wrongMineral, creep, "GH", 10));
      assert.lengthOf(calls, 0);

      assert.isNull(tryBoostCreep(shortEnergy, creep, "GH", 0));

      // FastSim leaves storeCapacityResource[mineral] === null after depletion; must not block boost.
      const ready = makeLab("l0", 10, 10, {
        mineralType: "GH",
        store: { energy: 200, GH: 300 },
        storeCapacityResource: { GH: null },
        boostCreep: spy
      });
      calls = [];
      assert.equal(tryBoostCreep(ready, creep, "GH", 10), C.OK);
      assert.deepEqual(calls, [{ c: creep, count: 10 }]);
    });

    it("prepareLabs boosts matching adjacent creep when boostReady and skips when absent", () => {
      let boosted: string[] = [];
      const lab0 = makeLab("l0", 10, 10, {
        mineralType: "O",
        store: { O: 500 },
        cooldown: 0
      });
      const lab1 = makeLab("l1", 11, 10, {
        mineralType: "H",
        store: { H: 500 },
        cooldown: 0
      });
      const lab2 = makeLab("l2", 12, 10, {
        mineralType: "OH",
        store: { OH: 100 },
        cooldown: 0
      });
      const lab3 = makeLab("l3", 10, 12, {
        mineralType: "GH",
        store: { GH: 300, energy: 200 },
        storeCapacityResource: { GH: null },
        boostCreep: c => {
          boosted.push(c.id);
          return C.OK;
        }
      });
      const node: any = {
        id: "lab:node",
        kind: "lab",
        room: ROOM,
        x: 10,
        y: 10,
        edges: {},
        spots: 2,
        live: true,
        terminal: { id: "term", pos: posAt(10, 11), store: { O: 1000, H: 1000, energy: 2000 } },
        labs: [lab0, lab1, lab2, lab3],
        posts: [
          { x: 11, y: 11 },
          { x: 12, y: 11 }
        ]
      };
      const tender = makeCreep("t1", 11, 11, [
        { type: "carry", hits: 100 },
        { type: "move", hits: 100 }
      ]);
      const wrongCreep = makeCreep("u0", 10, 13, workBody(10, undefined, ["carry", "move"]));
      const targetCreep = makeCreep("u1", 10, 13, workBody(10, undefined, ["carry", "move"]));

      // Without boostRequest: zero boost calls.
      prepareLabs(node, { target: "OH", batch: 1000 }, [tender]);
      assert.deepEqual(boosted, []);
      assert.notProperty(node.labPlan, "boostLab");

      // With boostRequest targeting u1: boosts u1, ignores u0.
      const req: BoostRequest = { mineral: "GH", creepId: "u1", parts: 10 };
      prepareLabs(node, { target: "OH", batch: 1000 }, [tender], req, [wrongCreep, targetCreep]);
      assert.deepEqual(boosted, ["u1"]);
      assert.equal(node.labPlan.boostLab, "l3");
      assert.equal(node.labPlan.boostReady, true);

      // Already boosted creep (0 unboosted WORK parts) is skipped.
      boosted = [];
      const already = makeCreep("u1", 10, 13, workBody(10, "GH", ["carry", "move"]));
      prepareLabs(node, { target: "OH", batch: 1000 }, [tender], req, [already]);
      assert.deepEqual(boosted, []);
    });

    it("moveToBoostLab moves toward distant lab and returns true once adjacent", () => {
      const lab = makeLab("l3", 10, 12);
      let moves = 0;
      const far = makeCreep("u1", 10, 15, workBody(10, undefined, ["move"]), {
        moveTo: () => {
          moves++;
          return C.OK;
        }
      });
      assert.isFalse(moveToBoostLab(far, lab));
      assert.equal(moves, 1);

      const nearCreep = makeCreep("u1", 10, 13, workBody(10, undefined, ["move"]), {
        moveTo: () => {
          moves++;
          return C.OK;
        }
      });
      assert.isTrue(moveToBoostLab(nearCreep, lab));
      assert.equal(moves, 1);
    });

    describe("who stands where at the labs", () => {
      const posts = [
        { x: 11, y: 11 },
        { x: 12, y: 11 }
      ];
      const scene = (walls: string[], creepsAt: Record<string, string> = {}) => ({
        name: ROOM,
        getTerrain: () => ({ get: (x: number, y: number) => (walls.includes(`${x},${y}`) ? 1 : 0) }),
        lookForAt: (type: string, x: number, y: number) =>
          type === "creep" && creepsAt[`${x},${y}`]
            ? [{ id: creepsAt[`${x},${y}`] }]
            : x === 10 && y === 10 && type === "structure"
            ? [{ structureType: "lab" }]
            : []
      });
      const around = (keep: string[]): string[] => {
        const all: string[] = [];
        for (let x = 9; x <= 11; x++) for (let y = 9; y <= 11; y++) if (!(x === 10 && y === 10)) all.push(`${x},${y}`);
        return all.filter(t => !keep.includes(t));
      };
      const go = (room: any, turn: { next: boolean; ready: boolean }, x: number, y: number) => {
        const moves: any[][] = [];
        const creep = makeCreep("u1", x, y, workBody(10, undefined, ["move"]), {
          moveTo: (...a: any[]) => moves.push(a) && C.OK
        });
        const there = moveToBoostLab(creep, makeLab("l", 10, 10, { room }), posts, turn);
        return { there, moves };
      };
      const next = { next: true, ready: true };

      it("takes a tile that is not the tender's, and leaves the tender's if it stands on one", () => {
        assert.deepEqual(go(scene(around(["11,11", "9,9"])), next, 11, 13).moves[0].slice(0, 2), [9, 9]);
        const off = go(scene(around(["11,11", "9,9"])), next, 11, 11);
        assert.isFalse(off.there);
        assert.deepEqual(off.moves[0].slice(0, 2), [9, 9]);
      });

      it("steps on the tender's tile only when there is no other, for the creep served now", () => {
        const only = scene(around(["11,11"]));
        assert.equal(go(only, next, 11, 14).moves[0][0].id, "l");
        assert.isTrue(go(only, next, 11, 11).there);
        assert.lengthOf(go(only, { next: true, ready: false }, 10, 13).moves, 0);
        assert.lengthOf(go(only, { next: false, ready: true }, 10, 13).moves, 0);
        assert.equal(go(only, { next: false, ready: true }, 10, 20).moves[0][1].range, 3);
      });

      it("whoever is next gets the last free tile, even from one who waits on it", () => {
        const taken = scene(around(["11,11", "9,9"]), { "9,9": "other" });
        assert.deepEqual(go(taken, next, 9, 12).moves[0].slice(0, 2), [9, 9]);
        assert.lengthOf(go(taken, { next: false, ready: true }, 9, 12).moves, 0);
      });
    });
  });
});
