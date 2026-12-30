/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { blockStructures, nextExitsToward, stepAway, stepOffBorder } from "../../src/ops/defs/move";
import { FAR_ROOMS_APART, farRoomsConnect } from "../../src/ops/farWalk";
import { Door, Place, limitRooms } from "../../src/ops/paths";
import { doorToward, exitsOf, hopsBetween, openTerrainOf, safeGetTerrain } from "../../src/ops/rooms";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const at = (room: string, x = 25, y = 25): Place => ({ room, x, y });

class FakeRoomPosition {
  public constructor(
    public readonly x: number,
    public readonly y: number,
    public readonly roomName: string
  ) {}

  public getDirectionTo(target: { x: number; y: number }): DirectionConstant {
    const dx = Math.sign(target.x - this.x);
    const dy = Math.sign(target.y - this.y);
    if (dx === 0 && dy < 0) return constants.TOP;
    if (dx > 0 && dy < 0) return constants.TOP_RIGHT;
    if (dx > 0 && dy === 0) return constants.RIGHT;
    if (dx > 0 && dy > 0) return constants.BOTTOM_RIGHT;
    if (dx === 0 && dy > 0) return constants.BOTTOM;
    if (dx < 0 && dy > 0) return constants.BOTTOM_LEFT;
    if (dx < 0 && dy === 0) return constants.LEFT;
    return constants.TOP_LEFT;
  }
}

class FakeCostMatrix {
  private readonly data = new Uint8Array(2500);

  public set(x: number, y: number, value: number): void {
    this.data[y * 50 + x] = value;
  }

  public get(x: number, y: number): number {
    return this.data[y * 50 + x];
  }
}

/** Snapshots global properties touched by a test and restores them cleanly in afterEach. */
function makeGlobalScope() {
  const g = global as Record<string, unknown>;
  const saved = new Map<string, { existed: boolean; value: unknown }>();

  const set = (key: string, value: unknown): void => {
    if (!saved.has(key)) {
      saved.set(key, { existed: Object.prototype.hasOwnProperty.call(g, key), value: g[key] });
    }
    g[key] = value;
  };

  const restore = (): void => {
    for (const [key, entry] of saved) {
      if (entry.existed) g[key] = entry.value;
      else delete g[key];
    }
    saved.clear();
  };

  return { set, restore };
}

function makeRoomTerrain(fn: (x: number, y: number) => number): RoomTerrain {
  return { get: fn } as unknown as RoomTerrain;
}

const openRoom = () => makeRoomTerrain(() => 0);
const walledRoom = () => makeRoomTerrain((x, y) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0));

type RoomGraph = Record<string, Partial<Record<ExitConstant, string>>>;

function graphFindRoute(graph: RoomGraph) {
  return (
    fromRoom: string,
    toRoom: string,
    opts?: { routeCallback?: (roomName: string, fromRoomName: string) => number }
  ): { exit: ExitConstant; room: string }[] | typeof ERR_NO_PATH => {
    if (fromRoom === toRoom) return [];
    const cb = opts?.routeCallback ?? (() => 1);
    const seen = new Set<string>([fromRoom]);
    const queue: { room: string; path: { exit: ExitConstant; room: string }[] }[] = [{ room: fromRoom, path: [] }];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const exits = graph[cur.room] ?? {};
      for (const [dirKey, next] of Object.entries(exits)) {
        if (!next || seen.has(next)) continue;
        if (cb(next, cur.room) === Infinity) continue;
        const step = { exit: Number(dirKey) as ExitConstant, room: next };
        const path = [...cur.path, step];
        if (next === toRoom) return path;
        seen.add(next);
        queue.push({ room: next, path });
      }
    }
    return ERR_NO_PATH;
  };
}

describe("ops/rooms", () => {
  const scope = makeGlobalScope();

  beforeEach(() => {
    scope.set("Game", {
      time: 700001,
      rooms: {},
      creeps: {},
      spawns: {},
      map: {
        getRoomTerrain: () => openRoom(),
        describeExits: () => ({})
      }
    });
    limitRooms([], {});
  });

  afterEach(() => {
    limitRooms([], {});
    scope.restore();
  });

  it("safeGetTerrain returns terrain when readable and undefined when getRoomTerrain throws", () => {
    const terrain = openRoom();
    Game.map.getRoomTerrain = (name: string) => {
      if (name === "E100S90") return terrain;
      throw new Error("no terrain");
    };
    assert.strictEqual(safeGetTerrain("E100S90"), terrain);
    assert.isUndefined(safeGetTerrain("E100S91"));
  });

  it("openTerrainOf returns undefined on error and caches non-symmetric terrain once per room", () => {
    let calls = 0;
    Game.map.getRoomTerrain = (name: string) => {
      calls++;
      if (name === "E101S90") throw new Error("unreadable");
      return makeRoomTerrain((x, y) => {
        if (x === 3 && y === 17) return 1;
        if (x === 17 && y === 3) return 2;
        return 0;
      });
    };

    assert.isUndefined(openTerrainOf("E101S90"));
    assert.equal(calls, 1);

    const first = openTerrainOf("E101S91")!;
    const second = openTerrainOf("E101S91")!;
    assert.equal(calls, 2);
    assert.equal(first(3, 17), 1);
    assert.equal(first(17, 3), 2);
    assert.equal(first(25, 25), 0);
    assert.equal(second(3, 17), 1);
    assert.equal(second(17, 3), 2);
  });

  it("exitsOf combines describeExits with open portals and tolerates missing describeExits", () => {
    const portal: Door = { room: "E102S90", x: 20, y: 20, to: at("E109S90", 10, 10) };
    const closedPortal: Door = { room: "E102S90", x: 25, y: 25, to: at("E108S90", 10, 10) };
    limitRooms(["E108S90"], {}, [portal, closedPortal]);

    Game.map.describeExits = (room: string) =>
      room === "E102S90" ? ({ 1: "E102S89", 3: "E103S90" } as Record<ExitKey, string>) : (null as any);

    assert.sameMembers(exitsOf("E102S90"), ["E102S89", "E103S90", "E109S90"]);
    assert.deepEqual(exitsOf("E102S91"), []);

    limitRooms([], {}, [{ room: "E102S91", x: 12, y: 12, to: at("E109S91", 5, 5) }]);
    assert.deepEqual(exitsOf("E102S91"), ["E109S91"]);
  });

  it("hopsBetween reports 0 for same room, exact land/portal hops, and Infinity when blocked", () => {
    Game.map.getRoomTerrain = () => openRoom();
    assert.equal(hopsBetween("E103S90", "E103S90"), 0);
    assert.equal(hopsBetween("E103S90", "E105S90"), 2);
    assert.equal(hopsBetween("E103S90", "E108S90"), Infinity);

    limitRooms([], {}, [{ room: "E103S90", x: 10, y: 10, to: at("E108S90", 10, 10) }]);
    assert.equal(hopsBetween("E103S90", "E108S90"), 1);

    limitRooms(["E108S90"], {}, [{ room: "E103S90", x: 10, y: 10, to: at("E108S90", 10, 10) }]);
    assert.equal(hopsBetween("E103S90", "E108S90"), Infinity);
  });

  it("doorToward returns undefined for same room, no portals, or shorter land routes", () => {
    Game.map.getRoomTerrain = () => openRoom();
    assert.isUndefined(doorToward(at("E104S90", 25, 25), "E104S90"));
    assert.isUndefined(doorToward(at("E104S90", 25, 25), "E105S90"));

    // An unrelated portal exists while the direct land route is 1 hop.
    limitRooms([], {}, [{ room: "E104S90", x: 10, y: 10, to: at("E104S99", 10, 10) }]);
    assert.isUndefined(doorToward(at("E104S90", 25, 25), "E105S90"));
  });

  it("doorToward picks the nearest matching portal by Chebyshev distance and returns remote portal directly", () => {
    Game.map.getRoomTerrain = () => openRoom();
    const farPortal: Door = { room: "E105S90", x: 40, y: 40, to: at("E115S90", 10, 10) };
    const nearPortal: Door = { room: "E105S90", x: 12, y: 14, to: at("E115S90", 30, 30) };
    const tiePortal: Door = { room: "E105S90", x: 18, y: 14, to: at("E115S90", 40, 40) };
    limitRooms([], {}, [farPortal, nearPortal, tiePortal]);

    assert.strictEqual(doorToward(at("E105S90", 10, 10), "E115S90"), nearPortal);
    assert.strictEqual(doorToward(at("E105S90", 39, 39), "E115S90"), farPortal);
    // At (15,14), nearPortal (12,14) and tiePortal (18,14) are both Chebyshev distance 3; earlier entry wins.
    assert.strictEqual(doorToward(at("E105S90", 15, 14), "E115S90"), nearPortal);

    // Multi-hop where the portal lives in E105S90 rather than starting room E105S91.
    assert.strictEqual(doorToward(at("E105S91", 25, 25), "E115S90"), farPortal);
  });

  it("tripTo invalidates cached hops and portals when limitKey changes", () => {
    Game.map.getRoomTerrain = () => openRoom();
    const from = "E106S90";
    const to = "E116S90";
    const portalA: Door = { room: from, x: 5, y: 5, to: at(to, 10, 10) };
    const portalB: Door = { room: from, x: 20, y: 20, to: at(to, 10, 10) };

    assert.equal(hopsBetween(from, to), Infinity);
    assert.isUndefined(doorToward(at(from, 6, 6), to));

    limitRooms([], {}, [portalA]);
    assert.equal(hopsBetween(from, to), 1);
    assert.strictEqual(doorToward(at(from, 6, 6), to), portalA);

    // Replace portalA with portalB and verify the cached trip refreshes immediately.
    limitRooms([], {}, [portalB]);
    assert.strictEqual(doorToward(at(from, 6, 6), to), portalB);

    // Closing destination invalidates cache back to unreachable.
    limitRooms([to], {}, [portalB]);
    assert.equal(hopsBetween(from, to), Infinity);
    assert.isUndefined(doorToward(at(from, 6, 6), to));
  });
});

describe("ops/farWalk", () => {
  const scope = makeGlobalScope();

  beforeEach(() => {
    scope.set("Game", {
      time: 710001,
      rooms: {},
      creeps: {},
      spawns: {},
      map: {
        getRoomTerrain: () => openRoom(),
        describeExits: () => ({})
      }
    });
    limitRooms([], {});
  });

  afterEach(() => {
    limitRooms([], {});
    scope.restore();
  });

  it("exports FAR_ROOMS_APART as 3", () => {
    assert.equal(FAR_ROOMS_APART, 3);
  });

  it("connects rooms more than 3 hops apart over open ground, swamp borders, and detours", () => {
    Game.map.getRoomTerrain = (name: string) => {
      if (name === "E202S90") return walledRoom();
      if (name === "E203S90") return makeRoomTerrain((x, y) => (x === 0 || x === 49 ? 2 : 0));
      return openRoom();
    };
    assert.isTrue(farRoomsConnect("E200S90", "E204S90"));
  });

  it("returns false when terrain borders are sealed or distance exceeds FAR_CLAIM_SPAN without portals", () => {
    Game.map.getRoomTerrain = (name: string) => (name === "E220S90" ? walledRoom() : openRoom());
    assert.isFalse(farRoomsConnect("E220S90", "E224S90"));

    // 13 rooms apart (> FAR_CLAIM_SPAN = 12) without portals.
    assert.isFalse(farRoomsConnect("E240S90", "E253S90"));

    // Bridging across > 12 rooms with a portal connects them.
    limitRooms([], {}, [{ room: "E240S90", x: 10, y: 10, to: at("E253S90", 10, 10) }]);
    assert.isTrue(farRoomsConnect("E240S90", "E253S90"));
  });

  it("blocks when endpoints or the full corridor are closed and invalidates cache on limitKey changes", () => {
    const from = "E270S90";
    const to = "E274S90";
    assert.isTrue(farRoomsConnect(from, to));

    // Close the whole vertical slice across FAR_DETOUR = 1 (y = 89, 90, 91).
    limitRooms(["E272S89", "E272S90", "E272S91"], {});
    assert.isFalse(farRoomsConnect(from, to));

    // Reopen the detour room E272S91.
    limitRooms(["E272S89", "E272S90"], {});
    assert.isTrue(farRoomsConnect(from, to));

    // Closing either endpoint blocks connectivity.
    limitRooms([from], {});
    assert.isFalse(farRoomsConnect(from, to));
    limitRooms([to], {});
    assert.isFalse(farRoomsConnect(from, to));
  });

  it("honors portal openAt cutoff strictly without poisoning farConnCache", () => {
    const from = "E290S90";
    const to = "E290S99";
    Game.map.getRoomTerrain = (name: string) => (name === from ? walledRoom() : openRoom());
    limitRooms([], {}, [{ room: from, x: 15, y: 15, to: at(to, 15, 15), closes: 2000 }]);

    // Without openAt, caches true.
    assert.isTrue(farRoomsConnect(from, to));
    // Strictly open before closes, closed at and after closes.
    assert.isTrue(farRoomsConnect(from, to, 1999));
    assert.isFalse(farRoomsConnect(from, to, 2000));
    assert.isFalse(farRoomsConnect(from, to, 2500));
    // Cached un-cutoff query remains true.
    assert.isTrue(farRoomsConnect(from, to));

    // Permanent portal (no closes) stays open for arbitrarily large openAt.
    limitRooms([], {}, [{ room: from, x: 15, y: 15, to: at(to, 15, 15) }]);
    assert.isTrue(farRoomsConnect(from, to, 1_000_000_000));
  });
});

describe("ops/defs/move", () => {
  const scope = makeGlobalScope();

  beforeEach(() => {
    scope.set("OBSTACLE_OBJECT_TYPES", constants.OBSTACLE_OBJECT_TYPES);
    scope.set("FIND_EXIT_TOP", constants.FIND_EXIT_TOP);
    scope.set("FIND_EXIT_RIGHT", constants.FIND_EXIT_RIGHT);
    scope.set("FIND_EXIT_BOTTOM", constants.FIND_EXIT_BOTTOM);
    scope.set("FIND_EXIT_LEFT", constants.FIND_EXIT_LEFT);
    scope.set("TOP", constants.TOP);
    scope.set("TOP_RIGHT", constants.TOP_RIGHT);
    scope.set("RIGHT", constants.RIGHT);
    scope.set("BOTTOM_RIGHT", constants.BOTTOM_RIGHT);
    scope.set("BOTTOM", constants.BOTTOM);
    scope.set("BOTTOM_LEFT", constants.BOTTOM_LEFT);
    scope.set("LEFT", constants.LEFT);
    scope.set("TOP_LEFT", constants.TOP_LEFT);
    scope.set("RoomPosition", FakeRoomPosition);
    scope.set("PathFinder", {
      CostMatrix: FakeCostMatrix,
      search: () => ({ path: [] })
    });
    scope.set("Memory", { creeps: {}, rooms: {} });
    scope.set("Game", {
      time: 720001,
      rooms: {},
      creeps: {},
      spawns: {},
      map: {
        getRoomTerrain: () => openRoom(),
        describeExits: () => ({}),
        findRoute: () => ERR_NO_PATH
      }
    });
    limitRooms([], {});
  });

  afterEach(() => {
    limitRooms([], {});
    scope.restore();
  });

  describe("stepOffBorder", () => {
    function makeBorderCreep(x: number, y: number, roomName: string, spawns: { pos: { x: number; y: number } }[]) {
      const moveCalls: { target: FakeRoomPosition; opts: MoveToOpts }[] = [];
      let findCalls = 0;
      const creep = {
        pos: new FakeRoomPosition(x, y, roomName),
        room: {
          name: roomName,
          find: (type: FindConstant) => {
            findCalls++;
            return type === FIND_MY_SPAWNS ? spawns : [];
          }
        },
        moveTo: (target: FakeRoomPosition, opts: MoveToOpts) => {
          moveCalls.push({ target, opts });
          return OK;
        }
      } as unknown as Creep;
      return { creep, moveCalls, getFindCalls: () => findCalls };
    }

    it("does nothing when edge margin is >= 4 on all sides", () => {
      for (const [x, y] of [
        [4, 4],
        [45, 4],
        [4, 45],
        [45, 45],
        [25, 25]
      ]) {
        const { creep, moveCalls, getFindCalls } = makeBorderCreep(x, y, "E160S90", [{ pos: { x: 18, y: 22 } }]);
        stepOffBorder(creep, { reusePath: 7 });
        assert.isEmpty(moveCalls, `expected no moveTo at (${x},${y})`);
        assert.equal(getFindCalls(), 0, `expected no room.find at (${x},${y})`);
      }
    });

    it("moves toward the first spawn with range 3 and maxRooms 1 when edge margin < 4", () => {
      for (const [x, y] of [
        [0, 25],
        [3, 25],
        [25, 3],
        [46, 25],
        [25, 46]
      ]) {
        const { creep, moveCalls } = makeBorderCreep(x, y, "E160S90", [{ pos: { x: 18, y: 22 } }]);
        stepOffBorder(creep, { reusePath: 7, range: 99, maxRooms: 5 });
        assert.lengthOf(moveCalls, 1, `expected moveTo at (${x},${y})`);
        assert.deepEqual(
          { x: moveCalls[0].target.x, y: moveCalls[0].target.y, roomName: moveCalls[0].target.roomName },
          { x: 18, y: 22, roomName: "E160S90" }
        );
        assert.deepEqual(moveCalls[0].opts, { reusePath: 7, range: 3, maxRooms: 1 });
      }
    });

    it("moves toward room center (25, 25) with range 20 and maxRooms 1 when no spawn exists", () => {
      const { creep, moveCalls } = makeBorderCreep(2, 20, "E160S91", []);
      stepOffBorder(creep, { reusePath: 5, range: 1, maxRooms: 4 });
      assert.lengthOf(moveCalls, 1);
      assert.deepEqual(
        { x: moveCalls[0].target.x, y: moveCalls[0].target.y, roomName: moveCalls[0].target.roomName },
        { x: 25, y: 25, roomName: "E160S91" }
      );
      assert.deepEqual(moveCalls[0].opts, { reusePath: 5, range: 20, maxRooms: 1 });
    });
  });

  describe("nextExitsToward", () => {
    it("handles unreachable routes, single-hop routes, and describeExits fallbacks", () => {
      const graph: RoomGraph = {
        E161S90: { [constants.FIND_EXIT_RIGHT]: "E162S90" }
      };
      Game.map.describeExits = room => (graph[room] ?? {}) as Record<ExitKey, string>;
      Game.map.findRoute = graphFindRoute(graph);

      Game.time = 720101;
      assert.deepEqual(nextExitsToward("E161S90", "E169S90"), []);
      assert.deepEqual(nextExitsToward("E161S90", "E162S90"), [constants.FIND_EXIT_RIGHT]);

      // Multi-hop fallback when describeExits returns null.
      const lineGraph: RoomGraph = {
        E162S90: { [constants.FIND_EXIT_RIGHT]: "E163S90" },
        E163S90: { [constants.FIND_EXIT_RIGHT]: "E164S90" },
        E164S90: { [constants.FIND_EXIT_RIGHT]: "E165S90" }
      };
      Game.map.findRoute = graphFindRoute(lineGraph);
      Game.map.describeExits = () => null as any;
      Game.time = 720102;
      assert.deepEqual(nextExitsToward("E162S90", "E164S90"), [constants.FIND_EXIT_RIGHT]);

      // Multi-hop fallback when describeExits omits route[0].exit.
      Game.map.describeExits = () => ({}) as Record<ExitKey, string>;
      Game.time = 720103;
      assert.deepEqual(nextExitsToward("E162S90", "E165S90"), [constants.FIND_EXIT_RIGHT]);
    });

    it("returns equidistant 2-hop exits and bypasses closed, guarded, and raided rooms with cache invalidation", () => {
      const from = "E165S90";
      const east = "E166S90";
      const south = "E165S91";
      const to = "E166S91";
      const graph: RoomGraph = {
        [from]: { [constants.FIND_EXIT_RIGHT]: east, [constants.FIND_EXIT_BOTTOM]: south },
        [east]: { [constants.FIND_EXIT_LEFT]: from, [constants.FIND_EXIT_BOTTOM]: to },
        [south]: { [constants.FIND_EXIT_TOP]: from, [constants.FIND_EXIT_RIGHT]: to },
        [to]: { [constants.FIND_EXIT_TOP]: east, [constants.FIND_EXIT_LEFT]: south }
      };
      Game.map.describeExits = room => (graph[room] ?? {}) as Record<ExitKey, string>;
      Game.map.findRoute = graphFindRoute(graph);

      Game.time = 720201;
      assert.sameMembers(nextExitsToward(from, to), [constants.FIND_EXIT_RIGHT, constants.FIND_EXIT_BOTTOM]);

      // Closing east invalidates routeCache via limitKey().
      limitRooms([east], {});
      assert.deepEqual(nextExitsToward(from, to), [constants.FIND_EXIT_BOTTOM]);

      // Guarding south instead switches route to east.
      limitRooms([], { [south]: [{ x: 25, y: 25 }] });
      assert.deepEqual(nextExitsToward(from, to), [constants.FIND_EXIT_RIGHT]);

      // Raiding east bypasses it for default callers but keeps it when allowRaids=true.
      limitRooms([], {});
      Memory.opsRooms = { [east]: { raid: { until: 720210 } } } as any;
      Game.time = 720202;
      assert.deepEqual(nextExitsToward(from, to, false), [constants.FIND_EXIT_BOTTOM]);
      assert.sameMembers(nextExitsToward(from, to, true), [constants.FIND_EXIT_RIGHT, constants.FIND_EXIT_BOTTOM]);

      // Expired raid is ignored.
      Game.time = 720210;
      assert.sameMembers(nextExitsToward(from, to, false), [constants.FIND_EXIT_RIGHT, constants.FIND_EXIT_BOTTOM]);

      // Destination room itself remains enterable even when raided or closed.
      Memory.opsRooms = { [to]: { raid: { until: 720300 } } } as any;
      limitRooms([to], {});
      Game.time = 720211;
      assert.sameMembers(nextExitsToward(from, to, false), [constants.FIND_EXIT_RIGHT, constants.FIND_EXIT_BOTTOM]);
    });

    it("evaluates 3-hop sub-routes, skips detours beyond minHops-1, and bypasses raided intermediate rooms", () => {
      const from = "E170S90";
      const to = "E172S91";
      const graph: RoomGraph = {
        // East branch: E170S90 -> E171S90 -> E172S90 -> E172S91 (3 hops)
        // South branch: E170S90 -> E170S91 -> E171S91 -> E172S91 (3 hops)
        // West branch: E170S90 -> E169S90 (Manhattan 4 > minHops - 1 = 2, skipped)
        [from]: {
          [constants.FIND_EXIT_RIGHT]: "E171S90",
          [constants.FIND_EXIT_BOTTOM]: "E170S91",
          [constants.FIND_EXIT_LEFT]: "E169S90"
        },
        E171S90: { [constants.FIND_EXIT_RIGHT]: "E172S90" },
        E172S90: { [constants.FIND_EXIT_BOTTOM]: to },
        E170S91: { [constants.FIND_EXIT_RIGHT]: "E171S91" },
        E171S91: { [constants.FIND_EXIT_RIGHT]: to },
        E169S90: { [constants.FIND_EXIT_RIGHT]: from }
      };
      Game.map.describeExits = room => (graph[room] ?? {}) as Record<ExitKey, string>;
      Game.map.findRoute = graphFindRoute(graph);

      Game.time = 720301;
      assert.sameMembers(nextExitsToward(from, to), [constants.FIND_EXIT_RIGHT, constants.FIND_EXIT_BOTTOM]);

      // Raiding E172S90 eliminates the east sub-route while south remains 3 hops.
      Memory.opsRooms = { E172S90: { raid: { until: 720400 } } } as any;
      Game.time = 720302;
      assert.deepEqual(nextExitsToward(from, to, false), [constants.FIND_EXIT_BOTTOM]);
      assert.sameMembers(nextExitsToward(from, to, true), [constants.FIND_EXIT_RIGHT, constants.FIND_EXIT_BOTTOM]);

      // Closing E171S91 removes the south sub-route too, leaving no unraided path.
      limitRooms(["E171S91"], {});
      assert.deepEqual(nextExitsToward(from, to, false), []);
    });
  });

  describe("blockStructures", () => {
    it("marks every OBSTACLE_OBJECT_TYPES structure 255 and leaves walkable structures 0", () => {
      const structures: { structureType: string; pos: { x: number; y: number } }[] = [];
      let idx = 0;
      for (const obstacle of constants.OBSTACLE_OBJECT_TYPES as string[]) {
        const x = 2 + (idx % 20);
        const y = 2 + Math.floor(idx / 20);
        structures.push({ structureType: obstacle, pos: { x, y } });
        idx++;
      }
      const walkable = [
        { structureType: STRUCTURE_ROAD, pos: { x: 30, y: 10 } },
        { structureType: STRUCTURE_CONTAINER, pos: { x: 31, y: 10 } },
        { structureType: STRUCTURE_RAMPART, pos: { x: 32, y: 10 } }
      ];
      const room = {
        find: (type: FindConstant) => (type === FIND_STRUCTURES ? [...structures, ...walkable] : [])
      } as unknown as Room;

      const costs = new FakeCostMatrix();
      blockStructures(room, costs as unknown as CostMatrix);

      for (const s of structures) {
        assert.equal(costs.get(s.pos.x, s.pos.y), 255, `expected obstacle ${s.structureType} to be 255`);
      }
      for (const s of walkable) {
        assert.equal(costs.get(s.pos.x, s.pos.y), 0, `expected walkable ${s.structureType} to stay 0`);
      }
    });
  });

  describe("stepAway", () => {
    function makeFleeEnv(structures: any[], creeps: any[], pathResult: FakeRoomPosition[]) {
      let capturedOrigin: FakeRoomPosition | undefined;
      let capturedGoals: { pos: RoomPosition; range: number }[] | undefined;
      let capturedOpts: PathFinderOpts | undefined;
      let returnedMatrix: FakeCostMatrix | undefined;
      const movedDirs: DirectionConstant[] = [];

      (global as any).PathFinder = {
        CostMatrix: FakeCostMatrix,
        search: (origin: FakeRoomPosition, goals: { pos: RoomPosition; range: number }[], opts: PathFinderOpts) => {
          capturedOrigin = origin;
          capturedGoals = goals;
          capturedOpts = opts;
          returnedMatrix = opts.roomCallback?.("E180S90") as unknown as FakeCostMatrix;
          return { path: pathResult, ops: 1, cost: 1, incomplete: false };
        }
      };

      const creep = {
        pos: new FakeRoomPosition(25, 25, "E180S90"),
        room: {
          name: "E180S90",
          find: (type: FindConstant) => {
            if (type === FIND_STRUCTURES) return structures;
            if (type === FIND_CREEPS) return creeps;
            return [];
          }
        },
        move: (dir: DirectionConstant) => {
          movedDirs.push(dir);
          return OK;
        }
      } as unknown as Creep;

      return {
        creep,
        movedDirs,
        getSearch: () => ({ origin: capturedOrigin, goals: capturedGoals, opts: capturedOpts, matrix: returnedMatrix })
      };
    }

    it("builds a flee CostMatrix marking borders, obstacle structures, and creeps 255 and moves toward path[0]", () => {
      const structures = [
        { structureType: STRUCTURE_WALL, pos: { x: 10, y: 12 } },
        { structureType: STRUCTURE_EXTENSION, pos: { x: 11, y: 12 } },
        { structureType: STRUCTURE_ROAD, pos: { x: 12, y: 12 } },
        { structureType: STRUCTURE_RAMPART, pos: { x: 13, y: 12 } }
      ];
      const creeps = [{ pos: { x: 20, y: 20 } }, { pos: { x: 25, y: 25 } }];
      const foes = [new FakeRoomPosition(24, 25, "E180S90") as unknown as RoomPosition];
      const env = makeFleeEnv(structures, creeps, [new FakeRoomPosition(26, 25, "E180S90")]);

      stepAway(env.creep, foes);

      const { origin, goals, opts, matrix } = env.getSearch();
      assert.strictEqual(origin, env.creep.pos);
      assert.deepEqual(goals, [{ pos: foes[0], range: 6 }]);
      assert.equal(opts?.flee, true);
      assert.equal(opts?.maxRooms, 1);
      assert.equal(opts?.plainCost, 1);
      assert.equal(opts?.swampCost, 5);
      assert.isDefined(matrix);

      for (let i = 0; i < 50; i++) {
        assert.equal(matrix!.get(0, i), 255, `border (0,${i})`);
        assert.equal(matrix!.get(49, i), 255, `border (49,${i})`);
        assert.equal(matrix!.get(i, 0), 255, `border (${i},0)`);
        assert.equal(matrix!.get(i, 49), 255, `border (${i},49)`);
      }
      assert.equal(matrix!.get(10, 12), 255);
      assert.equal(matrix!.get(11, 12), 255);
      assert.equal(matrix!.get(12, 12), 0);
      assert.equal(matrix!.get(13, 12), 0);
      assert.equal(matrix!.get(20, 20), 255);
      assert.equal(matrix!.get(25, 25), 255);
      assert.equal(matrix!.get(30, 30), 0);

      assert.deepEqual(env.movedDirs, [constants.RIGHT]);
    });

    it("forwards custom gap and does not call creep.move when path is empty", () => {
      const foes = [
        new FakeRoomPosition(24, 24, "E180S90") as unknown as RoomPosition,
        new FakeRoomPosition(26, 26, "E180S90") as unknown as RoomPosition
      ];
      const env = makeFleeEnv([], [], []);

      stepAway(env.creep, foes, 9);

      const { goals } = env.getSearch();
      assert.deepEqual(goals, [
        { pos: foes[0], range: 9 },
        { pos: foes[1], range: 9 }
      ]);
      assert.isEmpty(env.movedDirs);
    });
  });
});
