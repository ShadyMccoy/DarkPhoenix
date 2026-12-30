/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import {
  RankedWorn,
  collectRemoteDamaged,
  collectUpkeep,
  inCare,
  leftToCrew,
  nearestTowerDist,
  towerCare,
  towerCoordsOf
} from "../../src/ops/upkeep";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const pos = (x: number, y: number, roomName: string) => ({
  x,
  y,
  roomName,
  inRangeTo(ox: number | { x: number; y: number }, oy?: number, range?: number) {
    if (typeof ox === "object") {
      return Math.max(Math.abs(x - ox.x), Math.abs(y - ox.y)) <= (oy ?? 1);
    }
    return Math.max(Math.abs(x - ox), Math.abs(y - (oy ?? 0))) <= (range ?? 1);
  },
  getRangeTo(ox: number | { pos?: { x: number; y: number }; x?: number; y?: number }, oy?: number) {
    if (typeof ox === "object") {
      const p = ox.pos ?? ox;
      return Math.max(Math.abs(x - (p.x ?? 0)), Math.abs(y - (p.y ?? 0)));
    }
    return Math.max(Math.abs(x - ox), Math.abs(y - (oy ?? 0)));
  }
});

const mkStore = (energy: number, free: number, onGetFree?: () => void) => ({
  energy,
  getUsedCapacity: (r?: string) => (!r || r === "energy" ? energy : 0),
  getFreeCapacity: () => {
    if (onGetFree) onGetFree();
    return free;
  }
});

const mkRoomPos = class {
  constructor(public x: number, public y: number, public roomName: string) {}
};

function installGlobals(includeCaps: boolean): () => void {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = Object.keys(C).concat(["Game", "Memory", "RoomPosition"]);
  for (const k of keys) saved[k] = g[k];
  for (const k of Object.keys(C)) {
    if (!includeCaps && (k === "SPAWN_ENERGY_CAPACITY" || k === "EXTENSION_ENERGY_CAPACITY")) {
      delete g[k];
      continue;
    }
    g[k] = C[k];
  }
  g.Memory = { creeps: {}, rooms: {}, opsRooms: {}, opsWorld: {}, opsPlans: {} };
  g.RoomPosition = mkRoomPos;
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function setGame(time: number, room: any): void {
  (global as any).Game = {
    time,
    rooms: { [room.name]: room },
    creeps: {},
    spawns: {},
    gcl: { level: 8 },
    cpu: { bucket: 10000, getUsed: () => 0 },
    map: {
      describeExits: () => ({}),
      getRoomStatus: () => ({ status: "normal" }),
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
}

describe("opt-nodegraph-cpu", () => {
  describe("Slice A: isActive memoization and deduplication", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    it("caches isActive across ticks for unchanged signature and invalidates on RCL, my, count, and pos changes", () => {
      const roomName = "W51N51";
      const calls = { sp: 0, tw: 0, lk: 0, ext: 0, noId: 0 };
      const sp: any = {
        id: "sp_51",
        name: "Sp51",
        structureType: "spawn",
        pos: pos(25, 20, roomName),
        store: mkStore(100, 200),
        isActive: () => {
          calls.sp++;
          return true;
        }
      };
      const tw: any = {
        id: "tw_51",
        structureType: "tower",
        pos: pos(24, 20, roomName),
        store: mkStore(1000, 0),
        isActive: () => {
          calls.tw++;
          return true;
        }
      };
      const lk: any = {
        id: "lk_51",
        structureType: "link",
        pos: pos(26, 20, roomName),
        store: mkStore(0, 800),
        isActive: () => {
          calls.lk++;
          return true;
        }
      };
      const ext: any = {
        id: "ext_51",
        structureType: "extension",
        pos: pos(25, 21, roomName),
        store: mkStore(0, 50),
        isActive: () => {
          calls.ext++;
          return false;
        }
      };
      const noIdExt: any = {
        structureType: "extension",
        pos: pos(26, 21, roomName),
        store: mkStore(0, 50),
        isActive: () => {
          calls.noId++;
          return true;
        }
      };
      const ctrl: any = { id: "ctrl_51", my: true, level: 3, progress: 0, progressTotal: 135000, pos: pos(25, 10, roomName) };
      const src: any = { id: "src_51", pos: pos(25, 36, roomName), energyCapacity: 3000 };
      const myStructures: any[] = [sp, tw, lk, ext, noIdExt];
      const room: any = {
        name: roomName,
        controller: ctrl,
        energyAvailable: 100,
        energyCapacityAvailable: 350,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [sp];
          if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return myStructures;
          if (type === C.FIND_SOURCES) return [src];
          return [];
        }
      };

      setGame(100, room);
      const g1 = buildNodeGraph(room);
      assert.deepEqual(calls, { sp: 1, tw: 1, lk: 1, ext: 1, noId: 1 });
      assert.deepEqual(
        g1.spawnNode!.refills!.map((s: any) => s.id),
        ["sp_51", undefined],
        "stubbed isActive: () => false extension must stay excluded"
      );

      setGame(101, room);
      buildNodeGraph(room);
      assert.deepEqual(calls, { sp: 1, tw: 1, lk: 1, ext: 1, noId: 2 }, "cached structures must not re-call isActive");

      ctrl.level = 4;
      setGame(102, room);
      buildNodeGraph(room);
      assert.deepEqual(calls, { sp: 2, tw: 2, lk: 2, ext: 2, noId: 3 }, "RCL change must invalidate cache");

      ctrl.my = false;
      setGame(103, room);
      buildNodeGraph(room);
      assert.equal(calls.lk, 3, "controller.my change must invalidate cache");
      assert.equal(calls.tw, 3);

      ctrl.my = true;
      setGame(104, room);
      buildNodeGraph(room);
      assert.equal(calls.lk, 4);

      myStructures.push({
        id: "lk_51b",
        structureType: "link",
        pos: pos(27, 20, roomName),
        store: mkStore(0, 800),
        isActive: () => true
      });
      setGame(105, room);
      buildNodeGraph(room);
      assert.equal(calls.lk, 5, "count change must invalidate link cache");
      assert.equal(calls.tw, 4, "unchanged tower cache must remain valid");

      lk.pos = pos(28, 20, roomName);
      setGame(106, room);
      buildNodeGraph(room);
      assert.equal(calls.lk, 6, "position change must invalidate link cache");
    });

    it("deduplicates lab active checks across scanRoom and placesOf", () => {
      const roomName = "W52N52";
      let labCalls = 0;
      let termCalls = 0;
      const sp: any = { id: "sp_52", name: "Sp52", structureType: "spawn", pos: pos(25, 20, roomName), store: mkStore(300, 0) };
      const term: any = {
        id: "term_52",
        structureType: "terminal",
        pos: pos(20, 20, roomName),
        store: mkStore(1000, 299000),
        isActive: () => {
          termCalls++;
          return true;
        }
      };
      const mkLab = (id: string, x: number, y: number, active: boolean): any => ({
        id,
        structureType: "lab",
        pos: pos(x, y, roomName),
        store: mkStore(0, 3000),
        isActive: () => {
          labCalls++;
          return active;
        }
      });
      const labs = [mkLab("l1", 21, 20, true), mkLab("l2", 21, 21, true), mkLab("l3", 22, 20, false)];
      const ctrl: any = { id: "ctrl_52", my: true, level: 6, progress: 0, progressTotal: 1000000, pos: pos(25, 10, roomName) };
      const myStructures: any[] = [sp, term, ...labs];
      const room: any = {
        name: roomName,
        controller: ctrl,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [sp];
          if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return myStructures;
          return [];
        }
      };

      setGame(200, room);
      const g = buildNodeGraph(room);
      assert.equal(termCalls, 1);
      assert.equal(labCalls, 3);
      assert.isNull(g.labNode, "only 2 active labs, so labNode must stay null");
      assert.equal(g.labPositions.length, 3, "labPositions still includes all labs");
    });
  });

  describe("Slice B: tower coords and fused upkeep collection", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    const mkRoad = (id: string, x: number, y: number, health: number, roomName = "W53N53"): any => ({
      id,
      structureType: "road",
      hits: 5000 * health,
      hitsMax: 5000,
      pos: { x, y, roomName }
    });
    const mkCont = (id: string, x: number, y: number, health: number, roomName = "W53N53"): any => ({
      id,
      structureType: "container",
      hits: 250000 * health,
      hitsMax: 250000,
      pos: { x, y, roomName }
    });
    const mkTower = (x: number, y: number, roomName = "W53N53"): any => ({
      pos: { x, y, roomName },
      store: { energy: 1000 }
    });

    it("computes nearest tower distance and matches standalone towerCare/leftToCrew and sort order", () => {
      const towers = [mkTower(10, 10), mkTower(30, 30)];
      const tc = towerCoordsOf(towers)!;
      assert.equal(tc.roomName, "W53N53");
      assert.equal(nearestTowerDist(13, 14, tc.coords), 4);
      assert.equal(nearestTowerDist(28, 25, tc.coords), 5);
      assert.equal(nearestTowerDist(20, 20, tc.coords), 10);

      const items = [
        mkRoad("r_near_worn", 12, 12, 0.4),
        mkRoad("r_near_tie", 29, 30, 0.4),
        mkRoad("r_near_breaking", 11, 11, 0.1),
        mkRoad("r_near_held", 13, 10, 0.55),
        mkRoad("r_near_fresh", 11, 10, 0.9),
        mkRoad("r_far_worn", 48, 48, 0.45),
        mkCont("c_dead", 10, 11, 0.1),
        mkCont("c_live_far", 48, 10, 0.3)
      ];
      const skip = new Set<string>(["c_dead"]);
      const remoteItems = [
        mkRoad("rem_road_a", 25, 25, 0.45, "W53N54"),
        mkRoad("rem_road_b", 26, 25, 0.2, "W53N54"),
        mkCont("rem_cont_skip", 27, 25, 0.1, "W53N54"),
        mkRoad("rem_same_room_cared", 12, 10, 0.4, "W53N53")
      ];

      const standaloneCare = towerCare(items, towers, skip);
      const ranked: RankedWorn[] = [];
      const fusedCare = collectUpkeep(items, tc, 0.5, skip, ranked);
      collectRemoteDamaged(remoteItems, tc, 0.5, skip, ranked);
      ranked.sort((a, b) => a.health - b.health);
      const actualDamaged = ranked.map(r => r.s.id);

      assert.deepEqual(
        fusedCare.worn.map(s => s.id),
        standaloneCare.worn.map(s => s.id)
      );
      assert.approximately(fusedCare.decay, standaloneCare.decay, 1e-12);
      assert.deepEqual(fusedCare.worn.map(s => s.id), ["r_near_breaking", "r_near_worn", "r_near_tie"]);

      const expectedDamaged = [
        ...items.filter(s => s.hits < s.hitsMax * 0.5 && leftToCrew(s, towers, skip)),
        ...remoteItems.filter(s => s.structureType === "road" && s.hits < s.hitsMax * 0.5 && leftToCrew(s, towers, skip))
      ]
        .sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax)
        .map(s => s.id);
      assert.deepEqual(actualDamaged, expectedDamaged);
      assert.isFalse(actualDamaged.includes("rem_cont_skip"));
      assert.isFalse(actualDamaged.includes("rem_same_room_cared"));
      assert.isFalse(inCare(items[5], towers));
      assert.isTrue(inCare(items[0], towers));
    });
  });

  describe("Slice C: refills guard and numeric capacity fast path", () => {
    it("skips spawn/extension scan when energy is full while still appending low towers", () => {
      const restore = installGlobals(true);
      try {
        const roomName = "W54N54";
        let freeCalls = 0;
        const onFree = () => {
          freeCalls++;
        };
        const sp: any = { id: "sp_54", name: "Sp54", structureType: "spawn", pos: pos(25, 20, roomName), store: mkStore(300, 0, onFree) };
        const ext: any = { id: "ext_54", structureType: "extension", pos: pos(25, 21, roomName), store: mkStore(50, 0, onFree) };
        const lowTw: any = { id: "tw_low", structureType: "tower", pos: pos(24, 20, roomName), store: mkStore(400, 600) };
        const fullTw: any = { id: "tw_full", structureType: "tower", pos: pos(24, 21, roomName), store: mkStore(800, 200) };
        const ctrl: any = { id: "ctrl_54", my: true, level: 3, progress: 0, progressTotal: 135000, pos: pos(25, 10, roomName) };
        const myStructures = [sp, ext, lowTw, fullTw];
        const room: any = {
          name: roomName,
          controller: ctrl,
          energyAvailable: 350,
          energyCapacityAvailable: 350,
          find(type: number) {
            if (type === C.FIND_MY_SPAWNS) return [sp];
            if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return myStructures;
            return [];
          }
        };
        setGame(300, room);
        const g = buildNodeGraph(room);
        assert.equal(freeCalls, 0);
        assert.deepEqual(
          g.spawnNode!.refills!.map((s: any) => s.id),
          ["tw_low"]
        );
      } finally {
        restore();
      }
    });

    it("uses numeric energy < cap without calling getFreeCapacity when partial and preserves order", () => {
      const restore = installGlobals(true);
      try {
        const roomName = "W55N55";
        let freeCalls = 0;
        const onFree = () => {
          freeCalls++;
        };
        const sp1: any = { id: "sp1", name: "Sp1", structureType: "spawn", pos: pos(25, 20, roomName), store: mkStore(200, 100, onFree) };
        const extFull: any = { id: "extFull", structureType: "extension", pos: pos(25, 21, roomName), store: mkStore(50, 0, onFree) };
        const extOff: any = {
          id: "extOff",
          structureType: "extension",
          pos: pos(25, 22, roomName),
          store: mkStore(0, 50, onFree),
          isActive: () => false
        };
        const extLow: any = { id: "extLow", structureType: "extension", pos: pos(26, 21, roomName), store: mkStore(10, 40, onFree) };
        const sp2: any = { id: "sp2", name: "Sp2", structureType: "spawn", pos: pos(26, 20, roomName), store: mkStore(300, 0, onFree) };
        const lowTw: any = { id: "twLow", structureType: "tower", pos: pos(24, 20, roomName), store: mkStore(100, 900) };
        const ctrl: any = { id: "ctrl_55", my: true, level: 3, progress: 0, progressTotal: 135000, pos: pos(25, 10, roomName) };
        const myStructures = [sp1, extFull, extOff, extLow, sp2, lowTw];
        const room: any = {
          name: roomName,
          controller: ctrl,
          energyAvailable: 560,
          energyCapacityAvailable: 700,
          find(type: number) {
            if (type === C.FIND_MY_SPAWNS) return [sp1, sp2];
            if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return myStructures;
            return [];
          }
        };
        setGame(310, room);
        const g = buildNodeGraph(room);
        assert.equal(freeCalls, 0);
        assert.deepEqual(
          g.spawnNode!.refills!.map((s: any) => s.id),
          ["sp1", "extLow", "twLow"]
        );
      } finally {
        restore();
      }
    });

    it("falls back to getFreeCapacity when capacity constants or numeric store energy are absent", () => {
      const restore = installGlobals(false);
      try {
        const roomName = "W56N56";
        let freeCalls = 0;
        const onFree = () => {
          freeCalls++;
        };
        const sp: any = {
          id: "sp_56",
          name: "Sp56",
          structureType: "spawn",
          pos: pos(25, 20, roomName),
          store: { getFreeCapacity: () => (onFree(), 50) }
        };
        const ext: any = {
          id: "ext_56",
          structureType: "extension",
          pos: pos(25, 21, roomName),
          store: mkStore(0, 50, onFree)
        };
        const ctrl: any = { id: "ctrl_56", my: true, level: 2, progress: 0, progressTotal: 45000, pos: pos(25, 10, roomName) };
        const myStructures = [sp, ext];
        const room: any = {
          name: roomName,
          controller: ctrl,
          energyAvailable: 250,
          energyCapacityAvailable: 350,
          find(type: number) {
            if (type === C.FIND_MY_SPAWNS) return [sp];
            if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return myStructures;
            return [];
          }
        };
        setGame(320, room);
        const g = buildNodeGraph(room);
        assert.equal(freeCalls, 2);
        assert.deepEqual(
          g.spawnNode!.refills!.map((s: any) => s.id),
          ["sp_56", "ext_56"]
        );
      } finally {
        restore();
      }
    });
  });

  describe("Slice D: paveLeg cache hit and invalidation parity", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    it("hits paved cache on unchanged tick and invalidates on roadSig, obsSig, or goal coord changes", () => {
      const roomName = "W57N57";
      const sp: any = { id: "sp_57", name: "Sp57", structureType: "spawn", pos: pos(25, 20, roomName), store: mkStore(300, 0) };
      const storage: any = {
        id: "st_57",
        structureType: "storage",
        pos: pos(25, 21, roomName),
        store: mkStore(5000, 995000)
      };
      const src: any = { id: "src_57", pos: pos(25, 26, roomName), energyCapacity: 3000 };
      const ctrl: any = { id: "ctrl_57", my: true, level: 4, progress: 0, progressTotal: 405000, pos: pos(25, 10, roomName) };
      const myStructures: any[] = [sp, storage];
      const allStructures: any[] = [
        sp,
        storage,
        { id: "r1", structureType: "road", hits: 5000, hitsMax: 5000, pos: pos(25, 22, roomName) },
        { id: "r2", structureType: "road", hits: 5000, hitsMax: 5000, pos: pos(25, 23, roomName) }
      ];
      let findPathCalls = 0;
      const room: any = {
        name: roomName,
        controller: ctrl,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [sp];
          if (type === C.FIND_MY_STRUCTURES) return myStructures;
          if (type === C.FIND_STRUCTURES) return allStructures;
          if (type === C.FIND_SOURCES) return [src];
          return [];
        },
        findPath(start: { x: number; y: number }, goal: { x: number; y: number }) {
          findPathCalls++;
          const steps: { x: number; y: number }[] = [];
          let y = start.y;
          while (y < goal.y) {
            y++;
            steps.push({ x: start.x, y });
          }
          while (y > goal.y) {
            y--;
            steps.push({ x: start.x, y });
          }
          return steps;
        }
      };

      setGame(400, room);
      const g1 = buildNodeGraph(room);
      const e1 = g1.spawnNode!.edges["src:src_57"];
      assert.isDefined(e1);
      const callsAfterFirst = findPathCalls;
      assert.isAbove(callsAfterFirst, 0);

      setGame(401, room);
      const g2 = buildNodeGraph(room);
      const e2 = g2.spawnNode!.edges["src:src_57"];
      assert.strictEqual(e2, e1, "unchanged leg must reuse cached paved edge");
      assert.equal(findPathCalls, callsAfterFirst, "cache hit must not re-run findPath");

      allStructures.push(
        { id: "r3", structureType: "road", hits: 5000, hitsMax: 5000, pos: pos(25, 24, roomName) },
        { id: "r4", structureType: "road", hits: 5000, hitsMax: 5000, pos: pos(25, 25, roomName) }
      );
      setGame(402, room);
      const g3 = buildNodeGraph(room);
      const e3 = g3.spawnNode!.edges["src:src_57"];
      assert.notStrictEqual(e3, e1, "roadSig change must recompute paved edge");
      assert.isAbove(findPathCalls, callsAfterFirst);
      assert.isAbove(e3.roadCoverage ?? 0, e1.roadCoverage ?? 0);

      const callsAfterRoad = findPathCalls;
      allStructures.push({ id: "w1", structureType: "constructedWall", hits: 1000, hitsMax: 1000, pos: pos(24, 23, roomName) });
      setGame(403, room);
      const g4 = buildNodeGraph(room);
      assert.notStrictEqual(g4.spawnNode!.edges["src:src_57"], e3, "obsSig change must invalidate paved cache");
      assert.isAbove(findPathCalls, callsAfterRoad);

      const callsAfterObs = findPathCalls;
      storage.pos = pos(26, 21, roomName);
      setGame(404, room);
      const g5 = buildNodeGraph(room);
      assert.notStrictEqual(
        g5.spawnNode!.edges["src:src_57"],
        g4.spawnNode!.edges["src:src_57"],
        "goal coord change must invalidate paved cache"
      );
      assert.isAbove(findPathCalls, callsAfterObs);
    });
  });
});
