import type { Op, OpKind, Score } from "./contract";
import type { Flow } from "./flow";
import { NodeGraph, OpPlan, WorldNode } from "./types";
import { kindOfId, scoreAt, targetKindOf, typeOf } from "./kinds";
import { KEEPER_SOURCE_RATE } from "../primitives";
import { planRoom } from "./planner";
import { rateOf } from "./flow";
import { usualWorth } from "./worth";

export interface SourceSpec {
  walk: number;
  spots?: number;
  swampTiles?: number;
}

export interface Far {
  room: string;
  walk: number;
  rich?: boolean;
  spots?: number;
  swampTiles?: number;
}

export interface ImaginedLinks {
  spawn?: boolean;
  controller?: boolean;
  sources?: number[];
}

export interface Imagined {
  rcl: number;
  sources?: (number | SourceSpec)[];
  remotes?: (number | Far)[];
  upgrade?: number;
  controllerSpots?: number;
  upgradeSwampTiles?: number;
  reserves?: Record<string, number>;
  dens?: Record<string, { walk: number; lap: number }>;
  mineral?: { type: string; amount: number; walk: number; spots?: number; swampTiles?: number };
  bank?: number;
  neighbour?: { walk: number; rcl: number; bank?: number; swampTiles?: number };
  links?: ImaginedLinks;
  labs?: number;
  relays?: number[];
  towers?: number;
}

const HOME = "W91N91";
const NEXT_DOOR = "W92N91";
const clampCoord = (n: number): number => Math.max(2, Math.min(47, n));
const at = (x: number, y: number, roomName = HOME) => ({
  x,
  y,
  roomName,
  getRangeTo: (o: { x: number; y: number }) => Math.max(Math.abs(o.x - x), Math.abs(o.y - y))
});

const gameHost = global as unknown as { Game?: unknown };

const bodyOf = (spec: Partial<Record<BodyPartConstant, number>>): BodyPartDefinition[] => {
  const parts: BodyPartDefinition[] = [];
  for (const [type, count] of Object.entries(spec)) {
    for (let i = 0; i < (count ?? 0); i++) parts.push({ type: type as BodyPartConstant, hits: 100 });
  }
  return parts;
};

const roleBody = (job: string, sourceLinked: boolean): BodyPartDefinition[] => {
  if (kindOfId(job) === "mine") {
    return bodyOf(sourceLinked ? { [WORK]: 5, [CARRY]: 1, [MOVE]: 1 } : { [WORK]: 5, [MOVE]: 1 });
  }
  return bodyOf({ [CARRY]: 5, [MOVE]: 5 });
};

const fakeCreep = (job: string, sourceLinked = false): Creep => {
  const body = roleBody(job, sourceLinked);
  const carryCap = body.filter(p => p.type === CARRY).length * CARRY_CAPACITY;
  return {
    id: job,
    name: job,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: HOME },
    pos: at(25, 25),
    body,
    store: {
      [RESOURCE_ENERGY]: 0,
      getCapacity: () => carryCap,
      getFreeCapacity: () => carryCap,
      getUsedCapacity: () => 0
    },
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.hits > 0 && p.type === type).length
  } as unknown as Creep;
};

const fakeStorage = (energy: number, roomName = HOME): StructureStorage =>
  ({
    structureType: STRUCTURE_STORAGE,
    pos: at(25, 23, roomName),
    store: { energy, getFreeCapacity: () => 1000000 - energy, getUsedCapacity: () => energy }
  } as unknown as StructureStorage);

const fakeLink = (id: string, x: number, y: number, roomName = HOME): StructureLink =>
  ({
    id,
    structureType: STRUCTURE_LINK,
    cooldown: 0,
    pos: at(x, y, roomName),
    store: {
      [RESOURCE_ENERGY]: 0,
      getCapacity: () => LINK_CAPACITY,
      getFreeCapacity: () => LINK_CAPACITY,
      getUsedCapacity: () => 0
    }
  } as unknown as StructureLink);

const fakeLab = (id: string, x: number, y: number, roomName = HOME): StructureLab =>
  ({
    id,
    structureType: STRUCTURE_LAB,
    cooldown: 0,
    mineralType: undefined,
    pos: at(x, y, roomName),
    store: {
      [RESOURCE_ENERGY]: 0,
      getCapacity: () => LAB_ENERGY_CAPACITY,
      getFreeCapacity: () => LAB_ENERGY_CAPACITY,
      getUsedCapacity: () => 0
    }
  } as unknown as StructureLab);

const fakeTower = (id: string, x: number, y: number, roomName = HOME): StructureTower =>
  ({
    id,
    structureType: STRUCTURE_TOWER,
    pos: at(x, y, roomName),
    store: {
      [RESOURCE_ENERGY]: TOWER_CAPACITY,
      getCapacity: () => TOWER_CAPACITY,
      getFreeCapacity: () => 0,
      getUsedCapacity: () => TOWER_CAPACITY
    }
  } as unknown as StructureTower);

export function imagine(room: Imagined): NodeGraph {
  const {
    rcl,
    sources = [10, 20],
    bank = 0,
    neighbour,
    upgrade = 12,
    controllerSpots,
    upgradeSwampTiles,
    reserves = {},
    dens = {},
    mineral,
    links,
    labs,
    relays,
    towers
  } = room;
  const remotes = (room.remotes ?? []).map((r): Far => (typeof r === "number" ? { room: NEXT_DOOR, walk: r } : r));
  const count = (type: string): number =>
    (CONTROLLER_STRUCTURES as Record<string, Record<number, number>>)[type]?.[rcl] ?? 0;
  const capacity = count("spawn") * 300 + count("extension") * (EXTENSION_ENERGY_CAPACITY[rcl] ?? 50);
  const node = (id: string, kind: WorldNode["kind"], roomName: string, extra: Partial<WorldNode>): WorldNode => ({
    id,
    kind,
    room: roomName,
    x: 25,
    y: 25,
    spots: 5,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    ...extra
  });
  const join = (a: WorldNode, b: WorldNode, dist: number, swampTiles?: number): void => {
    const extra = swampTiles === undefined ? {} : { swampTiles };
    a.edges[b.id] = { to: b.id, dist, steps: dist, ...extra };
    b.edges[a.id] = { to: a.id, dist, steps: dist, ...extra };
  };

  const spawns = Array.from({ length: Math.max(1, count("spawn")) }, (_, i) => ({ name: `S${i}`, pos: at(25, 25) }));
  const spawnNode = node(`spawn:${HOME}`, "spawn", HOME, {
    spots: 8,
    spawns: spawns as unknown as StructureSpawn[],
    stores: rcl >= 4 ? [fakeStorage(bank)] : [],
    bufferedEnergy: bank,
    refills: [],
    filler: true,
    ...(links?.spawn ? { link: fakeLink("link:spawn", 25, 25) } : {})
  });
  const ctrlY = clampCoord(25 - upgrade);
  const controller = (
    id: string,
    roomName: string,
    level: number,
    owned: boolean,
    spots = 5,
    y = 25,
    link?: StructureLink,
    posY = 10
  ): WorldNode =>
    node(id, "controller", roomName, {
      x: 25,
      y,
      spots,
      owned,
      ...(link ? { link } : {}),
      controller: {
        id,
        level,
        my: owned,
        ticksToDowngrade: 20000,
        pos: at(25, posY, roomName)
      } as unknown as StructureController
    });
  const ctrlLink = links?.controller ? fakeLink("link:ctrl", 25, ctrlY) : undefined;
  const ctrlNode = controller(
    "ctrl:home",
    HOME,
    rcl,
    true,
    controllerSpots ?? 5,
    ctrlLink ? ctrlY : 25,
    ctrlLink,
    ctrlLink ? ctrlY : 10
  );
  join(spawnNode, ctrlNode, upgrade, upgradeSwampTiles);
  const controllerNodes = [ctrlNode];
  for (const name of new Set(remotes.filter(r => !r.rich).map(r => r.room))) {
    const theirs = controller(`ctrl:${name}`, name, 0, false);
    if (reserves[name] !== undefined) join(spawnNode, theirs, reserves[name]);
    controllerNodes.push(theirs);
  }
  const sourceLinkSet = new Set((links?.sources ?? []).filter(i => i >= 0 && i < sources.length));
  const home = sources.map((s): Far => (typeof s === "number" ? { room: HOME, walk: s } : { room: HOME, ...s }));
  const sourceNodes = [...home, ...remotes].map(({ room: name, walk, rich, spots, swampTiles }, i) => {
    const away = name !== HOME;
    const x = away ? 25 : clampCoord(25 + walk);
    const src = node(`src:${i}`, "source", name, {
      x,
      y: 25,
      spots: spots ?? 5,
      ...(rich ? {} : { controllerNodeId: away ? `ctrl:${name}` : ctrlNode.id }),
      sourceCapEt: rich ? KEEPER_SOURCE_RATE : away ? 5 : 10,
      ...(!away && sourceLinkSet.has(i) ? { link: fakeLink(`link:src:${i}`, x, 25, name) } : {})
    });
    join(spawnNode, src, walk, swampTiles);
    return src;
  });
  const relayNodes = (relays ?? []).map((dist, i) => {
    const x = clampCoord(25 + dist);
    const rn = node(`relay:${i}`, "relay", HOME, {
      x,
      y: 25,
      spots: 8,
      link: fakeLink(`link:relay:${i}`, x, 25)
    });
    join(spawnNode, rn, dist);
    for (const src of sourceNodes) {
      if (src.room !== HOME) join(src, rn, Math.max(1, src.edges[spawnNode.id].dist - dist));
    }
    return rn;
  });
  const banks: WorldNode[] = [];
  if (neighbour) {
    const theirs = node("bank:W0N1", "bank", "W0N1", {
      spots: 8,
      stores: [fakeStorage(neighbour.bank ?? 0, "W0N1")]
    });
    theirs.bufferedEnergy = neighbour.bank ?? 0;
    join(spawnNode, theirs, neighbour.walk, neighbour.swampTiles);
    banks.push(theirs);
    controllerNodes.push(controller("ctrl:them", "W0N1", neighbour.rcl, true));
  }
  const hasLabs = (labs ?? 0) >= 3;
  const desk = {
    structureType: STRUCTURE_TERMINAL,
    pos: at(25, 22),
    store: { energy: 0, getFreeCapacity: () => 300000 }
  };
  const terminalNode =
    mineral || hasLabs
      ? node("terminal:home", "terminal", HOME, {
          spots: 8,
          terminal: desk as unknown as StructureTerminal
        })
      : null;
  if (terminalNode) join(spawnNode, terminalNode, 1);
  const mineralNode = mineral
    ? node("mineral:home", "mineral", HOME, {
        spots: mineral.spots ?? 5,
        mineral: {
          mineralType: mineral.type,
          mineralAmount: mineral.amount,
          pos: at(25, 25)
        } as unknown as Mineral,
        extractor: { structureType: STRUCTURE_EXTRACTOR } as unknown as StructureExtractor
      })
    : null;
  if (terminalNode && mineralNode) {
    join(spawnNode, mineralNode, mineral!.walk, mineral!.swampTiles);
    join(terminalNode, mineralNode, mineral!.walk, mineral!.swampTiles);
  }
  const labNode =
    hasLabs && terminalNode
      ? node("lab:home", "lab", HOME, {
          x: 25,
          y: 22,
          spots: 2,
          terminal: desk as unknown as StructureTerminal,
          labs: Array.from({ length: labs! }, (_, i) => fakeLab(`lab:${i}`, 24 + (i % 4), 22 + Math.floor(i / 4))),
          posts: [
            { x: 25, y: 22 },
            { x: 25, y: 23 }
          ]
        })
      : null;
  if (labNode && terminalNode) {
    join(spawnNode, labNode, 1);
    join(terminalNode, labNode, 1);
  }
  const extras = [terminalNode, mineralNode, labNode].filter((n): n is WorldNode => n !== null);
  spawnNode.walks = {};
  for (const s of spawns) {
    const walks: Record<string, number> = {};
    for (const e of Object.values(spawnNode.edges)) walks[e.to] = e.dist;
    spawnNode.walks[s.name] = walks;
  }
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawnNode, ...controllerNodes, ...sourceNodes, ...relayNodes, ...banks, ...extras]) nodes[n.id] = n;
  const built: Partial<Record<StructureConstant, number>> = {};
  for (const type of Object.keys(CONTROLLER_STRUCTURES) as StructureConstant[]) built[type] = count(type);
  if (links !== undefined || relays !== undefined) {
    built[STRUCTURE_LINK] = (spawnNode.link ? 1 : 0) + (ctrlNode.link ? 1 : 0) + sourceLinkSet.size + relayNodes.length;
  }
  if (labs !== undefined) built[STRUCTURE_LAB] = labs;
  if (towers !== undefined) built[STRUCTURE_TOWER] = towers;
  const graphTowers =
    towers !== undefined
      ? Array.from({ length: towers }, (_, i) => fakeTower(`tower:${i}`, clampCoord(24 + i), 24))
      : [];
  const miningRoomOf: Record<string, string> = {};
  for (const s of sourceNodes) miningRoomOf[s.id] = HOME;
  const graphDens: NonNullable<NodeGraph["dens"]> = {};
  for (const [name, den] of Object.entries(dens)) {
    graphDens[name] = {
      ...den,
      hops: [],
      lairs: [],
      keepers: [],
      sources: remotes.filter(r => r.room === name).length
    };
  }
  const firstSourceLinked = Boolean(sourceNodes.find(s => s.id === "src:0")?.link);
  return {
    tick: 1000,
    roomName: HOME,
    miningRoomOf,
    raids: {},
    hostiles: {},
    dens: graphDens,
    towers: graphTowers,
    unseen: [],
    rooms: {
      [HOME]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: CONTROLLER_LEVELS[rcl] ?? 0,
        energyAvailable: capacity,
        energyCapacityAvailable: capacity,
        creeps: [
          fakeCreep("mine:src:0", firstSourceLinked),
          fakeCreep(`fill:${HOME}`),
          fakeCreep(`haul:src:0->spawn:${HOME}`)
        ]
      }
    },
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes,
    sourceNodes,
    relayNodes,
    mineralNode,
    terminalNode,
    labNode,
    banks,
    openSites: [],
    sitesById: {},
    built,
    hasStorage: rcl >= 4,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

const energyTaken = (score: { takes?: Flow[] }): number =>
  (score.takes ?? []).reduce((sum, f) => (f.good === "energy" ? sum + f.rate : sum), 0);

const oneHireScore = (hire: Op): Score =>
  hire.score.gives[0]?.rate === 1
    ? (hire.score as Score)
    : (typeOf(hire.kind).score({ ...hire.inputs, count: 1 } as never) as Score);

function hireTraits(op: Op): { domain: string; dutyCycle?: boolean } | undefined {
  const target = targetKindOf(op);
  return target !== undefined ? typeOf(target).traits : undefined;
}

function mineralExtracted(ops: Op[]): number {
  return ops.reduce((sum, o) => {
    const { domain, boundary } = typeOf(o.kind).traits;
    if (domain !== "mineral" || !boundary) return sum;
    if ((o.score.takes ?? []).some(f => f.good === "mineral" || f.good === "credits")) return sum;
    return sum + rateOf(o.score, "mineral");
  }, 0);
}

function oreNet(settled: OpPlan, mineral: Imagined["mineral"]): number {
  const rate = mineralExtracted(settled.ops);
  const crewEt = settled.ops.reduce((n, o) => (hireTraits(o)?.domain === "mineral" ? n + energyTaken(o.score) : n), 0);
  if (!mineral || rate <= 0) return 0;
  const digs = mineral.amount / rate;
  const share = digs / (digs + MINERAL_REGEN_TIME);
  return share * (rate * usualWorth(mineral.type) - crewEt);
}

const isRegularBody = (target: OpKind): boolean => {
  const { domain, dutyCycle } = typeOf(target).traits;
  return domain !== "upgrade" && domain !== "mineral" && !dutyCycle;
};

export function evaluatePlan(
  settled: OpPlan,
  room: Imagined,
  graph?: NodeGraph
): OpPlan & { net: number; sent: number; ore: number } {
  const hiresByTarget = new Map<string, Op>();
  for (const o of settled.ops) {
    if (targetKindOf(o) !== undefined) hiresByTarget.set(o.id.slice(o.id.indexOf(":") + 1), o);
  }
  const bodies = settled.ops.reduce((n, o) => {
    const target = targetKindOf(o);
    return target !== undefined && isRegularBody(target) ? n + energyTaken(o.score) : n;
  }, 0);
  const dutyBodies = settled.ops.reduce((n, o) => {
    if (!typeOf(o.kind).traits.dutyCycle) return n;
    const hire = hiresByTarget.get(o.id);
    if (!hire) return n + o.score.energyEt;
    const dutyRate = scoreAt(o, [o.body]).gives[0]?.rate ?? 0;
    const oneHireEt = energyTaken(oneHireScore(hire));
    return n + (dutyRate > 0 ? oneHireEt / dutyRate : energyTaken(hire.score));
  }, 0);
  const ore = oreNet(settled, room.mineral);
  const bankIds = new Set((graph?.banks ?? []).map(b => b.id));
  const bankRooms = new Set((graph?.banks ?? []).map(b => b.room));
  const sent = settled.ops.reduce((n, o) => {
    const { domain, boundary } = typeOf(o.kind).traits;
    const gives = o.score.gives as Flow[];
    return (
      n +
      gives.reduce(
        (s, f) =>
          f.good === "energy" && (bankIds.has(f.at) || (domain === "logistics" && boundary && bankRooms.has(f.at)))
            ? s + f.rate
            : s,
        0
      )
    );
  }, 0);
  return { ...settled, net: settled.expectedMinedEt - bodies - dutyBodies + ore, sent, ore };
}

export function plan(room: Imagined): OpPlan & { net: number; sent: number; ore: number } {
  const before = gameHost.Game;
  gameHost.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }) }
  };
  let graph: NodeGraph;
  let settled: OpPlan;
  try {
    graph = imagine(room);
    const first = planRoom(graph);
    settled = planRoom(imagine(room), first);
  } finally {
    gameHost.Game = before;
  }
  return evaluatePlan(settled, room, graph);
}
