/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function loadMain(): { runObservers: (homes: any[]) => void; loop: () => void } {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require("../../src/ops/main");
}

function parseRoomCoords(name: string): { x: number; y: number } | null {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  if (!m) return null;
  const x = m[1] === "E" ? Number(m[2]) : -Number(m[2]) - 1;
  const y = m[3] === "N" ? Number(m[4]) : -Number(m[4]) - 1;
  return { x, y };
}

function linearDistance(a: string, b: string): number {
  const ca = parseRoomCoords(a);
  const cb = parseRoomCoords(b);
  if (!ca || !cb) return Infinity;
  return Math.max(Math.abs(ca.x - cb.x), Math.abs(ca.y - cb.y));
}

function makeRoomName(x: number, y: number): string {
  const ew = x >= 0 ? `E${x}` : `W${-x - 1}`;
  const ns = y >= 0 ? `N${y}` : `S${-y - 1}`;
  return `${ew}${ns}`;
}

function makeExits(rooms: Set<string>, name: string): Partial<Record<string, string>> {
  const c = parseRoomCoords(name);
  if (!c) return {};
  const exits: Partial<Record<string, string>> = {};
  const dirs: [string, number, number][] = [
    ["1", c.x, c.y + 1],
    ["3", c.x + 1, c.y],
    ["5", c.x, c.y - 1],
    ["7", c.x - 1, c.y]
  ];
  for (const [dir, nx, ny] of dirs) {
    const next = makeRoomName(nx, ny);
    if (rooms.has(next)) exits[dir] = next;
  }
  return exits;
}

function installGlobals() {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = ["Game", "Memory", "RoomPosition", "InterShardMemory", "Creep", "RawMemory", ...Object.keys(C)];
  for (const k of keys) saved[k] = g[k];
  for (const k of Object.keys(C)) g[k] = C[k];
  g.Creep = class MockCreep {
    public move() {
      return C.OK;
    }
    public moveTo() {
      return C.OK;
    }
  };
  g.RawMemory = { get: () => "{}", set: () => undefined };
  g.RoomPosition = class MockRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
    getRangeTo(a: any, b?: number) {
      const tx = typeof a === "number" ? a : a.x;
      const ty = typeof a === "number" ? b! : a.y;
      return Math.max(Math.abs(this.x - tx), Math.abs(this.y - ty));
    }
    isEqualTo(a: any, b?: number) {
      return this.getRangeTo(a, b) === 0;
    }
    inRangeTo(a: any, b: number, c?: number) {
      if (typeof a === "number") return this.getRangeTo(a, b) <= c!;
      return this.getRangeTo(a) <= b;
    }
    findClosestByRange() {
      return null;
    }
  };
  g.InterShardMemory = { getRemote: () => "[]", setLocal: () => undefined };
  g.Memory = { opsPlans: {}, opsRooms: {}, opsWorld: {} };
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

interface MockObserver {
  id: string;
  structureType: "observer";
  my: true;
  pos: any;
  isActive: () => boolean;
  observeRoom: (target: string) => number;
  calls: string[];
}

function makeHomeRoom(
  name: string,
  opts: {
    observer?: { active?: boolean; observeImpl?: (target: string) => number };
    rcl?: number;
    portals?: { x: number; y: number; destination: any }[];
  } = {}
) {
  const pos = (x: number, y: number) => new (global as any).RoomPosition(x, y, name);
  const spawn: any = {
    id: `sp_${name}`,
    name: `Spawn_${name}`,
    structureType: C.STRUCTURE_SPAWN,
    my: true,
    owner: { username: "me" },
    pos: pos(25, 25),
    isActive: () => true,
    spawning: null,
    store: { energy: 300, getFreeCapacity: () => 0 }
  };
  const calls: string[] = [];
  const observer: MockObserver | undefined = opts.observer
    ? {
        id: `obs_${name}`,
        structureType: "observer",
        my: true,
        pos: pos(20, 20),
        isActive: () => opts.observer!.active !== false,
        calls,
        observeRoom: (target: string) => {
          calls.push(target);
          return opts.observer!.observeImpl ? opts.observer!.observeImpl(target) : C.OK;
        }
      }
    : undefined;
  const portalStructures = (opts.portals ?? []).map((p, i) => ({
    id: `portal_${name}_${i}`,
    structureType: C.STRUCTURE_PORTAL,
    pos: pos(p.x, p.y),
    destination: p.destination
  }));
  const myStructures = [spawn, ...(observer ? [observer] : [])];
  const controller: any = {
    id: `ctrl_${name}`,
    structureType: C.STRUCTURE_CONTROLLER,
    my: true,
    owner: { username: "me" },
    level: opts.rcl ?? 8,
    progress: 0,
    progressTotal: 1000,
    pos: pos(25, 10)
  };
  const room: any = {
    name,
    controller,
    energyAvailable: 300,
    energyCapacityAvailable: 12900,
    findExitTo: () => C.ERR_NO_PATH,
    find: (t: number) => {
      if (t === C.FIND_MY_SPAWNS) return [spawn];
      if (t === C.FIND_MY_STRUCTURES) return myStructures;
      if (t === C.FIND_STRUCTURES) return [...myStructures, controller, ...portalStructures];
      return [];
    },
    lookForAt: () => [],
    lookForAtArea: () => [],
    getEventLog: () => []
  };
  return { room, spawn, observer };
}

function makeFogRoom(name: string) {
  return {
    name,
    controller: null,
    energyAvailable: 0,
    energyCapacityAvailable: 0,
    find: () => [],
    lookForAt: () => [],
    lookForAtArea: () => [],
    getEventLog: () => []
  };
}

function corridor(north: number, fromW: number, toW: number): string[] {
  const out: string[] = [];
  for (let w = fromW; w <= toW; w++) out.push(`W${w}N${north}`);
  return out;
}

describe("observer execution (O2 OBS-RUN)", () => {
  let restore: () => void;
  let tick = 5000;
  let row = 40;

  beforeEach(() => {
    restore = installGlobals();
    tick += 10;
    row += 1;
  });

  afterEach(() => {
    restore();
  });

  function setupWorld(rooms: Record<string, any>, corridorRooms: string[]) {
    const allowed = new Set(corridorRooms);
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      const sp = r.find(C.FIND_MY_SPAWNS);
      for (const s of sp) spawns[s.name] = s;
    }
    const g = global as any;
    g.Game = {
      time: tick,
      cpu: { getUsed: () => 0, bucket: 10000, limit: 20, shardLimits: { shard0: 20, shard1: 20 } },
      shard: { name: "shard0" },
      gcl: { level: 10, progress: 0, progressTotal: 1000 },
      rooms,
      spawns,
      creeps: {},
      market: { credits: 0, orders: {}, getAllOrders: () => [], getHistory: () => [] },
      map: {
        getRoomTerrain: () => ({ get: () => 0 }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: (name: string) => makeExits(allowed, name),
        getRoomLinearDistance: (a: string, b: string) => linearDistance(a, b)
      }
    };
  }

  it("splits distance 10 targets into observeTargets and leaves distance 11 targets in unseen", () => {
    const rooms = corridor(row, 10, 10);
    const homeName = rooms[0];
    const dist10 = `W20N${row}`;
    const dist11 = `W21N${row}`;
    const home = makeHomeRoom(homeName, {
      observer: { active: true },
      portals: [
        { x: 10, y: 10, destination: { roomName: dist10, x: 25, y: 25 } },
        { x: 12, y: 10, destination: { roomName: dist11, x: 25, y: 25 } }
      ]
    });
    setupWorld({ [homeName]: home.room }, [homeName]);

    const graph = buildNodeGraph(home.room);
    assert.strictEqual(graph.observer, home.observer);
    assert.include(graph.observeTargets ?? [], dist10);
    assert.notInclude(graph.observeTargets ?? [], dist11);
    assert.notInclude(graph.observeTargets ?? [], homeName);
    assert.notInclude(graph.unseen, dist10);
    assert.include(graph.unseen, dist11);
  });

  it("keeps cross-shard gate addresses in unseen and out of observeTargets", () => {
    const rooms = corridor(row, 10, 12);
    const homeName = rooms[0];
    const nearRoom = rooms[1];
    const home = makeHomeRoom(homeName, {
      observer: { active: true },
      portals: [{ x: 10, y: 10, destination: { shard: "shard1", room: "W0N0" } }]
    });
    setupWorld({ [homeName]: home.room }, rooms);

    const graph = buildNodeGraph(home.room);
    assert.include(graph.unseen, "shard1/W0N0");
    assert.notInclude(graph.observeTargets ?? [], "shard1/W0N0");
    assert.include(graph.observeTargets ?? [], nearRoom);
    assert.notInclude(graph.unseen, nearRoom);
  });

  it("filters out inactive observers so targets remain in unseen and graph.observer is unset", () => {
    const rooms = corridor(row, 10, 12);
    const homeName = rooms[0];
    const nearRoom = rooms[1];
    const home = makeHomeRoom(homeName, { observer: { active: false } });
    setupWorld({ [homeName]: home.room }, rooms);

    const graph = buildNodeGraph(home.room);
    assert.isUndefined(graph.observer);
    assert.isUndefined(graph.observeTargets);
    assert.include(graph.unseen, nearRoom);
  });

  it("removes targets covered by another owned room's active observer and deduplicates across two RCL8 observers", () => {
    const rooms = corridor(row, 10, 14);
    const homeAName = rooms[0];
    const homeBName = rooms[4];
    const mid1 = rooms[1];
    const mid2 = rooms[2];
    const mid3 = rooms[3];
    const homeA = makeHomeRoom(homeAName, { observer: { active: true } });
    const homeB = makeHomeRoom(homeBName, { observer: { active: true } });
    setupWorld({ [homeAName]: homeA.room, [homeBName]: homeB.room }, rooms);

    const graphA = buildNodeGraph(homeA.room);
    const graphB = buildNodeGraph(homeB.room);
    assert.deepEqual(graphA.unseen, []);
    assert.deepEqual(graphB.unseen, []);
    assert.isAtLeast((graphA.observeTargets ?? []).length, 1);
    assert.isAtLeast((graphB.observeTargets ?? []).length, 1);
    assert.includeMembers(graphA.observeTargets ?? [], [mid1, mid2, mid3]);
    assert.includeMembers(graphB.observeTargets ?? [], [mid1, mid2, mid3]);

    loadMain().runObservers([
      {
        graph: graphA,
        plan: {
          tick,
          room: homeAName,
          ops: [],
          chains: [],
          expectedCpEt: 0,
          expectedMinedEt: 0,
          expectedSpawnLoad: 0,
          expectedCpuPerTick: 0
        },
        idle: []
      },
      {
        graph: graphB,
        plan: {
          tick,
          room: homeBName,
          ops: [],
          chains: [],
          expectedCpEt: 0,
          expectedMinedEt: 0,
          expectedSpawnLoad: 0,
          expectedCpuPerTick: 0
        },
        idle: []
      }
    ]);

    assert.lengthOf(homeA.observer!.calls, 1);
    assert.lengthOf(homeB.observer!.calls, 1);
    assert.notEqual(homeA.observer!.calls[0], homeB.observer!.calls[0]);
  });

  it("falls through to a neighboring RCL8 observer for targets outside the lookout room's range", () => {
    const rooms = corridor(row, 10, 12);
    const homeAName = rooms[0];
    const homeBName = rooms[2];
    const farOnlyForB = `W21N${row}`;
    const homeA = makeHomeRoom(homeAName, {
      observer: { active: true },
      portals: [{ x: 10, y: 10, destination: { roomName: farOnlyForB, x: 25, y: 25 } }]
    });
    const homeB = makeHomeRoom(homeBName, { observer: { active: true } });
    setupWorld({ [homeAName]: homeA.room, [homeBName]: homeB.room }, rooms);

    const graphA = buildNodeGraph(homeA.room);
    const graphB = buildNodeGraph(homeB.room);
    assert.notInclude(graphA.unseen, farOnlyForB);
    assert.notInclude(graphA.observeTargets ?? [], farOnlyForB);
    assert.include(graphB.observeTargets ?? [], farOnlyForB);
  });

  it("strips targets from a non-observer home's unseen list when another owned observer covers them", () => {
    const rooms = corridor(row, 10, 14);
    const obsHomeName = rooms[0];
    const plainHomeName = rooms[4];
    const nearPlain = rooms[3];
    const obsHome = makeHomeRoom(obsHomeName, { observer: { active: true } });
    const plainHome = makeHomeRoom(plainHomeName, { rcl: 4 });
    setupWorld({ [obsHomeName]: obsHome.room, [plainHomeName]: plainHome.room }, rooms);

    const plainGraph = buildNodeGraph(plainHome.room);
    const obsGraph = buildNodeGraph(obsHome.room);
    assert.notInclude(plainGraph.unseen, nearPlain);
    assert.include(obsGraph.observeTargets ?? [], nearPlain);
  });

  it("falls through to the next candidate when observeRoom returns an error", () => {
    const rooms = corridor(row, 10, 12);
    const homeName = rooms[0];
    const first = rooms[1];
    const second = rooms[2];
    const home = makeHomeRoom(homeName, {
      observer: {
        active: true,
        observeImpl: target => (target === first ? C.ERR_INVALID_ARGS : C.OK)
      }
    });
    setupWorld({ [homeName]: home.room }, rooms);

    const graph = buildNodeGraph(home.room);
    assert.deepEqual(graph.observeTargets, [first, second]);

    loadMain().runObservers([
      {
        graph,
        plan: {
          tick,
          room: homeName,
          ops: [],
          chains: [],
          expectedCpEt: 0,
          expectedMinedEt: 0,
          expectedSpawnLoad: 0,
          expectedCpuPerTick: 0
        },
        idle: []
      }
    ]);

    assert.deepEqual(home.observer!.calls, [first, second]);
  });

  it("drops an observed target from observeTargets and unseen on the next tick when visible in Game.rooms", () => {
    const rooms = corridor(row, 10, 11);
    const homeName = rooms[0];
    const target = rooms[1];
    const home = makeHomeRoom(homeName, { observer: { active: true } });
    setupWorld({ [homeName]: home.room }, rooms);

    const g1 = buildNodeGraph(home.room);
    assert.deepEqual(g1.observeTargets, [target]);
    assert.notInclude(g1.unseen, target);

    loadMain().runObservers([
      {
        graph: g1,
        plan: {
          tick,
          room: homeName,
          ops: [],
          chains: [],
          expectedCpEt: 0,
          expectedMinedEt: 0,
          expectedSpawnLoad: 0,
          expectedCpuPerTick: 0
        },
        idle: []
      }
    ]);
    assert.deepEqual(home.observer!.calls, [target]);

    const g = global as any;
    g.Game.time = tick + 1;
    g.Game.rooms = { [homeName]: home.room, [target]: makeFogRoom(target) };

    const g2 = buildNodeGraph(home.room);
    assert.notInclude(g2.observeTargets ?? [], target);
    assert.notInclude(g2.unseen, target);
    assert.equal(g.Memory.opsRooms[target]?.seen, tick + 1);
  });

  it("runs observers inside loop() after safeMode and deduplicates across two homes", () => {
    const rooms = corridor(row, 10, 13);
    const homeAName = rooms[0];
    const homeBName = rooms[3];
    const homeA = makeHomeRoom(homeAName, { observer: { active: true } });
    const homeB = makeHomeRoom(homeBName, { observer: { active: true } });
    setupWorld({ [homeAName]: homeA.room, [homeBName]: homeB.room }, rooms);

    loadMain().loop();

    assert.lengthOf(homeA.observer!.calls, 1);
    assert.lengthOf(homeB.observer!.calls, 1);
    assert.notEqual(homeA.observer!.calls[0], homeB.observer!.calls[0]);
  });
});
