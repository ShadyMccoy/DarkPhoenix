/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { scoreMineMineral } from "../../src/ops/defs/mineMineral";
import { scoreHaulMineral } from "../../src/ops/defs/haulMineral";
import { KEEPER_SOURCE_ENERGY } from "../../src/primitives";

const HOME = "W1N2";
const SK = "W0N2";
let nextTick = 1000;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const globals: Record<string, any> = { ...require("@screeps/common/lib/constants") };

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
      if (x === 0) return exits.left && y >= 15 && y <= 35 ? 0 : 1;
      if (x === 49) return exits.right && y >= 15 && y <= 35 ? 0 : 1;
      return 0;
    }
  };
}

function makeRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    level?: number;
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
      pos: pos(25, 22),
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
      pos: pos(27, 22),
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
    ? { id: opts.ctrl.id, pos: pos(opts.ctrl.x, opts.ctrl.y), my: true, level: opts.level ?? 7, progress: 0, progressTotal: 1 }
    : undefined;
  return {
    name,
    controller,
    energyAvailable: opts.budget ?? 5600,
    energyCapacityAvailable: opts.budget ?? 5600,
    find: (type: number) => {
      if (type === globals.FIND_STRUCTURES) return structures;
      if (type === globals.FIND_MY_STRUCTURES) return myStructures;
      if (type === globals.FIND_MY_SPAWNS) return myStructures.filter(s => s.structureType === "spawn");
      if (type === globals.FIND_SOURCES) return sources;
      if (type === globals.FIND_MINERALS) return minerals;
      return [];
    },
    lookForAt: () => []
  };
}

describe("SK mineral nodes and worth scoring", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(globals)) setGlobal(k, v);
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  function setupWorld(skMineralAmount: number, skExtractor: boolean) {
    const home = makeRoom(HOME, {
      spawn: { x: 25, y: 25 },
      ctrl: { id: "c_home", x: 20, y: 15 },
      sources: [
        { id: "sh1", x: 15, y: 30 },
        { id: "sh2", x: 35, y: 30 }
      ],
      mineral: { id: "m_home", x: 10, y: 12, type: "L", amount: 50000, extractor: true },
      storage: { energy: 50000, X: 300 },
      terminal: { energy: 10000, X: 200 }
    });
    const sk = makeRoom(SK, {
      sources: [
        { id: "sk1", x: 14, y: 12, cap: KEEPER_SOURCE_ENERGY },
        { id: "sk2", x: 36, y: 14, cap: KEEPER_SOURCE_ENERGY },
        { id: "sk3", x: 16, y: 38, cap: KEEPER_SOURCE_ENERGY }
      ],
      mineral: { id: "m_sk", x: 36, y: 36, type: "X", amount: skMineralAmount, extractor: skExtractor },
      lairs: [
        { id: "l1", x: 17, y: 9 },
        { id: "l2", x: 33, y: 11 },
        { id: "l3", x: 19, y: 35 },
        { id: "lmin", x: 33, y: 33 }
      ]
    });
    const rooms: Record<string, any> = { [HOME]: home, [SK]: sk };
    const terrains: Record<string, any> = {
      [HOME]: makeTerrain({ right: true }),
      [SK]: makeTerrain({ left: true })
    };
    const exits: Record<string, Record<string, string>> = {
      [HOME]: { "3": SK },
      [SK]: { "7": HOME }
    };
    const opsRooms: Record<string, any> = {
      [HOME]: { seen: 100 },
      [SK]: {
        seen: 100,
        guards: [
          { x: 17, y: 9 },
          { x: 33, y: 11 },
          { x: 19, y: 35 },
          { x: 33, y: 33 },
          { x: 14, y: 12 },
          { x: 36, y: 14 },
          { x: 16, y: 38 },
          { x: 36, y: 36 }
        ],
        mineral: { x: 36, y: 36, type: "X", density: 3 }
      }
    };
    const homeSpawn = home.find(globals.FIND_MY_SPAWNS)[0];
    setGlobal("Game", {
      time: ++nextTick,
      rooms,
      spawns: { [homeSpawn.name]: homeSpawn },
      gcl: { level: 1, progress: 0, progressTotal: 1 },
      creeps: {},
      cpu: { getUsed: () => 0, limit: 100, tickLimit: 500, bucket: 10000 },
      map: {
        getRoomTerrain: (n: string) => terrains[n] ?? makeTerrain({}),
        describeExits: (n: string) => exits[n] ?? {},
        getRoomLinearDistance: (a: string, b: string) => (a === b ? 0 : 1),
        getRoomStatus: () => ({ status: "normal", timestamp: null }),
        findRoute: (a: string, b: string) => (a === b ? [] : [{ exit: 3, room: b }])
      }
    });
    const opsWorld: Record<string, any> = {
      "src:sk1": { id: "src:sk1", kind: "source", room: SK, x: 14, y: 12, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY },
      "src:sk2": { id: "src:sk2", kind: "source", room: SK, x: 36, y: 14, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY },
      "src:sk3": { id: "src:sk3", kind: "source", room: SK, x: 16, y: 38, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY },
      "src:sh1": { id: "src:sh1", kind: "source", room: HOME, x: 15, y: 30, spots: 3, energyCapacity: 3000, controllerNodeId: "ctrl:c_home" },
      "src:sh2": { id: "src:sh2", kind: "source", room: HOME, x: 35, y: 30, spots: 3, energyCapacity: 3000, controllerNodeId: "ctrl:c_home" },
      "ctrl:c_home": { id: "ctrl:c_home", kind: "controller", room: HOME, x: 20, y: 15, spots: 3, owned: true }
    };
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
    return { home, sk };
  }

  it("exposes active-extractor SK mineral in remoteMinerals, wires terminal/spawn edges, and separates mineralLairs", () => {
    const { home } = setupWorld(70000, true);
    const graph = buildNodeGraph(home as any, { atOnce: true });
    assert.equal(graph.mineralNode?.room, HOME, "graph.mineralNode must remain home mineral");
    assert.equal(graph.mineralNode?.mineralType, "L");
    assert.lengthOf(graph.remoteMinerals ?? [], 1);
    const rm = graph.remoteMinerals![0];
    assert.equal(rm.id, "min:m_sk");
    assert.equal(rm.room, SK);
    assert.equal(rm.mineralType, "X");
    assert.equal(rm.mineralAmount, 70000);
    assert.equal(rm.mineralStock, 500, "mineralStock sums home storage + terminal");
    assert.isDefined(rm.extractor);
    assert.isDefined(graph.spawnNode?.edges[rm.id], "spawn -> SK mineral edge missing");
    assert.isDefined(rm.edges[graph.spawnNode!.id], "SK mineral -> spawn edge missing");
    assert.isDefined(rm.edges[graph.terminalNode!.id], "SK mineral -> terminal edge missing");

    const den = graph.dens?.[SK];
    assert.isDefined(den);
    assert.lengthOf(den!.lairs, 3, "source lairs stay 3 for energy-only hunting");
    assert.lengthOf(den!.mineralLairs ?? [], 1, "active mineral lair tracked in den.mineralLairs");
    assert.equal(den!.mineralLairs![0].id, "lmin");
  });

  it("omits den.mineralLairs when SK mineral is depleted", () => {
    const { home } = setupWorld(0, true);
    const graph = buildNodeGraph(home as any, { atOnce: true });
    const den = graph.dens?.[SK];
    assert.isDefined(den);
    assert.lengthOf(den!.lairs, 3);
    assert.isUndefined(den!.mineralLairs);
  });

  it("omits SK mineral from remoteMinerals when no extractor covers it", () => {
    const { home } = setupWorld(70000, false);
    const graph = buildNodeGraph(home as any, { atOnce: true });
    assert.isUndefined(graph.remoteMinerals);
  });

  it("scoreMineMineral and scoreHaulMineral honor optional worth with 1.5 default", () => {
    const miner = { work: 10, carry: 0, move: 3 };
    const mDef = scoreMineMineral(miner, 1400);
    const mX = scoreMineMineral(miner, 1400, Infinity, 10);
    assert.closeTo(mX.value - mDef.value, mDef.outputEt * (10 - 1.5), 1e-6);

    const hauler = { work: 0, carry: 10, move: 5 };
    const hDef = scoreHaulMineral(hauler, 40, 1400, 1.67);
    const hX = scoreHaulMineral(hauler, 40, 1400, 1.67, 10);
    assert.closeTo(hX.value - hDef.value, hDef.outputEt * (10 - 1.5), 1e-6);
  });
});
