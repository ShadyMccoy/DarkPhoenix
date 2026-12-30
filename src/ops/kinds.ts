import { Crew, Hire, Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score, Yields } from "./contract";
import { Report, amount } from "./flow";
import {
  runFilling,
  runHauling,
  runHubKeeper,
  runSourceMining,
  runTeller,
  scoreHaul,
  scoreMine,
  scoreRoadHaul
} from "./ops";
import { PLAN_INTERVAL, crewed, haulPath } from "./defs/shared";
import { bidOp } from "./defs/bid";
import { breachOp } from "./defs/breach";
import { buildOp } from "./defs/build";
import { claimOp } from "./defs/claim";
import { clearCoreOp } from "./defs/clearCore";
import { crossOp } from "./defs/cross";
import { guardOp } from "./defs/guard";
import { haulMineralOp } from "./defs/haulMineral";
import { huntOp, scoreHunt } from "./defs/hunt";
import { linkOp } from "./defs/link";
import { minHaulOp } from "./defs/minHaul";
import { mineMineralOp } from "./defs/mineMineral";
import { reactOp } from "./defs/react";
import { repairOp } from "./defs/repair";
import { reserveOp } from "./defs/reserve";
import { scoutOp } from "./defs/scout";
import { sellOp } from "./defs/sell";
import { sendOp } from "./defs/send";
import { spawnOp } from "./defs/spawn";
import { towerOp } from "./defs/tower";
import { unclaimOp } from "./defs/unclaim";
import { upgradeOp } from "./defs/upgrade";
import { workOp } from "./defs/work";
import type { NodeGraph, OpsBodyShape } from "./types";
import { loadedTripTicks } from "../primitives";

export { PLAN_INTERVAL };

const NO_BODY: OpsBodyShape = { work: 0, carry: 0, move: 0 };

export const OP_TYPES: OpTypes = {
  spawn: spawnOp,
  mine: {
    actor: "creep",
    traits: { domain: "energy", boundary: true },
    station: i => i.sourceNodeId,
    id: i => `mine:${i.sourceNodeId}`,
    score: i =>
      crewed(
        "energy",
        i.handTo ?? i.sourceNodeId,
        i.crew,
        ttl => scoreMine(i.crew.body, ttl, i.sourceRate),
        i.sourceRate
      ),
    run: ({ graph }, i, creep) => {
      const source = graph.nodes[i.sourceNodeId];
      const crew = graph.rooms[graph.roomName].creeps.filter(c => !c.spawning);
      return source ? runSourceMining(source, creep, crew, graph.spawnNode?.refills, i.handTo) : null;
    }
  },
  haul: {
    actor: "creep",
    traits: { domain: "logistics" },
    station: i => i.supply.at,
    id: i => `haul:${haulPath(i)}`,
    score: i =>
      crewed(
        "energy",
        i.toNodeId,
        i.crew,
        ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep, false, 0)
  },
  roadHaul: {
    actor: "creep",
    traits: { domain: "logistics" },
    station: i => i.supply.at,
    id: i => `roadHaul:${haulPath(i)}`,
    score: i =>
      crewed(
        "energy",
        i.toNodeId,
        i.crew,
        ttl => scoreRoadHaul(i.crew.body, i.dist, ttl, i.supply.rate, true, i.tiles, i.swampTiles ?? 0, i.crew.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph }, i, creep) => haulRun(graph, i, creep, true, i.tiles)
  },
  link: linkOp,
  upgrade: upgradeOp,
  work: workOp,
  build: buildOp,
  repair: repairOp,
  reserve: reserveOp,
  fill: {
    actor: "creep",
    traits: { domain: "logistics" },
    station: i => i.supply.at,
    id: i => `fill:${i.supply.at}`,
    score: i =>
      crewed(
        "energy",
        i.supply.at,
        i.crew,
        ttl => scoreHaul(i.crew.body, i.dist, ttl, i.supply.rate),
        i.supply.rate,
        i.supply
      ),
    run: ({ graph, sacs }, i, creep) => {
      const hub = graph.nodes[i.supply.at];
      if (!hub) return null;
      const crew = graph.rooms[graph.roomName].creeps
        .filter(c => !c.spawning && c.memory.job === creep.memory.job)
        .sort((a, b) => a.name.localeCompare(b.name));
      const slot = Math.max(
        0,
        crew.findIndex(c => c.id === creep.id)
      );
      const peers = crew
        .map((c, idx) => ({ c, idx }))
        .filter(p => p.c.id !== creep.id)
        .map(({ c, idx }) => ({
          x: c.pos.x,
          y: c.pos.y,
          energy: c.store[RESOURCE_ENERGY],
          slot: idx,
          toSpawn: Boolean(c.memory.toSpawn),
          loading: !c.memory.d,
          hasRoom: c.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        }));
      return runFilling(hub, sacs, graph.obstaclePositions, creep, slot, peers);
    }
  },
  mineMineral: mineMineralOp,
  haulMineral: haulMineralOp,
  minHaul: minHaulOp,
  react: reactOp,
  sell: sellOp,
  bid: bidOp,
  send: sendOp,
  claim: claimOp,
  unclaim: unclaimOp,
  scout: scoutOp,
  cross: crossOp,
  guard: guardOp,
  clearCore: clearCoreOp,
  breach: breachOp,
  hunt: huntOp,
  tower: towerOp
};

function haulRun(
  graph: NodeGraph,
  i: { supply: { at: string }; toNodeId: string; dist: number; leave?: number },
  creep: Creep,
  roaded: boolean,
  tiles: number
): Report<"energy"> | null {
  const from = graph.nodes[i.supply.at];
  const to = graph.nodes[i.toNodeId];
  if (!from || !to) return null;
  if (from.id === to.id && from.kind === "spawn" && from.link) {
    const ctrl = graph.controllerNode ?? undefined;
    return creep.getActiveBodyparts(MOVE) === 0 ? runTeller(from, ctrl, creep) : runHubKeeper(from, ctrl, creep);
  }
  const steps = roaded && tiles > 0 ? tiles : Math.max(1, i.dist - 1);
  const work = creep.getActiveBodyparts(WORK);
  const carry = creep.getActiveBodyparts(CARRY);
  const move = creep.getActiveBodyparts(MOVE);
  const wait = move > 0 && creep.fatigue > 0 ? Math.ceil(creep.fatigue / (2 * move)) : 0;
  const loadedTicks = loadedTripTicks(work, carry, move, steps, roaded);
  const emptyPace = move <= 0 ? 1 : Math.max(1, Math.ceil(work / (move * (roaded ? 2 : 1))));
  const emptySteps = roaded && work * 5 <= move ? Math.max(1, Math.min(steps, i.dist - 1)) : steps;
  const tripTicks = wait + loadedTicks;
  const roundTripTicks = wait + emptySteps * emptyPace + loadedTicks;
  return runHauling(from, to, creep, tripTicks, roundTripTicks, i.leave ?? 0);
}

export function typeOf<K extends OpKind>(kind: K): OpType<K> {
  return OP_TYPES[kind] as unknown as OpType<K>;
}

export function kindOfId(id: string): OpKind | undefined {
  const idx = id.indexOf(":");
  if (idx <= 0) return undefined;
  const kind = id.slice(0, idx);
  return Object.prototype.hasOwnProperty.call(OP_TYPES, kind) ? (kind as OpKind) : undefined;
}

export function targetKindOf(op: Op): OpKind | undefined {
  return op.kind === "spawn" ? kindOfId(op.inputs.forId) : undefined;
}

/** The one way an op executes. `creep` is absent for structure ops. */
export function runOp(op: Op, ctx: RunContext, creep?: Creep): Report<Yields[OpKind]> | null {
  const type = typeOf(op.kind);
  if (type.actor === "structure") return type.run(ctx, op.inputs);
  return creep ? type.run(ctx, op.inputs, creep) : null;
}

export function prepareOp(op: Op, ctx: RunContext): void {
  typeOf(op.kind).prepare?.(ctx, op.inputs);
}

export function makeOp<K extends OpKind>(
  kind: K,
  room: string,
  inputs: Inputs[K],
  order: { priority: number; replaceLead: number | ((score: Score) => number); heartbeat?: boolean }
): OpOf<K> {
  const type = typeOf(kind);
  const score: Score = type.score(inputs);
  const hands = (inputs as { crew?: Crew }).crew;
  return {
    id: type.id(inputs, room),
    kind,
    room,
    inputs,
    score,
    body: hands?.body ?? NO_BODY,
    target: hands?.rate ?? 1,
    priority: order.priority,
    replaceLead: typeof order.replaceLead === "number" ? order.replaceLead : order.replaceLead(score),
    ...(order.heartbeat === undefined ? {} : { heartbeat: order.heartbeat })
  } as unknown as OpOf<K>;
}

const sameBody = (a: OpsBodyShape, b: OpsBodyShape): boolean =>
  a.work === b.work &&
  a.carry === b.carry &&
  a.move === b.move &&
  (a.claim ?? 0) === (b.claim ?? 0) &&
  (a.ranged ?? 0) === (b.ranged ?? 0) &&
  (a.attack ?? 0) === (b.attack ?? 0) &&
  (a.heal ?? 0) === (b.heal ?? 0);

function flowCap(op: Op): number | undefined {
  switch (op.kind) {
    case "mine":
      return op.inputs.sourceRate;
    case "haul":
    case "roadHaul":
    case "upgrade":
    case "build":
    case "fill":
    case "haulMineral":
      return op.inputs.supply.rate;
    case "mineMineral":
      return op.inputs.mineralRate;
    case "react":
      return op.inputs.rate;
    case "hunt":
      return scoreHunt(op.inputs.lairs).outputEt;
    default:
      return undefined;
  }
}

/** The op's score at the bodies on station, each counted as the share of a design body its own body yields. */
export function scoreAt(op: Op, onStation: OpsBodyShape[]): Score {
  const hands = (op.inputs as { crew?: Crew }).crew;
  if (!hands) return op.score as Score;
  if (onStation.length === hands.rate && onStation.every(b => sameBody(b, hands.body))) return op.score as Score;
  const base = op.score as Score;
  const baseTakes = base.takes ?? [];
  if (onStation.length === 0) {
    return {
      gives: base.gives.map(f => ({ ...f, rate: 0 })) as Score["gives"],
      takes: baseTakes.map(f => ({ ...f, rate: 0 })),
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0
    };
  }
  const at = (crew: Crew): Score => typeOf(op.kind).score({ ...op.inputs, crew } as never) as Score;
  const sums = base.gives.map(() => 0);
  const takesSums = baseTakes.map(() => 0);
  let energyEt = 0;
  let spawnPartsEt = 0;
  let cpuTotal = 0;
  for (const body of onStation) {
    const one = at({ ...hands, body, rate: 1 });
    for (let i = 0; i < sums.length; i++) sums[i] += one.gives[i]?.rate ?? 0;
    const oneTakes = one.takes ?? [];
    for (let i = 0; i < takesSums.length; i++) takesSums[i] += oneTakes[i]?.rate ?? 0;
    energyEt += one.energyEt;
    spawnPartsEt += one.spawnPartsEt;
    cpuTotal += one.cpuPerBody;
  }
  const cap = flowCap(op);
  const gives = base.gives.map((f, i) => ({
    ...f,
    rate: i === 0 && cap !== undefined ? Math.min(cap, sums[i]) : sums[i]
  })) as Score["gives"];
  const takes = baseTakes.map((f, i) => ({
    ...f,
    rate: f.good !== "crew" && cap !== undefined ? Math.min(cap, takesSums[i]) : takesSums[i]
  }));
  return {
    gives,
    takes,
    energyEt,
    spawnPartsEt,
    cpuPerBody: cpuTotal / onStation.length
  };
}

/** Kinds that take no crew. */
export const BODILESS = (Object.keys(OP_TYPES) as OpKind[]).filter(kind => OP_TYPES[kind].actor === "structure");

export type CrewedKind = Exclude<OpKind, "spawn" | "link" | "sell" | "bid" | "send" | "unclaim" | "tower">;

/** A creep op and the spawn op that crews it. There is no way to order one alone. */
export function makeCrewedOp<K extends CrewedKind>(
  kind: K,
  room: string,
  ordered: Omit<Inputs[K], "crew"> & Hire,
  order: Parameters<typeof makeOp>[3]
): [OpOf<"spawn">, OpOf<K>] {
  const { spawnNodeId, body, count, walk, posts, ...rest } = ordered;
  const type = typeOf(kind);
  if (type.actor !== "creep") throw new Error(`${kind} takes no crew`);
  const partial = rest as unknown as Inputs[K];
  const hire = makeOp(
    "spawn",
    room,
    {
      spawnNodeId,
      body,
      count,
      walk,
      ...(posts ? { posts } : {}),
      at: type.station(partial),
      forId: type.id(partial, room)
    },
    { priority: order.priority, replaceLead: 0 }
  );
  const inputs = { ...partial, crew: hire.score.gives[0], ...(kind === "work" ? { spawnNodeId } : {}) };
  return [hire, makeOp(kind, room, inputs, order)];
}
