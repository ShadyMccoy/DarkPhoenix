/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { runHunting } from "../../src/ops/defs/hunt";
import { makeOp } from "../../src/ops/kinds";
import { planRoom } from "../../src/ops/planner";
import type { DarkPoolSpawnOrder } from "../../src/ops/darkPool";
import type { Den, NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

type MainExports = {
  countExistingLentWork: (creeps?: Iterable<Creep>) => Map<string, number>;
  countExistingLentBuildWork: (creeps?: Iterable<Creep>) => Map<string, number>;
  runBoostLends: (homes: unknown[], lentCreeps?: readonly Creep[]) => DarkPoolSpawnOrder[];
  runBoostedLentCreeps: (homes: unknown[], lentCreeps?: readonly Creep[]) => void;
};

function loadMain(): MainExports {
  const g = global as Record<string, unknown>;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move(): number {
        return OK;
      }
      public moveTo(): number {
        return OK;
      }
    };
  }
  return require("../../src/ops/main") as MainExports;
}

function withFakeGame(
  gameOverrides: Record<string, unknown>,
  memory: Record<string, unknown>,
  fn: () => void
): void {
  let clock = 0;
  const g = global as Record<string, unknown>;
  const prevGame = g.Game;
  const prevMemory = g.Memory;
  const prevCreep = g.Creep;
  const prevRawMemory = g.RawMemory;
  const prevPathFinder = g.PathFinder;
  const prevRoomPosition = g.RoomPosition;
  g.Memory = memory;
  if (g.Creep === undefined) {
    g.Creep = class MockCreep {
      public move(): number {
        return OK;
      }
      public moveTo(): number {
        return OK;
      }
    };
  }
  if (g.RawMemory === undefined) {
    g.RawMemory = { get: () => "{}", set: () => undefined };
  }
  if (g.RoomPosition === undefined) {
    g.RoomPosition = class MockPos {
      public constructor(public x: number, public y: number, public roomName: string) {}
      public getRangeTo(t: { x: number; y: number }): number {
        return Math.max(Math.abs(this.x - t.x), Math.abs(this.y - t.y));
      }
    };
  }
  if (g.PathFinder === undefined) {
    g.PathFinder = {
      CostMatrix: class MockCM {
        public set(): void {
          return undefined;
        }
        public get(): number {
          return 0;
        }
      },
      search: () => ({ path: [], ops: 0, cost: 0, incomplete: false })
    };
  }
  g.Game = {
    time: 500,
    cpu: { getUsed: () => ++clock },
    creeps: {},
    rooms: {},
    map: {
      getRoomLinearDistance: (a: string, b: string) => {
        const parse = (r: string) => {
          const m = /^([WE])(\d+)([NS])(\d+)$/.exec(r);
          if (!m) return [0, 0];
          return [m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]), m[3] === "N" ? Number(m[4]) : -Number(m[4]) - 1];
        };
        const [ax, ay] = parse(a);
        const [bx, by] = parse(b);
        return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
      },
      getRoomTerrain: () => ({ get: () => 0 }),
      findRoute: (_from: string, to: string) => [{ exit: FIND_EXIT_BOTTOM, room: to }]
    },
    ...gameOverrides
  };
  try {
    fn();
  } finally {
    if (prevGame === undefined) delete g.Game;
    else g.Game = prevGame;
    if (prevMemory === undefined) delete g.Memory;
    else g.Memory = prevMemory;
    if (prevCreep === undefined) delete g.Creep;
    else g.Creep = prevCreep;
    if (prevRawMemory === undefined) delete g.RawMemory;
    else g.RawMemory = prevRawMemory;
    if (prevPathFinder === undefined) delete g.PathFinder;
    else g.PathFinder = prevPathFinder;
    if (prevRoomPosition === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevRoomPosition;
  }
}

function makeStore(contents: Partial<Record<ResourceConstant, number>> = {}, cap = 300000): StoreDefinition {
  const store: Record<string, unknown> = { ...contents };
  store.getUsedCapacity = (res?: ResourceConstant) => {
    if (res) return (store[res] as number | undefined) ?? 0;
    return Object.keys(store).reduce((sum, k) => (typeof store[k] === "number" ? sum + (store[k] as number) : sum), 0);
  };
  store.getFreeCapacity = (res?: ResourceConstant) => {
    if (res) return Math.max(0, cap - ((store[res] as number | undefined) ?? 0));
    const used = Object.keys(store).reduce(
      (sum, k) => (typeof store[k] === "number" ? sum + (store[k] as number) : sum),
      0
    );
    return Math.max(0, cap - used);
  };
  store.getCapacity = () => cap;
  return store as unknown as StoreDefinition;
}

function makeHunterCreep(opts: {
  name: string;
  room: string;
  move?: number;
  attack?: number;
  heal?: number;
  attackBoost?: string;
  healBoost?: string;
  spawning?: boolean;
  ttl?: number;
  memory: Record<string, unknown>;
  x?: number;
  y?: number;
  movedTo?: unknown[];
}): Creep {
  const body: BodyPartDefinition[] = [];
  for (let i = 0; i < (opts.move ?? 15); i++) body.push({ type: MOVE, hits: 100 });
  for (let i = 0; i < (opts.attack ?? 14); i++) {
    body.push({ type: ATTACK, hits: 100, ...(opts.attackBoost ? { boost: opts.attackBoost } : {}) });
  }
  for (let i = 0; i < (opts.heal ?? 1); i++) {
    body.push({ type: HEAL, hits: 100, ...(opts.healBoost ? { boost: opts.healBoost } : {}) });
  }
  const store = makeStore({}, 0);
  return {
    id: `id:${opts.name}`,
    name: opts.name,
    my: true,
    hits: body.length * 100,
    hitsMax: body.length * 100,
    room: { name: opts.room, find: () => [] },
    pos: {
      x: opts.x ?? 25,
      y: opts.y ?? 25,
      roomName: opts.room,
      getRangeTo: () => 1,
      getDirectionTo: () => TOP,
      findClosestByRange: () => ({ x: 25, y: 49, roomName: opts.room })
    },
    body,
    store,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1400,
    fatigue: 0,
    memory: opts.memory,
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
    move: () => OK,
    moveTo: (target: unknown) => {
      opts.movedTo?.push(target);
      return OK;
    },
    heal: () => OK,
    attack: () => OK
  } as unknown as Creep;
}

function makeSimpleHome(opts: {
  roomName: string;
  rcl: number;
  energyCap: number;
  energyAvail?: number;
  storageEnergy?: number;
  terminalStore?: Partial<Record<ResourceConstant, number>>;
  labs?: StructureLab[];
  creeps?: Creep[];
  spawns?: StructureSpawn[];
  planOps?: OpPlan["ops"];
  dens?: Record<string, Den>;
  raids?: Record<string, any>;
  sourceNodes?: WorldNode[];
  miningRoomOf?: Record<string, string>;
}): any {
  const storage =
    opts.storageEnergy !== undefined
      ? ({
          id: `stor:${opts.roomName}`,
          structureType: STRUCTURE_STORAGE,
          pos: { x: 25, y: 23, roomName: opts.roomName },
          store: makeStore({ energy: opts.storageEnergy }, 1000000)
        } as unknown as StructureStorage)
      : undefined;
  const terminal =
    opts.terminalStore !== undefined
      ? ({
          id: `term:${opts.roomName}`,
          structureType: STRUCTURE_TERMINAL,
          pos: { x: 26, y: 23, roomName: opts.roomName },
          store: makeStore(opts.terminalStore, 300000)
        } as unknown as StructureTerminal)
      : undefined;
  const spawns = opts.spawns ?? [];
  const spawnNode: WorldNode = {
    id: `spawn:${opts.roomName}`,
    kind: "spawn",
    room: opts.roomName,
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: opts.storageEnergy ?? 0,
    spawns,
    stores: storage ? [storage] : []
  };
  const ctrlNode: WorldNode = {
    id: `ctrl:${opts.roomName}`,
    kind: "controller",
    room: opts.roomName,
    x: 25,
    y: 10,
    spots: 4,
    owned: true,
    edges: { [spawnNode.id]: { to: spawnNode.id, dist: 15, steps: 15 } },
    bufferedEnergy: 0
  };
  spawnNode.edges[ctrlNode.id] = { to: ctrlNode.id, dist: 15, steps: 15 };
  const labNode: WorldNode | null = opts.labs
    ? {
        id: `lab:${opts.roomName}`,
        kind: "lab",
        room: opts.roomName,
        x: 28,
        y: 25,
        spots: 2,
        edges: {},
        bufferedEnergy: 0,
        labs: opts.labs,
        terminal,
        posts: [{ x: 27, y: 25 }]
      }
    : null;
  const termNode: WorldNode | null = terminal
    ? {
        id: `term:${opts.roomName}`,
        kind: "terminal",
        room: opts.roomName,
        x: 26,
        y: 23,
        spots: 8,
        edges: {},
        bufferedEnergy: terminal.store[RESOURCE_ENERGY] ?? 0,
        terminal
      }
    : null;
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    ...(labNode ? { [labNode.id]: labNode } : {}),
    ...(termNode ? { [termNode.id]: termNode } : {})
  };
  for (const s of opts.sourceNodes ?? []) nodes[s.id] = s;
  const room = {
    name: opts.roomName,
    controller: { my: true, level: opts.rcl, pos: { x: 25, y: 10, roomName: opts.roomName } },
    energyAvailable: opts.energyAvail ?? opts.energyCap,
    energyCapacityAvailable: opts.energyCap,
    storage,
    terminal,
    find: (t: FindConstant) => (t === FIND_MY_SPAWNS ? spawns : [])
  };
  const graph: NodeGraph = {
    tick: 500,
    roomName: opts.roomName,
    miningRoomOf: opts.miningRoomOf ?? {},
    raids: opts.raids ?? {},
    hostiles: {},
    dens: opts.dens,
    towers: [],
    unseen: [],
    rooms: {
      [opts.roomName]: {
        rcl: opts.rcl,
        rclProgress: 0,
        rclProgressTotal: 100000,
        energyAvailable: opts.energyAvail ?? opts.energyCap,
        energyCapacityAvailable: opts.energyCap,
        creeps: opts.creeps ?? []
      }
    },
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: opts.sourceNodes ?? [],
    relayNodes: [],
    mineralNode: null,
    terminalNode: termNode,
    labNode,
    openSites: [],
    sitesById: {},
    built: { spawn: spawns.length, storage: storage ? 1 : 0, terminal: terminal ? 1 : 0, lab: opts.labs?.length ?? 0 },
    hasStorage: Boolean(storage),
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  const plan: OpPlan = {
    room: opts.roomName,
    tick: 500,
    ops: opts.planOps ?? [],
    chains: [],
    expectedEnergyEt: 0,
    expectedCpEt: 0
  } as unknown as OpPlan;
  return { room, graph, plan, idle: [] };
}

function makeLab(id: string, room: string, storeData: Partial<Record<ResourceConstant, number>>, mineralType?: string): StructureLab {
  return {
    id,
    structureType: STRUCTURE_LAB,
    pos: { x: 28, y: 25, roomName: room, getRangeTo: () => 1 },
    room: { name: room, lookForAt: () => [], getTerrain: () => ({ get: () => 0 }) },
    mineralType: mineralType ?? null,
    store: makeStore(storeData, 5000),
    boostCreep: () => OK
  } as unknown as StructureLab;
}

describe("lend-sk-hunter unit checks", () => {
  it("runHunting retreats to lendTo instead of opRoom when SK room is raided", () => {
    const routedTo: string[] = [];
    const recipientSpawnPos = { x: 22, y: 24, roomName: "W1N2" };
    const donorSpawnPos = { x: 10, y: 10, roomName: "W1N1" };
    const hunter = makeHunterCreep({
      name: "lendh_W1N3",
      room: "W1N3",
      attackBoost: "UH",
      healBoost: "LO",
      memory: {
        job: "hunt:W1N3",
        opRoom: "W1N1",
        lendFrom: "W1N1",
        lendTo: "W1N2",
        lendKind: "hunter",
        lendBoosted: true
      }
    });
    withFakeGame(
      {
        rooms: {
          W1N2: { name: "W1N2", find: (t: FindConstant) => (t === FIND_MY_SPAWNS ? [{ pos: recipientSpawnPos }] : []) },
          W1N1: { name: "W1N1", find: (t: FindConstant) => (t === FIND_MY_SPAWNS ? [{ pos: donorSpawnPos }] : []) },
          W1N3: { name: "W1N3", find: () => [] }
        },
        map: {
          getRoomLinearDistance: () => 1,
          getRoomTerrain: () => ({ get: () => 0 }),
          findRoute: (_from: string, to: string) => {
            routedTo.push(to);
            return [{ exit: FIND_EXIT_BOTTOM, room: to }];
          }
        }
      },
      {
        opsRooms: {
          W1N3: { raid: { until: 600, hits: 1000, shots: 100, heal: 0, npc: false } }
        }
      },
      () => {
        runHunting("W1N3", undefined, hunter, undefined, 3);
      }
    );
    assert.isAbove(routedTo.length, 0, "hunter must route to retreat when SK room is raided");
    assert.equal(routedTo[0], "W1N2", "lent hunter must retreat to lendTo (W1N2), not opRoom (W1N1)");
  });

  it("countExistingLentWork and countExistingLentBuildWork exclude lendKind === hunter", () => {
    const { countExistingLentWork, countExistingLentBuildWork } = loadMain();
    const hunter = makeHunterCreep({
      name: "h1",
      room: "W1N3",
      memory: { job: "hunt:W1N3", lendTo: "W1N2", lendFrom: "W1N1", lendKind: "hunter", lendBoosted: true }
    });
    (hunter.body as any).push({ type: WORK, hits: 100 });
    hunter.getActiveBodyparts = (t: BodyPartConstant) =>
      hunter.body.filter(p => p.type === t && p.hits > 0).length;
    assert.equal(countExistingLentWork([hunter]).get("W1N2") ?? 0, 0);
    assert.equal(countExistingLentBuildWork([hunter]).get("W1N2") ?? 0, 0);
  });

  it("runBoostLends emits HunterSpawnDemand, bypasses prio <= 70 local pick, validates all doses, and spawns with lendCompounds", () => {
    const { runBoostLends } = loadMain();
    const spawnCalls: any[] = [];
    const spawn: any = {
      id: "sp1",
      name: "Spawn1",
      spawning: null,
      pos: { x: 25, y: 25, roomName: "W1N1" },
      store: makeStore({ energy: 300 }, 300),
      spawnCreep: (body: any, name: string, opts: any) => {
        spawnCalls.push({ body, name, opts });
        return OK;
      }
    };
    const lowPrioHaul = makeOp(
      "haul",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        toNodeId: "bank:W1N2",
        supply: { good: "energy", at: "spawn:W1N1", rate: 10 },
        body: { work: 0, carry: 10, move: 5 },
        dist: 50,
        crew: { from: "spawn:haul:spawn:W1N1->bank:W1N2", count: 1, body: { work: 0, carry: 10, move: 5 }, arrivalTtl: 1400 }
      },
      { priority: 70, replaceLead: 0 }
    );
    const lowPrioSpawn = makeOp(
      "spawn",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        job: lowPrioHaul.id,
        body: { work: 0, carry: 10, move: 5 },
        count: 1,
        walk: 0
      } as any,
      { priority: 70, replaceLead: 0 }
    );
    const donorLabs = [
      makeLab("l1", "W1N1", { energy: 2000, UH: 1000 }, "UH"),
      makeLab("l2", "W1N1", { energy: 2000, LO: 1000 }, "LO"),
      makeLab("l3", "W1N1", { energy: 2000 })
    ];
    const donor = makeSimpleHome({
      roomName: "W1N1",
      rcl: 8,
      energyCap: 12900,
      energyAvail: 12900,
      storageEnergy: 200000,
      terminalStore: { energy: 20000, UH: 3000, LO: 3000 },
      labs: donorLabs,
      spawns: [spawn],
      planOps: [lowPrioSpawn, lowPrioHaul]
    });
    const recipient = makeSimpleHome({
      roomName: "W1N2",
      rcl: 6,
      energyCap: 2300,
      storageEnergy: 100000,
      dens: {
        W1N3: {
          walk: 60,
          lap: 60,
          hops: [],
          sources: 3,
          lairs: [],
          keepers: [],
          hunterDonor: "W1N1"
        }
      }
    });

    let orders: DarkPoolSpawnOrder[] = [];
    withFakeGame(
      { rooms: { W1N1: donor.room, W1N2: recipient.room } },
      {},
      () => {
        orders = runBoostLends([donor, recipient], []);
      }
    );

    const hunterOrder = orders.find(o => o.kind === "hunter");
    assert.isDefined(hunterOrder, `expected a hunter order from planDarkPoolSpawns, got ${JSON.stringify(orders.map(o => o.kind))}`);
    assert.equal(spawnCalls.length, 1, "donor must bypass prio=70 local pick to spawn lent hunter");
    const mem = spawnCalls[0].opts.memory;
    assert.equal(mem.lendKind, "hunter");
    assert.equal(mem.lendFrom, "W1N1");
    assert.equal(mem.lendTo, "W1N2");
    assert.equal(mem.job, "hunt:W1N3");
    assert.equal(mem.lendBoosted, false);
    assert.deepEqual(mem.lendCompounds, hunterOrder!.doses.map(d => d.mineral));
  });

  it("donorLabReady rejects a multi-compound hunter when the second compound (LO) is missing", () => {
    const { runBoostLends } = loadMain();
    const spawnCalls: any[] = [];
    const spawn: any = {
      id: "sp1",
      name: "Spawn1",
      spawning: null,
      pos: { x: 25, y: 25, roomName: "W1N1" },
      store: makeStore({ energy: 300 }, 300),
      spawnCreep: (body: any, name: string, opts: any) => {
        spawnCalls.push({ body, name, opts });
        return OK;
      }
    };
    const donorLabs = [
      makeLab("l1", "W1N1", { energy: 2000, UH: 1000 }, "UH"),
      makeLab("l2", "W1N1", { energy: 2000 }),
      makeLab("l3", "W1N1", { energy: 2000 })
    ];
    const donor = makeSimpleHome({
      roomName: "W1N1",
      rcl: 8,
      energyCap: 12900,
      energyAvail: 12900,
      storageEnergy: 200000,
      terminalStore: { energy: 20000, UH: 3000, LO: 30 },
      labs: donorLabs,
      spawns: [spawn],
      planOps: [
        makeOp(
          "react",
          "W1N1",
          {
            labNodeId: "lab:W1N1",
            rate: 1,
            crew: { from: "spawn:react:lab:W1N1", count: 1, body: { work: 0, carry: 4, move: 2 }, arrivalTtl: 1400 }
          } as any,
          { priority: 50, replaceLead: 0 }
        )
      ]
    });
    const recipient = makeSimpleHome({
      roomName: "W1N2",
      rcl: 6,
      energyCap: 2300,
      storageEnergy: 100000,
      dens: {
        W1N3: { walk: 60, lap: 60, hops: [], sources: 3, lairs: [], keepers: [], hunterDonor: "W1N1" }
      }
    });
    let orders: DarkPoolSpawnOrder[] = [];
    withFakeGame(
      { rooms: { W1N1: donor.room, W1N2: recipient.room } },
      {},
      () => {
        orders = runBoostLends([donor, recipient], []);
      }
    );
    assert.isTrue(
      orders.some(o => o.kind === "hunter" && o.doses.some(d => d.mineral === "UH") && o.doses.some(d => d.mineral === "LO")),
      `expected 2-dose UH+LO hunter order from planDarkPoolSpawns, got ${JSON.stringify(orders.map(o => ({ kind: o.kind, doses: o.doses })))}`
    );
    assert.equal(spawnCalls.length, 0, "multi-compound hunter must not spawn when active react prevents loading missing LO");
  });

  it("stepUnboostedLentCreeps keeps lendBoosted false until all lendCompounds are boosted", () => {
    const { runBoostLends } = loadMain();
    const movedTo: unknown[] = [];
    const hunter = makeHunterCreep({
      name: "lendh_W1N3",
      room: "W1N1",
      x: 25,
      y: 25,
      move: 15,
      attack: 14,
      heal: 1,
      attackBoost: "UH",
      movedTo,
      memory: {
        job: "hunt:W1N3",
        opRoom: "W1N1",
        lendFrom: "W1N1",
        lendTo: "W1N2",
        lendKind: "hunter",
        lendCompound: "UH",
        lendCompounds: ["UH", "LO"],
        lendBoosted: false
      }
    });
    const donorLabs = [
      makeLab("l1", "W1N1", { energy: 2000, UH: 1000 }, "UH"),
      makeLab("l2", "W1N1", { energy: 2000, LO: 1000 }, "LO"),
      makeLab("l3", "W1N1", { energy: 2000 })
    ];
    donorLabs[1].pos = { x: 30, y: 25, roomName: "W1N1", getRangeTo: () => 5 } as any;
    const donor = makeSimpleHome({
      roomName: "W1N1",
      rcl: 8,
      energyCap: 12900,
      storageEnergy: 200000,
      terminalStore: { energy: 20000, UH: 3000, LO: 3000 },
      labs: donorLabs,
      creeps: [hunter]
    });
    donor.graph.labNode.labPlan = {
      boostLab: "l2",
      boostMineral: "LO",
      boostParts: 1,
      boostReady: true,
      boostFor: hunter.id
    };
    withFakeGame({ creeps: { [hunter.name]: hunter }, rooms: { W1N1: donor.room } }, {}, () => {
      runBoostLends([donor], [hunter]);
      assert.isAbove(movedTo.length, 0, "must walk toward LO lab while second compound is unboosted");
      assert.equal(hunter.memory.lendBoosted, false, "must stay unboosted while LO is still pending");
      for (const p of hunter.body) if (p.type === HEAL) p.boost = "LO";
      runBoostLends([donor], [hunter]);
      assert.equal(hunter.memory.lendBoosted, true, "flips true once both UH and LO are boosted");
    });
  });

  it("planRoom mines SK sources when a live boosted lent hunter covers the den and skips when unboosted", () => {
    const src: WorldNode = {
      id: "src:sk1",
      kind: "source",
      room: "W1N3",
      x: 10,
      y: 12,
      spots: 3,
      edges: {},
      bufferedEnergy: 0,
      sourceCapEt: 4000 / 300
    };
    const makeGraph = (boosted: boolean) => {
      const hunter = makeHunterCreep({
        name: "lendh_W1N3",
        room: "W1N3",
        attackBoost: boosted ? "UH" : undefined,
        healBoost: boosted ? "LO" : undefined,
        memory: {
          job: "hunt:W1N3",
          opRoom: "W1N1",
          lendFrom: "W1N1",
          lendTo: "W1N2",
          lendKind: "hunter",
          lendBoosted: boosted
        }
      });
      const sp: any = { id: "sp1", name: "Spawn1", spawning: null, pos: { x: 25, y: 25, roomName: "W1N2" } };
      const home = makeSimpleHome({
        roomName: "W1N2",
        rcl: 6,
        energyCap: 2300,
        storageEnergy: 100000,
        spawns: [sp],
        creeps: [hunter],
        sourceNodes: [src],
        miningRoomOf: { "src:sk1": "W1N2" },
        dens: {
          W1N3: { walk: 40, lap: 60, hops: [], sources: 1, lairs: [], keepers: [], hunterDonor: "W1N1" }
        }
      });
      home.graph.spawnNode!.edges[src.id] = { to: src.id, dist: 40, steps: 40 };
      src.edges[home.graph.spawnNode!.id] = { to: home.graph.spawnNode!.id, dist: 40, steps: 40 };
      return home.graph;
    };

    withFakeGame({}, {}, () => {
      const unboostedPlan = planRoom(makeGraph(false));
      assert.isFalse(
        unboostedPlan.ops.some(o => o.kind === "mine" && o.inputs.sourceNodeId === "src:sk1"),
        "must NOT mine SK source before lent hunter is boosted"
      );
      const boostedPlan = planRoom(makeGraph(true));
      assert.isTrue(
        boostedPlan.ops.some(o => o.kind === "mine" && o.inputs.sourceNodeId === "src:sk1"),
        "must mine SK source once live boosted lent hunter covers the den"
      );
    });
  });
});
