/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function parseRoomCoords(name: string): { x: number; y: number } | null {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  if (!m) return null;
  const x = m[1] === "E" ? Number(m[2]) : -Number(m[2]) - 1;
  const y = m[3] === "S" ? Number(m[4]) : -Number(m[4]) - 1;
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
  const ns = y >= 0 ? `S${y}` : `N${-y - 1}`;
  return `${ew}${ns}`;
}

function neighborhood(center: string, range: number): string[] {
  const c = parseRoomCoords(center);
  if (!c) return [];
  const out: string[] = [];
  for (let dx = -range; dx <= range; dx++) {
    for (let dy = -range; dy <= range; dy++) {
      if (dx === 0 && dy === 0) continue;
      out.push(makeRoomName(c.x + dx, c.y + dy));
    }
  }
  return out;
}

function makeExits(rooms: Set<string>, name: string): Partial<Record<string, string>> {
  const c = parseRoomCoords(name);
  if (!c) return {};
  const exits: Partial<Record<string, string>> = {};
  const dirs: [string, number, number][] = [
    ["1", c.x, c.y - 1],
    ["3", c.x + 1, c.y],
    ["5", c.x, c.y + 1],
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

function makeHomeRoom(
  name: string,
  opts: {
    observer?: boolean;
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
  const observer: any = opts.observer
    ? {
        id: `obs_${name}`,
        structureType: "observer",
        my: true,
        pos: pos(20, 20),
        isActive: () => true,
        observeRoom: () => C.OK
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

describe("idle observer sweeps (O4)", () => {
  let restore: () => void;
  let tick = 10000;
  let homeIdx = 0;

  beforeEach(() => {
    restore = installGlobals();
    tick += 100;
    homeIdx += 1;
  });

  afterEach(() => {
    restore();
  });

  function setupWorld(
    rooms: Record<string, any>,
    exitRooms: string[],
    opts: {
      cpu?: any;
      getRoomStatus?: ((name: string) => { status: string } | undefined) | null;
    } = {}
  ) {
    const allowed = new Set(exitRooms);
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      const sp = r.find(C.FIND_MY_SPAWNS);
      for (const s of sp) spawns[s.name] = s;
    }
    const map: any = {
      getRoomTerrain: () => ({ get: () => 0 }),
      describeExits: (name: string) => makeExits(allowed, name),
      getRoomLinearDistance: (a: string, b: string) => linearDistance(a, b)
    };
    if (opts.getRoomStatus !== null) {
      map.getRoomStatus = opts.getRoomStatus ?? (() => ({ status: "normal" }));
    }
    const g = global as any;
    g.Game = {
      time: tick,
      ...(opts.cpu === null
        ? {}
        : {
            cpu: opts.cpu ?? {
              getUsed: () => 0,
              bucket: 10000,
              limit: 20,
              shardLimits: { shard0: 20, shard1: 20 }
            }
          }),
      shard: { name: "shard0" },
      gcl: { level: 10, progress: 0, progressTotal: 1000 },
      rooms,
      spawns,
      creeps: {},
      market: { credits: 0, orders: {}, getAllOrders: () => [], getHistory: () => [] },
      map
    };
  }

  it("urgent rawUnseen targets always preempt idle sweeps", () => {
    const homeName = `W15N${51 + (homeIdx % 5)}`;
    const urgent = `W16N${51 + (homeIdx % 5)}`;
    const home = makeHomeRoom(homeName, { observer: true });
    setupWorld({ [homeName]: home.room }, [homeName, urgent]);

    const graph = buildNodeGraph(home.room);
    assert.deepEqual(graph.observeTargets, [urgent]);
  });

  it("urgent watchedBy targets from another owned room always preempt idle sweeps", () => {
    const homeAName = `W25N${51 + (homeIdx % 5)}`;
    const homeBName = `W29N${51 + (homeIdx % 5)}`;
    const watchedByB = `W28N${51 + (homeIdx % 5)}`;
    const homeA = makeHomeRoom(homeAName, { observer: true });
    const homeB = makeHomeRoom(homeBName, { rcl: 4 });
    setupWorld({ [homeAName]: homeA.room, [homeBName]: homeB.room }, [homeAName, homeBName, watchedByB]);

    const graphA = buildNodeGraph(homeA.room);
    assert.deepEqual(graphA.observeTargets, [watchedByB]);
  });

  it("idle observer with spare CPU/bucket picks unseen non-highway room within range 10", () => {
    const homeName = "W1N1";
    const home = makeHomeRoom(homeName, { observer: true });
    setupWorld({ [homeName]: home.room }, [homeName]);

    const graph = buildNodeGraph(home.room);
    const targets = graph.observeTargets ?? [];
    assert.isAtLeast(targets.length, 1);
    for (const t of targets) {
      assert.notEqual(t, homeName);
      assert.isAtMost(linearDistance(homeName, t), 10);
    }
    const first = targets[0];
    assert.isFalse(first.includes("0"), `expected non-highway first target, got ${first}`);
    assert.strictEqual(linearDistance(homeName, first), 1);
  });

  it("deprioritizes highway rooms behind non-highway rooms, and sweeps highways when non-highways are fresh", () => {
    const homeName = "W1N1";
    const home = makeHomeRoom(homeName, { observer: true });
    const g = global as any;
    const all = neighborhood(homeName, 10);
    const highwayOnly = new Set(["W0N1", "W1N0"]);
    for (const r of all) {
      if (!highwayOnly.has(r)) g.Memory.opsRooms[r] = { seen: tick - 100 };
    }
    setupWorld({ [homeName]: home.room }, [homeName]);

    const graph = buildNodeGraph(home.room);
    assert.includeMembers(graph.observeTargets ?? [], [...highwayOnly]);
    assert.strictEqual(graph.observeTargets?.[0], "W0N1");
  });

  it("sorts unseen rooms before stale rooms, then stale rooms oldest-first", () => {
    const homeName = "W15N15";
    const home = makeHomeRoom(homeName, { observer: true });
    const g = global as any;
    const all = neighborhood(homeName, 10);
    const unseen = "W16N15";
    const oldest = "W14N15";
    const older = "W15N14";
    const fresh = "W15N16";
    for (const r of all) {
      if (r === unseen) continue;
      if (r === oldest) g.Memory.opsRooms[r] = { seen: tick - 5000 };
      else if (r === older) g.Memory.opsRooms[r] = { seen: tick - 2000 };
      else if (r === fresh) g.Memory.opsRooms[r] = { seen: tick - 1999 };
      else g.Memory.opsRooms[r] = { seen: tick - 100 };
    }
    setupWorld({ [homeName]: home.room }, [homeName]);

    const graph = buildNodeGraph(home.room);
    assert.deepEqual(graph.observeTargets, [unseen, oldest, older]);
    assert.notInclude(graph.observeTargets ?? [], fresh);
  });

  it("skips idle sweeps when CPU bucket is below 5000 while still serving urgent targets", () => {
    const homeIdle = "W35N35";
    const homeA = makeHomeRoom(homeIdle, { observer: true });
    setupWorld({ [homeIdle]: homeA.room }, [homeIdle], {
      cpu: { bucket: 4999, limit: 20, getUsed: () => 0 }
    });
    assert.deepEqual(buildNodeGraph(homeA.room).observeTargets, []);

    const homeUrgent = "W35N36";
    const urgent = "W36N36";
    const homeB = makeHomeRoom(homeUrgent, { observer: true });
    tick += 1;
    setupWorld({ [homeUrgent]: homeB.room }, [homeUrgent, urgent], {
      cpu: { bucket: 4999, limit: 20, getUsed: () => 0 }
    });
    assert.deepEqual(buildNodeGraph(homeB.room).observeTargets, [urgent]);
  });

  it("skips idle sweeps when getUsed >= limit * 0.7 while still serving urgent targets", () => {
    const homeIdle = "W45N45";
    const homeA = makeHomeRoom(homeIdle, { observer: true });
    setupWorld({ [homeIdle]: homeA.room }, [homeIdle], {
      cpu: { bucket: 10000, limit: 20, getUsed: () => 14 }
    });
    assert.deepEqual(buildNodeGraph(homeA.room).observeTargets, []);

    const homeUrgent = "W45N46";
    const urgent = "W46N46";
    const homeB = makeHomeRoom(homeUrgent, { observer: true });
    tick += 1;
    setupWorld({ [homeUrgent]: homeB.room }, [homeUrgent, urgent], {
      cpu: { bucket: 10000, limit: 20, getUsed: () => 14 }
    });
    assert.deepEqual(buildNodeGraph(homeB.room).observeTargets, [urgent]);
  });

  it("safely allows idle sweeps when Game.cpu or its fields are absent", () => {
    const homeName = "W55N55";
    const home = makeHomeRoom(homeName, { observer: true });
    const g = global as any;
    const savedIsm = g.InterShardMemory;

    delete g.InterShardMemory;
    setupWorld({ [homeName]: home.room }, [homeName], { cpu: null });
    assert.isAtLeast((buildNodeGraph(home.room).observeTargets ?? []).length, 1);

    g.InterShardMemory = savedIsm;
    tick += 1;
    setupWorld({ [homeName]: home.room }, [homeName], { cpu: {} });
    assert.isAtLeast((buildNodeGraph(home.room).observeTargets ?? []).length, 1);
  });

  it("skips visible rooms, owned rooms, and fresh (< 2000t) rooms", () => {
    const homeName = "W65N65";
    const visibleRoom = "W66N65";
    const ownedRoom = "W64N65";
    const freshRoom = "W65N64";
    const staleRoom = "W65N66";
    const home = makeHomeRoom(homeName, { observer: true });
    const owned = makeHomeRoom(ownedRoom, { rcl: 4 });
    const g = global as any;
    for (const r of neighborhood(homeName, 10)) {
      if (r === staleRoom) g.Memory.opsRooms[r] = { seen: tick - 2000 };
      else if (r === freshRoom) g.Memory.opsRooms[r] = { seen: tick - 1999 };
      else if (r !== visibleRoom && r !== ownedRoom) {
        g.Memory.opsRooms[r] = { seen: tick - 10 };
      }
    }
    setupWorld({ [homeName]: home.room, [ownedRoom]: owned.room, [visibleRoom]: makeFogRoom(visibleRoom) }, [homeName]);

    const graph = buildNodeGraph(home.room);
    assert.deepEqual(graph.observeTargets, [staleRoom]);
    assert.notInclude(graph.observeTargets ?? [], visibleRoom);
    assert.notInclude(graph.observeTargets ?? [], ownedRoom);
    assert.notInclude(graph.observeTargets ?? [], freshRoom);
  });

  it("skips rooms where getRoomStatus returns non-normal or undefined, and works when getRoomStatus is absent", () => {
    const homeName = "W75N75";
    const allowed = "W76N75";
    const closed = "W74N75";
    const novice = "W75N74";
    const missing = "W75N76";
    const home = makeHomeRoom(homeName, { observer: true });
    setupWorld({ [homeName]: home.room }, [homeName], {
      getRoomStatus: name => {
        if (name === allowed) return { status: "normal" };
        if (name === closed) return { status: "closed" };
        if (name === novice) return { status: "novice" };
        if (name === missing) return undefined;
        return { status: "respawn" };
      }
    });

    const graph = buildNodeGraph(home.room);
    assert.deepEqual(graph.observeTargets, [allowed]);

    tick += 1;
    setupWorld({ [homeName]: home.room }, [homeName], { getRoomStatus: null });
    assert.isAtLeast((buildNodeGraph(home.room).observeTargets ?? []).length, 1);
  });

  it("respects OBSERVER_RANGE boundary (<= 10) and handles non-numeric timestamps safely as unseen", () => {
    const homeName = "E1N1";
    const edge = "E11N1";
    const beyond = "E12N1";
    const home = makeHomeRoom(homeName, { observer: true });
    const g = global as any;
    for (const r of neighborhood(homeName, 10)) {
      if (r === edge) g.Memory.opsRooms[r] = { seen: Number.NaN };
      else g.Memory.opsRooms[r] = { seen: tick - 10 };
    }
    setupWorld({ [homeName]: home.room }, [homeName]);

    const graph = buildNodeGraph(home.room);
    assert.deepEqual(graph.observeTargets, [edge]);
    assert.notInclude(graph.observeTargets ?? [], beyond);
  });
});
