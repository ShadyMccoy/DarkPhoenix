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

  describe("Part 2 Slice 1: homeOf caching, hubRoomSet, reserve, and SPLIT-1 parity", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    it("keeps disconnected hubs isolated (SPLIT-1), invalidates on job/opRoom/room/corridor changes, and handles reserve updates", () => {
      const mkRoom = (name: string, spId: string, srcId: string, ctrlId: string, my = true): any => {
        const sp: any = {
          id: spId,
          name: `Sp_${spId}`,
          structureType: "spawn",
          pos: pos(25, 20, name),
          store: mkStore(300, 0)
        };
        const src: any = { id: srcId, pos: pos(25, 30, name), energyCapacity: 3000 };
        const ctrl: any = {
          id: ctrlId,
          my,
          level: my ? 4 : 0,
          progress: 0,
          progressTotal: 405000,
          pos: pos(25, 10, name)
        };
        const all = my ? [sp] : [];
        return {
          name,
          controller: ctrl,
          energyAvailable: 300,
          energyCapacityAvailable: 300,
          find(type: number) {
            if (type === C.FIND_MY_SPAWNS) return my ? [sp] : [];
            if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return all;
            if (type === C.FIND_SOURCES) return [src];
            return [];
          }
        };
      };

      const rA = mkRoom("E80S80", "sp_80a", "src_80a", "ctrl_80a", true);
      const rB = mkRoom("E81S80", "sp_81b", "src_81b", "ctrl_81b", true);
      const rFar = mkRoom("E82S80", "sp_82f", "src_82f", "ctrl_82f", true);
      const rRemote = mkRoom("E80S81", "sp_80r", "src_80r", "ctrl_80r", false);
      const rooms: Record<string, any> = {
        E80S80: rA,
        E81S80: rB,
        E82S80: rFar,
        E80S81: rRemote
      };
      const exits: Record<string, Record<string, string>> = {
        E80S80: { "5": "E80S81", "3": "E81S80" },
        E81S80: { "7": "E80S80" },
        E80S81: { "1": "E80S80" },
        E82S80: {}
      };
      const openTerrain = {
        get: () => 0
      };
      const wallBorderTerrain = {
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      };
      const setWorld = (time: number, creeps: Record<string, any>, liveRooms = rooms) => {
        (global as any).Game = {
          time,
          rooms: liveRooms,
          creeps,
          spawns: {
            Sp_sp_80a: { owner: { username: "me" } },
            Sp_sp_81b: { owner: { username: "me" } },
            Sp_sp_82f: { owner: { username: "me" } }
          },
          gcl: { level: 8 },
          cpu: { bucket: 10000, getUsed: () => 0 },
          map: {
            describeExits: (rn: string) => exits[rn] ?? {},
            getRoomStatus: () => ({ status: "normal" }),
            getRoomTerrain: (rn: string) => (rn === "E82S80" ? wallBorderTerrain : openTerrain)
          }
        };
      };

      const cBuild: any = {
        name: "c_build",
        room: rA,
        spawning: false,
        memory: { job: "build:E81S80:site1", opRoom: "E80S80" }
      };
      const cCut: any = {
        name: "c_cut",
        room: rA,
        spawning: false,
        memory: { job: "build:E82S80:site2", opRoom: "E82S80" }
      };
      const cSwap: any = {
        name: "c_swap",
        room: rA,
        spawning: false,
        memory: { job: "mine:src:src_80a", opRoom: "E80S80" }
      };
      const cRes: any = {
        name: "c_res",
        room: rRemote,
        spawning: false,
        memory: { job: "reserve:ctrl:ctrl_80r", opRoom: "E81S80" }
      };
      const cLost: any = {
        name: "c_lost",
        room: rRemote,
        spawning: false,
        memory: {}
      };
      const creeps = { c_build: cBuild, c_cut: cCut, c_swap: cSwap, c_res: cRes, c_lost: cLost };

      setWorld(500, creeps);
      const gA1 = buildNodeGraph(rA);
      const gB1 = buildNodeGraph(rB);
      assert.include(
        gB1.rooms.E81S80.creeps.map((c: any) => c.name),
        "c_build"
      );
      assert.include(
        gA1.rooms.E80S80.creeps.map((c: any) => c.name),
        "c_cut",
        "disconnected hub must keep creep in its current room (SPLIT-1)"
      );
      assert.include(
        gA1.rooms.E80S80.creeps.map((c: any) => c.name),
        "c_swap"
      );
      assert.include(
        gA1.rooms.E80S80.creeps.map((c: any) => c.name),
        "c_lost"
      );
      assert.include(
        gA1.rooms.E80S80.creeps.map((c: any) => c.name),
        "c_res",
        "reserve creep with non-mining opRoom follows source miner room"
      );

      setWorld(501, creeps);
      assert.include(
        buildNodeGraph(rA).rooms.E80S80.creeps.map((c: any) => c.name),
        "c_swap"
      );

      cSwap.memory.job = "build:E81S80:site9";
      setWorld(502, creeps);
      assert.notInclude(
        buildNodeGraph(rA).rooms.E80S80.creeps.map((c: any) => c.name),
        "c_swap"
      );
      assert.include(
        buildNodeGraph(rB).rooms.E81S80.creeps.map((c: any) => c.name),
        "c_swap"
      );

      cSwap.memory.job = "";
      cSwap.memory.opRoom = "E80S80";
      setWorld(503, creeps);
      assert.include(
        buildNodeGraph(rA).rooms.E80S80.creeps.map((c: any) => c.name),
        "c_swap"
      );

      cSwap.memory.opRoom = undefined;
      cSwap.room = rRemote;
      setWorld(504, creeps);
      assert.include(
        buildNodeGraph(rA).rooms.E80S80.creeps.map((c: any) => c.name),
        "c_swap",
        "lost creep moving to remote room resolves to hubs[0]"
      );

      (global as any).Memory.opsWorld["src:src_80r"].controllerNodeId = "ctrl:other";
      setWorld(505, creeps, { E80S80: rA, E81S80: rB, E82S80: rFar });
      assert.include(
        buildNodeGraph(rB).rooms.E81S80.creeps.map((c: any) => c.name),
        "c_res",
        "reserve creep must not serve stale cached home after worldCache change"
      );
    });

    it("keeps a scout owned by its job hub room even when passing through another hub without matching opRoom", () => {
      const mkRoom = (name: string, spId: string, srcId: string, ctrlId: string, my = true): any => {
        const sp: any = {
          id: spId,
          name: `Sp_${spId}`,
          structureType: "spawn",
          pos: pos(25, 20, name),
          store: mkStore(300, 0)
        };
        const src: any = { id: srcId, pos: pos(25, 30, name), energyCapacity: 3000 };
        const ctrl: any = {
          id: ctrlId,
          my,
          level: my ? 4 : 0,
          progress: 0,
          progressTotal: 405000,
          pos: pos(25, 10, name)
        };
        const all = my ? [sp] : [];
        return {
          name,
          controller: ctrl,
          energyAvailable: 300,
          energyCapacityAvailable: 300,
          find(type: number) {
            if (type === C.FIND_MY_SPAWNS) return my ? [sp] : [];
            if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return all;
            if (type === C.FIND_SOURCES) return [src];
            return [];
          }
        };
      };

      const rA = mkRoom("E80S80", "sp_80a", "src_80a", "ctrl_80a", true);
      const rB = mkRoom("E81S80", "sp_81b", "src_81b", "ctrl_81b", true);
      const rFar = mkRoom("E82S80", "sp_82f", "src_82f", "ctrl_82f", true);
      const rooms: Record<string, any> = { E80S80: rA, E81S80: rB, E82S80: rFar };
      const exits: Record<string, Record<string, string>> = {
        E80S80: { "3": "E81S80" },
        E81S80: { "7": "E80S80" },
        E82S80: {}
      };
      const openTerrain = { get: () => 0 };
      const wallBorderTerrain = {
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      };
      const cScout: any = {
        name: "scout_b",
        room: rA,
        spawning: false,
        memory: { job: "scout:E81S80", opRoom: "E80S80" }
      };
      const cScoutNoOpRoom: any = {
        name: "scout_b_bare",
        room: rA,
        spawning: false,
        memory: { job: "scout:E81S80" }
      };
      const cScoutCut: any = {
        name: "scout_cut",
        room: rA,
        spawning: false,
        memory: { job: "scout:E82S80" }
      };
      (global as any).Game = {
        time: 600,
        rooms,
        creeps: {
          scout_b: cScout,
          scout_b_bare: cScoutNoOpRoom,
          scout_cut: cScoutCut
        },
        spawns: {
          Sp_sp_80a: { owner: { username: "me" } },
          Sp_sp_81b: { owner: { username: "me" } },
          Sp_sp_82f: { owner: { username: "me" } }
        },
        gcl: { level: 8 },
        cpu: { bucket: 10000, getUsed: () => 0 },
        map: {
          describeExits: (rn: string) => exits[rn] ?? {},
          getRoomStatus: () => ({ status: "normal" }),
          getRoomTerrain: (rn: string) => (rn === "E82S80" ? wallBorderTerrain : openTerrain)
        }
      };

      const gA = buildNodeGraph(rA);
      const gB = buildNodeGraph(rB);
      assert.include(
        gB.rooms.E81S80.creeps.map((c: any) => c.name),
        "scout_b",
        "scout:<hub> must stay with its job hub room even with stale opRoom"
      );
      assert.include(
        gB.rooms.E81S80.creeps.map((c: any) => c.name),
        "scout_b_bare",
        "scout:<hub> must stay with its job hub room when opRoom is unset"
      );
      assert.notInclude(
        gA.rooms.E80S80.creeps.map((c: any) => c.name),
        "scout_b"
      );
      assert.include(
        gA.rooms.E80S80.creeps.map((c: any) => c.name),
        "scout_cut",
        "disconnected scout hub keeps creep in its current room (SPLIT-1)"
      );
    });

    it("invalidates homeOf and homeConnCache across ticks when a portal closes while hasDoors() remains true", () => {
      const spA: any = {
        id: "sp_84a",
        name: "Sp_84a",
        structureType: "spawn",
        pos: pos(25, 20, "E84S80"),
        store: mkStore(300, 0)
      };
      const spB: any = {
        id: "sp_89b",
        name: "Sp_89b",
        structureType: "spawn",
        pos: pos(25, 20, "E89S80"),
        store: mkStore(300, 0)
      };
      const portalTo89: any = {
        id: "p_84_89",
        structureType: C.STRUCTURE_PORTAL,
        pos: pos(20, 20, "E84S80"),
        destination: { roomName: "E89S80", x: 20, y: 20 },
        ticksToDecay: 2
      };
      const portalTo88: any = {
        id: "p_84_88",
        structureType: C.STRUCTURE_PORTAL,
        pos: pos(21, 20, "E84S80"),
        destination: { roomName: "E88S80", x: 20, y: 20 }
      };
      const allA: any[] = [spA, portalTo89, portalTo88];
      const rA: any = {
        name: "E84S80",
        controller: { id: "ctrl_84a", my: true, level: 4, progress: 0, progressTotal: 405000, pos: pos(25, 10, "E84S80") },
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [spA];
          if (type === C.FIND_MY_STRUCTURES) return [spA];
          if (type === C.FIND_STRUCTURES) return allA;
          return [];
        }
      };
      const rB: any = {
        name: "E89S80",
        controller: { id: "ctrl_89b", my: true, level: 4, progress: 0, progressTotal: 405000, pos: pos(25, 10, "E89S80") },
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [spB];
          if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return [spB];
          return [];
        }
      };
      const wallBorder = {
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      };
      const cPortal: any = {
        name: "c_portal",
        room: rA,
        spawning: false,
        memory: { job: "build:E89S80:site1", opRoom: "E84S80" }
      };
      const setPortalWorld = (time: number) => {
        (global as any).Game = {
          time,
          rooms: { E84S80: rA, E89S80: rB },
          creeps: { c_portal: cPortal },
          spawns: {
            Sp_84a: { owner: { username: "me" } },
            Sp_89b: { owner: { username: "me" } }
          },
          gcl: { level: 8 },
          cpu: { bucket: 10000, getUsed: () => 0 },
          map: {
            describeExits: () => ({}),
            getRoomStatus: () => ({ status: "normal" }),
            getRoomTerrain: () => wallBorder
          }
        };
      };

      setPortalWorld(510);
      assert.include(
        buildNodeGraph(rB).rooms.E89S80.creeps.map((c: any) => c.name),
        "c_portal",
        "open portal connects E84S80 and E89S80"
      );

      portalTo89.ticksToDecay = 1;
      setPortalWorld(511);
      assert.include(
        buildNodeGraph(rB).rooms.E89S80.creeps.map((c: any) => c.name),
        "c_portal",
        "portal still open on tick 511 keeps E89S80"
      );

      allA.splice(1, 1);
      setPortalWorld(512);
      assert.include(
        buildNodeGraph(rA).rooms.E84S80.creeps.map((c: any) => c.name),
        "c_portal",
        "closed portal must invalidate homeOf/homeConnCache even while another portal keeps hasDoors() true"
      );
      assert.notInclude(
        buildNodeGraph(rB).rooms.E89S80.creeps.map((c: any) => c.name),
        "c_portal"
      );
    });
  });

  describe("Part 2 Slice 2: lookAt reuses scan.sources", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    it("calls FIND_SOURCES only once per room even when keeper lairs are present", () => {
      const roomName = "W63N63";
      let findSourcesCalls = 0;
      const sp: any = { id: "sp_63", name: "Sp63", structureType: "spawn", pos: pos(25, 20, roomName), store: mkStore(300, 0) };
      const lair: any = { id: "lair_63", structureType: "keeperLair", pos: pos(10, 10, roomName) };
      const src: any = { id: "src_63", pos: pos(11, 10, roomName), energyCapacity: 4000 };
      const min: any = { id: "min_63", pos: pos(12, 10, roomName), mineralType: "H", density: 3 };
      const ctrl: any = { id: "ctrl_63", my: true, level: 4, progress: 0, progressTotal: 405000, pos: pos(25, 10, roomName) };
      const room: any = {
        name: roomName,
        controller: ctrl,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [sp];
          if (type === C.FIND_MY_STRUCTURES) return [sp];
          if (type === C.FIND_STRUCTURES) return [sp, lair];
          if (type === C.FIND_SOURCES) {
            findSourcesCalls++;
            return [src];
          }
          if (type === C.FIND_MINERALS) return [min];
          return [];
        }
      };

      setGame(600, room);
      buildNodeGraph(room);
      assert.equal(findSourcesCalls, 1, "lookAt must reuse scan.sources instead of calling room.find(FIND_SOURCES)");
      assert.deepEqual((global as any).Memory.opsRooms[roomName].guards, [
        { x: 10, y: 10 },
        { x: 11, y: 10 },
        { x: 12, y: 10 }
      ]);
    });
  });

  describe("Part 2 Slice 3: sentTo hoisting parity and mid-tick replan invalidation", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    it("hoists Memory.opsPlans sentTo scanning across owned rooms, preserves view isolation, and refreshes on mid-tick replans", () => {
      const mkOwned = (name: string, spId: string, stId: string, tmId: string, ctrlId: string): any => {
        const sp: any = {
          id: spId,
          name: `Sp_${spId}`,
          structureType: "spawn",
          pos: pos(25, 20, name),
          store: mkStore(300, 0)
        };
        const st: any = {
          id: stId,
          structureType: "storage",
          pos: pos(25, 21, name),
          store: mkStore(50000, 950000)
        };
        const tm: any = {
          id: tmId,
          structureType: "terminal",
          pos: pos(24, 21, name),
          store: mkStore(10000, 290000)
        };
        const ctrl: any = {
          id: ctrlId,
          my: true,
          level: 6,
          progress: 0,
          progressTotal: 1000000,
          pos: pos(25, 10, name)
        };
        const all = [sp, st, tm];
        return {
          name,
          controller: ctrl,
          energyAvailable: 300,
          energyCapacityAvailable: 300,
          find(type: number) {
            if (type === C.FIND_MY_SPAWNS) return [sp];
            if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return all;
            return [];
          }
        };
      };

      const r1 = mkOwned("W65N65", "sp_65", "st_65", "tm_65", "ctrl_65");
      const r2 = mkOwned("W66N65", "sp_66", "st_66", "tm_66", "ctrl_66");
      const r3 = mkOwned("W67N65", "sp_67", "st_67", "tm_67", "ctrl_67");
      const exits: Record<string, Record<string, string>> = {
        W65N65: { "3": "W66N65" },
        W66N65: { "7": "W65N65", "3": "W67N65" },
        W67N65: { "7": "W66N65" }
      };
      const creeps: Record<string, any> = {
        h65_live: { name: "h65_live", room: r1, spawning: false, memory: { job: "haul_65_66", opRoom: "W65N65" } },
        h65_spawn: { name: "h65_spawn", room: r1, spawning: true, memory: { job: "haul_65_66", opRoom: "W65N65" } },
        h67_a: { name: "h67_a", room: r3, spawning: false, memory: { job: "haul_67_66", opRoom: "W67N65" } },
        h67_b: { name: "h67_b", room: r3, spawning: false, memory: { job: "haul_67_66", opRoom: "W67N65" } }
      };

      const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
      resetEphemeralMemory();
      Object.assign(getOpsPlans(), {
        W65N65: {
          ops: [
            { id: "send_65_66", kind: "send", target: 1, inputs: { toRoom: "W66N65" }, score: { gives: [{ rate: 5 }] } },
            {
              id: "send_retiring",
              kind: "send",
              retiring: true,
              target: 1,
              inputs: { toRoom: "W66N65" },
              score: { gives: [{ rate: 99 }] }
            },
            {
              id: "haul_65_66",
              kind: "haul",
              target: 2,
              inputs: { toNodeId: "bank:W66N65" },
              score: { gives: [{ rate: 10 }] }
            }
          ]
        },
        W67N65: {
          ops: [
            {
              id: "haul_67_66",
              kind: "haul",
              target: 2,
              inputs: { toNodeId: "spawn:W66N65" },
              score: { gives: [{ rate: 6 }] }
            }
          ]
        }
      });

      (global as any).Game = {
        time: 700,
        rooms: { W65N65: r1, W66N65: r2, W67N65: r3 },
        creeps,
        spawns: {
          Sp_sp_65: { owner: { username: "me" } },
          Sp_sp_66: { owner: { username: "me" } },
          Sp_sp_67: { owner: { username: "me" } }
        },
        gcl: { level: 8 },
        cpu: { bucket: 10000, getUsed: () => 0 },
        map: {
          describeExits: (rn: string) => exits[rn] ?? {},
          getRoomStatus: () => ({ status: "normal" }),
          getRoomTerrain: () => ({ get: () => 0 })
        }
      };

      const g2 = buildNodeGraph(r2);
      assert.equal(g2.spawnNode!.inflowEt, 16);

      const g1 = buildNodeGraph(r1);
      const bank66From1 = g1.banks.find(b => b.room === "W66N65");
      assert.isDefined(bank66From1);
      assert.equal(bank66From1!.inflowEt, 6, "except=W65N65 must exclude W65N65 contributions");
      assert.notStrictEqual(g1.spawnNode!.edges, g2.spawnNode!.edges);
      g1.spawnNode!.edges["probe"] = { dist: 1, cost: 1, roundTrip: 2, kind: "direct" } as any;
      assert.isUndefined(g2.spawnNode!.edges["probe"]);

      getOpsPlans().W65N65 = {
        ops: [
          { id: "send_65_66_v2", kind: "send", target: 1, inputs: { toRoom: "W66N65" }, score: { gives: [{ rate: 12 }] } }
        ]
      };
      const g3 = buildNodeGraph(r3);
      const bank66From3 = g3.banks.find(b => b.room === "W66N65");
      assert.isDefined(bank66From3);
      assert.equal(bank66From3!.inflowEt, 12, "mid-tick replan of W65N65 must invalidate sentIndex");
    });
  });

  describe("Part 2 Slice 4: marketFor optional hasTerminalConnection guard", () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installGlobals(true);
    });
    afterEach(() => restore());

    it("returns all valid orders when absent, and filters orders returning false when present", () => {
      const roomName = "W68N68";
      const sp: any = { id: "sp_68", name: "Sp68", structureType: "spawn", pos: pos(25, 20, roomName), store: mkStore(300, 0) };
      const ctrl: any = { id: "ctrl_68", my: true, level: 6, progress: 0, progressTotal: 1000000, pos: pos(25, 10, roomName) };
      const room: any = {
        name: roomName,
        controller: ctrl,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        find(type: number) {
          if (type === C.FIND_MY_SPAWNS) return [sp];
          if (type === C.FIND_MY_STRUCTURES || type === C.FIND_STRUCTURES) return [sp];
          return [];
        }
      };
      const orders = [
        { id: "o_ok", roomName: "W70N70", amount: 100, price: 1.5 },
        { id: "o_blocked", roomName: "W71N71", amount: 200, price: 2.0 },
        { id: "o_undef", roomName: "W72N72", amount: 50, price: 1.0 },
        { id: "o_mine", roomName: "W73N73", amount: 50, price: 3.0 },
        { id: "o_empty", roomName: "W74N74", amount: 0, price: 4.0 }
      ];
      const baseMarket = {
        credits: 1000,
        orders: { o_mine: { id: "o_mine" } },
        getAllOrders: () => orders,
        getHistory: () => []
      };

      setGame(800, room);
      (global as any).Game.market = baseMarket;
      (global as any).Game.map.getRoomLinearDistance = () => 5;
      const gAbsent = buildNodeGraph(room);
      assert.deepEqual(
        gAbsent.market.bids("energy").map(b => b.id),
        ["o_ok", "o_blocked", "o_undef"]
      );

      const calls: { ctx: any; a: string; b: string }[] = [];
      setGame(801, room);
      (global as any).Game.market = baseMarket;
      (global as any).Game.map.getRoomLinearDistance = () => 5;
      const mapObj = (global as any).Game.map;
      mapObj.hasTerminalConnection = function (a: string, b: string) {
        calls.push({ ctx: this, a, b });
        if (b === "W71N71") return false;
        if (b === "W72N72") return undefined;
        return true;
      };
      const gPresent = buildNodeGraph(room);
      assert.deepEqual(
        gPresent.market.bids("energy").map(b => b.id),
        ["o_ok", "o_undef"]
      );
      assert.deepEqual(
        calls.map(c => [c.a, c.b]),
        [
          ["W68N68", "W70N70"],
          ["W68N68", "W71N71"],
          ["W68N68", "W72N72"]
        ]
      );
      for (const c of calls) assert.strictEqual(c.ctx, mapObj);
    });
  });
});
