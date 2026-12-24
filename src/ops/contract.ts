import type { Sac } from "./sacs";
import type { Flow, Good, Report } from "./flow";
import type { NodeGraph, OpsBodyShape } from "./types";

export interface Score<G extends Good = Good> {
  /** What the whole op delivers at full staffing. The first flow is its headline. */
  gives: [Flow<G>, ...Flow<G>[]];
  /** Energy spent on bodies, amortized e/t. */
  energyEt: number;
  spawnPartsEt: number;
  cpuPerBody: number;
  arrivalTtl?: number;
  deliveryTicks?: number;
}

interface Crew {
  spawnNodeId: string;
  body: OpsBodyShape;
  count: number;
  /** Spawn-to-post walk, paid out of the body's lifetime. */
  walk: number;
}

/** Energy is taken where \`supply\` lands, at no more than its rate. */
interface Fed extends Crew {
  supply: Flow<"energy">;
  dist: number;
}

interface Carry extends Fed {
  toNodeId: string;
}

export interface Inputs {
  mine: Crew & { sourceNodeId: string; sourceRate: number };
  haul: Carry;
  roadHaul: Carry & { tiles: number };
  link: { supply: Flow<"energy">; toNodeId: string; range: number };
  upgrade: Fed & { controllerNodeId: string; eachCap: number };
  work: Crew & { sourceNodeId: string; controllerNodeId: string; dist: number; feedSpawn: boolean };
  build: Fed & { siteId: string };
  repair: Fed;
  reserve: Crew & { controllerNodeId: string; sources: number };
  fill: Fed;
}

export type OpKind = keyof Inputs;

/** The goods each kind hands on: a runner that reports any other does not compile. */
export interface Yields {
  mine: "energy";
  haul: "energy";
  roadHaul: "energy";
  link: "energy";
  upgrade: "control";
  work: "energy" | "control";
  build: "progress";
  repair: "upkeep";
  reserve: "claim";
  fill: "energy";
}

declare const scored: unique symbol;

export interface OpOf<K extends OpKind> {
  /** Only makeOp can produce this, so no op exists without its score. */
  readonly [scored]: true;
  readonly id: string;
  readonly kind: K;
  readonly room: string;
  readonly inputs: Readonly<Inputs[K]>;
  readonly score: Readonly<Score<Yields[K]>>;
  readonly body: OpsBodyShape;
  readonly target: number;
  priority: number;
  replaceLead: number;
  heartbeat?: boolean;
}

export type Op = { [K in OpKind]: OpOf<K> }[OpKind];

export interface RunContext {
  graph: NodeGraph;
  sacs: Sac[];
}

interface Common<K extends OpKind> {
  id(inputs: Inputs[K], room: string): string;
  score(inputs: Inputs[K]): Score<Yields[K]>;
}

export interface CreepOpType<K extends OpKind> extends Common<K> {
  actor: "creep";
  /** null when the world no longer holds what the inputs name. */
  run(ctx: RunContext, inputs: Inputs[K], creep: Creep): Report<Yields[K]> | null;
}

export interface StructureOpType<K extends OpKind> extends Common<K> {
  actor: "structure";
  run(ctx: RunContext, inputs: Inputs[K]): Report<Yields[K]> | null;
}

export type OpType<K extends OpKind> = CreepOpType<K> | StructureOpType<K>;

export type OpTypes = { [K in OpKind]: OpType<K> };
