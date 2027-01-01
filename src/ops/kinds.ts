import { Crew, Hire, Inputs, Op, OpKind, OpOf, OpType, OpTypes, RunContext, Score, Yields } from "./contract";
import { boostMultFor, haulOp } from "./defs/haul";
import { huntOp, scoreHunt } from "./defs/hunt";
import type { OpsBodyShape } from "./types";
import { PLAN_INTERVAL } from "./defs/shared";
import type { Report } from "./flow";
import { bidOp } from "./defs/bid";
import { breachOp } from "./defs/breach";
import { buildOp } from "./defs/build";
import { buyOp } from "./defs/buy";
import { claimOp } from "./defs/claim";
import { clearCoreOp } from "./defs/clearCore";
import { crossOp } from "./defs/cross";
import { fillOp } from "./defs/fill";
import { guardOp } from "./defs/guard";
import { haulMineralOp } from "./defs/haulMineral";
import { linkOp } from "./defs/link";
import { minHaulOp } from "./defs/minHaul";
import { mineMineralOp } from "./defs/mineMineral";
import { mineOp } from "./defs/mine";
import { offerOp } from "./defs/offer";
import { reactOp } from "./defs/react";
import { recycleOp } from "./defs/recycle";
import { repairOp } from "./defs/repair";
import { reserveOp } from "./defs/reserve";
import { roadHaulOp } from "./defs/roadHaul";
import { scavengeOp } from "./defs/scavenge";
import { scoutOp } from "./defs/scout";
import { sellOp } from "./defs/sell";
import { sendOp } from "./defs/send";
import { spawnOp } from "./defs/spawn";
import { towerOp } from "./defs/tower";
import { unclaimOp } from "./defs/unclaim";
import { upgradeOp } from "./defs/upgrade";
import { workOp } from "./defs/work";

export { PLAN_INTERVAL };

const NO_BODY: OpsBodyShape = { work: 0, carry: 0, move: 0 };

export const OP_TYPES: OpTypes = {
  spawn: spawnOp,
  mine: mineOp,
  haul: haulOp,
  roadHaul: roadHaulOp,
  link: linkOp,
  upgrade: upgradeOp,
  work: workOp,
  build: buildOp,
  repair: repairOp,
  reserve: reserveOp,
  fill: fillOp,
  scavenge: scavengeOp,
  mineMineral: mineMineralOp,
  haulMineral: haulMineralOp,
  minHaul: minHaulOp,
  react: reactOp,
  sell: sellOp,
  buy: buyOp,
  bid: bidOp,
  offer: offerOp,
  send: sendOp,
  claim: claimOp,
  unclaim: unclaimOp,
  scout: scoutOp,
  cross: crossOp,
  guard: guardOp,
  clearCore: clearCoreOp,
  breach: breachOp,
  hunt: huntOp,
  tower: towerOp,
  recycle: recycleOp
};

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
    case "scavenge":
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
  const giveCap = op.kind === "build" ? op.inputs.supply.rate * boostMultFor("build", op.inputs.boost) : flowCap(op);
  const takeCap = flowCap(op);
  const gives = base.gives.map((f, i) => ({
    ...f,
    rate: i === 0 && giveCap !== undefined ? Math.min(giveCap, sums[i]) : sums[i]
  })) as Score["gives"];
  const takes = baseTakes.map((f, i) => ({
    ...f,
    rate: f.good !== "crew" && takeCap !== undefined ? Math.min(takeCap, takesSums[i]) : takesSums[i]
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

export type CrewedKind = Exclude<
  OpKind,
  "spawn" | "link" | "sell" | "buy" | "bid" | "offer" | "send" | "unclaim" | "tower" | "recycle"
>;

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
