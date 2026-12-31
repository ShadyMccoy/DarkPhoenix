/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { KEEPER_SOURCE_ENERGY } from "../../src/primitives";

const HOME = "W17S25";
const SK = "W16S25";
let nextTick = 2000;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };

function makeStore(contents: Record<string, number>) {
  return {
    ...contents,
    getFreeCapacity: () => 50000,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : Object.values(contents).reduce((s, n) => s + n, 0))
  };
}

function makeTerrain(exits: { left?: boolean; right?: boolean }) {
  return {
    get: (x: number, y: number): number => {
      if (y === 0 || y === 49) return 1;
      if (x === 0) return exits.left && y >= 14 && y <= 28 ? 0 : 1;
      if (x === 49) return exits.right && y >= 14 && y <= 28 ? 0 : 1;
      return 0;
    }
  };
}

function makeRoom(
  name: string,
  opts: {
    spawn?: { x: number; y: number };
    ctrl?: { id: string; x: number; y: number };
    sources: { id: string; x: number; y: number; cap?: number }[];
    mineral: { id: string; x: number; y: number; type: string; amount: number; extractor?: boolean };
    lairs?: { id: string; x: number; y: number }[];
    storage?: Record<string, number>;
    terminal?: Record<string, number>;
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const structures: any[] = [];
  const myStructures: any[] = [];
  if (opts.spawn) {
    const sp = {
      id: `sp_${name}`,
      name: `Spawn_${name}`,
      owner: { username: "me" },
      structureType: "spawn",
      pos: pos(opts.spawn.x, opts.spawn.y),
      store: makeStore({ energy: 300 }),
      my: true,
      isActive: () => true
    };
    structures.push(sp);
    myStructures.push(sp);
  }
  if (opts.storage) {
    const st = {
      id: `stor_${name}`,
      structureType: "storage",
      pos: pos(25, 23),
      store: makeStore(opts.storage),
      my: true,
      isActive: () => true
    };
    structures.push(st);
    myStructures.push(st);
  }
  if (opts.terminal) {
    const term = {
      id: `term_${name}`,
      structureType: "terminal",
      pos: pos(27, 23),
      store: makeStore(opts.terminal),
      my: true,
      isActive: () => true
    };
    structures.push(term);
    myStructures.push(term);
  }
  if (opts.mineral.extractor) {
    structures.push({
      id: `ext_${opts.mineral.id}`,
      structureType: "extractor",
      pos: pos(opts.mineral.x, opts.mineral.y),
      cooldown: 0,
      isActive: () => true
    });
  }
  for (const l of opts.lairs ?? []) {
    structures.push({
      id: l.id,
      structureType: "keeperLair",
      pos: pos(l.x, l.y),
      ticksToSpawn: 50
    });
  }
  const sources = opts.sources.map(s => ({
    id: s.id,
    pos: pos(s.x, s.y),
    energy: s.cap ?? 3000,
    energyCapacity: s.cap ?? 3000
  }));
  const minerals = [
    {
      id: opts.mineral.id,
      pos: pos(opts.mineral.x, opts.mineral.y),
      mineralType: opts.mineral.type,
      mineralAmount: opts.mineral.amount,
      density: 3
    }
  ];
  const controller = opts.ctrl
    ? { id: opts.ctrl.id, pos: pos(opts.ctrl.x, opts.ctrl.y), my: true, level: 7, progress: 0, progressTotal: 1 }
    : undefined;
  return {
    name,
    controller,
    energyAvailable: 5600,
    energyCapacityAvailable: 5600,
    find: (type: number) => {
      if (type === constants.FIND_STRUCTURES) return structures;
      if (type === constants.FIND_MY_STRUCTURES) return myStructures;
      if (type === constants.FIND_MY_SPAWNS) return myStructures.filter(s => s.structureType === "spawn");
      if (type === constants.FIND_SOURCES) return sources;
      if (type === constants.FIND_MINERALS) return minerals;
      return [];
    },
    lookForAt: () => []
  };
}

describe("0-source mineral-only SK hunts", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setGlobal(k, v);
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  function setup(opts: { amount: number; extractor: boolean; withSources?: boolean }) {
    const home = makeRoom(HOME, {
      spawn: { x: 25, y: 25 },
      ctrl: { id: "c_home", x: 25, y: 10 },
      sources: [
        { id: "sh1", x: 25, y: 41 },
        { id: "sh2", x: 6, y: 20 }
      ],
      mineral: { id: "m_home", x: 7, y: 8, type: "H", amount: 50000, extractor: true },
      storage: { energy: 50000 },
      terminal: { energy: 10000 }
    });
    const skSources = opts.withSources
      ? [
          { id: "sk1", x: 10, y: 9, cap: KEEPER_SOURCE_ENERGY },
          { id: "sk2", x: 9, y: 25, cap: KEEPER_SOURCE_ENERGY },
          { id: "sk3", x: 12, y: 41, cap: KEEPER_SOURCE_ENERGY }
        ]
      : [];
    const skLairs = opts.withSources
      ? [
          { id: "l1", x: 13, y: 6 },
          { id: "l2", x: 12, y: 28 },
          { id: "l3", x: 15, y: 44 },
          { id: "lmin", x: 23, y: 14 }
        ]
      : [{ id: "lmin", x: 23, y: 14 }];
    const sk = makeRoom(SK, {
      sources: skSources,
      mineral: { id: "m_sk", x: 20, y: 17, type: "X", amount: opts.amount, extractor: opts.extractor },
      lairs: skLairs
    });
    const homeSpawn = home.find(constants.FIND_MY_SPAWNS)[0];
    const opsWorld: Record<string, any> = {
      "src:sh1": { id: "src:sh1", kind: "source", room: HOME, x: 25, y: 41, spots: 3, energyCapacity: 3000, controllerNodeId: "ctrl:c_home" },
      "src:sh2": { id: "src:sh2", kind: "source", room: HOME, x: 6, y: 20, spots: 3, energyCapacity: 3000, controllerNodeId: "ctrl:c_home" },
      "ctrl:c_home": { id: "ctrl:c_home", kind: "controller", room: HOME, x: 25, y: 10, spots: 3, owned: true }
    };
    for (const s of skSources) {
      opsWorld[`src:${s.id}`] = { id: `src:${s.id}`, kind: "source", room: SK, x: s.x, y: s.y, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY };
    }
    const opsRooms: Record<string, any> = {
      [HOME]: { seen: nextTick },
      [SK]: {
        seen: nextTick,
        guards: [{ x: 23, y: 14 }, { x: 20, y: 17 }],
        mineral: { x: 20, y: 17, type: "X", density: 3 }
      }
    };
    setGlobal("Game", {
      time: ++nextTick,
      rooms: { [HOME]: home, [SK]: sk },
      spawns: { [homeSpawn.name]: homeSpawn },
      gcl: { level: 1, progress: 0, progressTotal: 1 },
      creeps: {},
      cpu: { getUsed: () => 0, limit: 100, tickLimit: 500, bucket: 10000 },
      map: {
        getRoomTerrain: (n: string) => (n === HOME ? makeTerrain({ right: true }) : makeTerrain({ left: true })),
        describeExits: (n: string) => (n === HOME ? { "3": SK } : { "7": HOME }),
        getRoomLinearDistance: (a: string, b: string) => (a === b ? 0 : 1),
        getRoomStatus: () => ({ status: "normal", timestamp: null }),
        findRoute: (a: string, b: string) => (a === b ? [] : [{ exit: 3, room: b }])
      }
    });
    setGlobal("Memory", { opsRooms, opsWorld, opsPlans: {}, creeps: {} });
    setGlobal("PathFinder", {
      CostMatrix: class {
        public d = new Uint8Array(2500);
        public set(x: number, y: number, v: number) {
          this.d[y * 50 + x] = v;
        }
        public get(x: number, y: number) {
          return this.d[y * 50 + x];
        }
      },
      search: () => ({ path: [], incomplete: true })
    });
    return { home };
  }

  it("exposes a 0-source SK room with active extractor and mineralAmount > 0 without inflating den.sources", () => {
    const { home } = setup({ amount: 70000, extractor: true });
    const graph = buildNodeGraph(home as any, { atOnce: true });
    const den = graph.dens?.[SK];
    assert.isDefined(den);
    assert.equal(den!.sources, 0);
    assert.lengthOf(den!.lairs, 0);
    assert.lengthOf(den!.mineralLairs ?? [], 1);
    assert.equal(den!.mineralLairs![0].id, "lmin");
    assert.isAbove(den!.walk, 0);
    assert.lengthOf(graph.remoteMinerals ?? [], 1);
    assert.equal(graph.remoteMinerals![0].mineralType, "X");
    assert.isDefined(graph.spawnNode?.edges["min:m_sk"]);
    assert.isDefined(graph.remoteMinerals![0].edges[graph.terminalNode!.id]);
  });

  it("does not expose a 0-source SK room when mineral is depleted", () => {
    const { home } = setup({ amount: 0, extractor: true });
    const graph = buildNodeGraph(home as any, { atOnce: true });
    assert.isUndefined(graph.dens?.[SK]);
  });

  it("does not expose a 0-source SK room when no extractor covers the mineral", () => {
    const { home } = setup({ amount: 70000, extractor: false });
    const graph = buildNodeGraph(home as any, { atOnce: true });
    assert.isUndefined(graph.dens?.[SK]);
  });

  it("keeps 3-source SK rooms reporting den.sources === 3 and 3 source lairs", () => {
    const { home } = setup({ amount: 70000, extractor: true, withSources: true });
    const graph = buildNodeGraph(home as any, { atOnce: true });
    const den = graph.dens?.[SK];
    assert.isDefined(den);
    assert.equal(den!.sources, 3);
    assert.lengthOf(den!.lairs, 3);
    assert.lengthOf(den!.mineralLairs ?? [], 1);
  });
});
