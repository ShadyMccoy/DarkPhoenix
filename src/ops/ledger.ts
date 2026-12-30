import type { Op, OpKind, OpOf } from "./contract";
import type { Good, Report } from "./flow";
import { scoreAt, typeOf } from "./kinds";
import { opsBodyCost, opsPartCount } from "./ops";
import type { OpsBodyShape } from "./types";

/** Planned columns integrate the score in force on each tick, so a replan never
 * rewrites what was already promised. A creep op is scored at its crew on station:
 * crew not yet there is its spawn op's shortfall, not the op's. A fed op is promised
 * no more than reached its supply place, less what the spawn and the ops ranked
 * above it took there: energy upstream never gave is upstream's shortfall. */
export interface LedgerRow {
  kind: OpKind;
  from?: string;
  fromGood?: Good;
  headline?: string;
  priority: number;
  /** Sums keyed "good@place"; the first promised key is the headline. */
  promised: Record<string, number>;
  gave: Record<string, number>;
  plannedEnergy: number;
  plannedCpu: number;
  wantedBodyTicks: number;
  bodyTicks: number;
  cpu: number;
  spentEnergy: number;
  spentParts: number;
  idleTicks: number;
  waitTicks: number;
  jamTicks: number;
  deliveries: number;
  deliveredTtlSum: number;
}

export interface RoomLedger {
  start: number;
  ticks: number;
  progress0: number;
  rcl0: number;
  plannedCp: number;
  rows: Record<string, LedgerRow>;
  stockFrom?: Record<string, number>;
  stockTo?: Record<string, number>;
}

export interface Variance {
  id: string;
  kind: OpKind;
  good: Good;
  at: string;
  planned: number;
  actual: number;
  ratio: number;
  /** Everything else the op promised or gave: a second product, or energy that landed elsewhere. */
  also: { good: Good; at: string; planned: number; actual: number }[];
  wantedBodies: number;
  bodies: number;
  plannedEnergy: number;
  spentEnergy: number;
  plannedCpu: number;
  cpu: number;
  idlePct: number;
  waitTicks: number;
  jamTicks: number;
  deliveredTtl?: number;
}

export function openLedger(tick: number, rcl: number, progress: number): RoomLedger {
  return { start: tick, ticks: 0, progress0: progress, rcl0: rcl, plannedCp: 0, rows: {} };
}

function row(ledger: RoomLedger, id: string, kind: OpKind): LedgerRow {
  return (
    ledger.rows[id] ??
    (ledger.rows[id] = {
      kind,
      priority: 0,
      promised: {},
      gave: {},
      plannedEnergy: 0,
      plannedCpu: 0,
      wantedBodyTicks: 0,
      bodyTicks: 0,
      cpu: 0,
      spentEnergy: 0,
      spentParts: 0,
      idleTicks: 0,
      waitTicks: 0,
      jamTicks: 0,
      deliveries: 0,
      deliveredTtlSum: 0
    })
  );
}

const key = (good: Good, at: string): string => `${good}@${at}`;
const stockKey = (raw: string): string => (raw.includes("@") ? raw : key("energy", raw));
const stockOf = (map: Record<string, number> | undefined, good: Good, place: string): number =>
  map?.[key(good, place)] ?? (good === "energy" ? map?.[place] : undefined) ?? 0;

function add(into: Record<string, number>, k: string, n: number): void {
  into[k] = (into[k] ?? 0) + n;
}

export function bookPlan(
  ledger: RoomLedger,
  ops: Op[],
  plannedCp: number,
  onStation: Map<string, OpsBodyShape[]>,
  stock: Record<string, number> = {}
): void {
  ledger.ticks += 1;
  ledger.plannedCp += plannedCp;
  const from = ledger.stockFrom ?? (ledger.stockFrom = {});
  const to = ledger.stockTo ?? (ledger.stockTo = {});
  for (const raw of Object.keys(stock)) {
    const k = stockKey(raw);
    if (from[k] === undefined) from[k] = stock[raw];
    to[k] = stock[raw];
  }
  for (const op of ops) {
    const r = row(ledger, op.id, op.kind);
    const supply = (op.inputs as { supply?: { good?: Good; at: string } }).supply;
    r.from = op.kind === "spawn" ? op.inputs.spawnNodeId : supply?.at;
    r.fromGood = op.kind === "spawn" ? "energy" : supply?.good;
    r.priority = op.priority;
    const isCreep = typeOf(op.kind).actor === "creep";
    const station = onStation.get(op.id) ?? [];
    const given = isCreep ? scoreAt(op, station) : op.score;
    if (given.gives[0] && !r.headline) r.headline = key(given.gives[0].good, given.gives[0].at);
    for (const f of given.gives) add(r.promised, key(f.good, f.at), f.rate);
    r.plannedEnergy += op.score.energyEt;
    const wanted = op.retiring ? station.length : op.target;
    r.plannedCpu += isCreep ? given.cpuPerBody * station.length : given.cpuPerBody * wanted;
    if (isCreep) r.wantedBodyTicks += wanted;
  }
}

export function bookRun(ledger: RoomLedger, op: Op, res: Report): void {
  const r = row(ledger, op.id, op.kind);
  for (const a of res.gave) if (a.amount > 0) add(r.gave, key(a.good, a.at), a.amount);
  r.cpu += res.cpu;
  r.bodyTicks += typeOf(op.kind).actor === "creep" ? 1 : 0;
  if (res.idle) r.idleTicks += 1;
  if (res.wait) r.waitTicks += 1;
  if (res.jam) r.jamTicks += 1;
  if (res.deliveredTtl !== undefined) {
    r.deliveries += 1;
    r.deliveredTtlSum += res.deliveredTtl;
  }
}

export function bookSpawn(ledger: RoomLedger, op: OpOf<"spawn">): void {
  const r = row(ledger, op.id, op.kind);
  r.spentEnergy += opsBodyCost(op.inputs.body);
  r.spentParts += opsPartCount(op.inputs.body);
}

const DRAWN: Good[] = ["energy", "control", "progress", "upkeep"];

function drawn(r: LedgerRow, good: Good, place: string): number {
  return Object.entries(r.gave).reduce((n, [k, v]) => {
    const [g, at] = k.split("@") as [Good, string];
    if (good === "energy") return DRAWN.includes(g) && !(g === "energy" && at === place) ? n + v : n;
    return g === good && at !== place ? n + v : n;
  }, 0);
}

function leftFor(ledger: RoomLedger, rows: LedgerRow[], r: LedgerRow, good: Good, place: string): number | undefined {
  const k = key(good, place);
  const upstream = rows.filter(
    s => !(s.from === place && (s.fromGood ?? "energy") === good) && (s.promised[k] ?? 0) > 0
  );
  if (upstream.length === 0) return undefined;
  const reached = upstream.reduce((n, s) => n + (s.gave[k] ?? 0), 0);
  const ahead = rows
    .filter(s => s !== r && s.from === place && (s.fromGood ?? "energy") === good)
    .reduce(
      (n, s) => n + (s.kind === "spawn" ? s.spentEnergy : s.priority > r.priority ? drawn(s, good, place) : 0),
      0
    );
  const drawnDown = stockOf(ledger.stockFrom, good, place) - stockOf(ledger.stockTo, good, place);
  return Math.max(0, reached - ahead + drawnDown);
}

export function reconcile(ledger: RoomLedger): Variance[] {
  const t = Math.max(1, ledger.ticks);
  const all = Object.values(ledger.rows);
  const out: Variance[] = [];
  for (const [id, r] of Object.entries(ledger.rows)) {
    const keys = [...new Set([...Object.keys(r.promised), ...Object.keys(r.gave)])];
    if (keys.length === 0) continue;
    const headKey = r.headline && keys.includes(r.headline) ? r.headline : keys[0];
    const ordered = [headKey, ...keys.filter(k => k !== headKey)];
    const lines = ordered.map(k => {
      const [good, at] = k.split("@") as [Good, string];
      return { good, at, planned: (r.promised[k] ?? 0) / t, actual: (r.gave[k] ?? 0) / t };
    });
    const fedAt = r.kind === "spawn" ? undefined : r.from;
    const fedGood: Good = r.fromGood ?? "energy";
    const left =
      fedAt && lines[0] && !(lines[0].good === fedGood && lines[0].at === fedAt)
        ? leftFor(ledger, all, r, fedGood, fedAt)
        : undefined;
    if (left !== undefined) lines[0] = { ...lines[0], planned: Math.min(lines[0].planned, left / t) };
    const [head, ...also] = lines;
    const { planned, actual } = head;
    out.push({
      id,
      kind: r.kind,
      good: head.good,
      at: head.at,
      also,
      planned,
      actual,
      ratio: planned > 0 ? actual / planned : 0,
      wantedBodies: r.wantedBodyTicks / t,
      bodies: r.bodyTicks / t,
      plannedEnergy: r.plannedEnergy / t,
      spentEnergy: r.spentEnergy / t,
      plannedCpu: r.plannedCpu / t,
      cpu: r.cpu / t,
      idlePct: r.bodyTicks > 0 ? ((r.idleTicks + r.waitTicks + r.jamTicks) / r.bodyTicks) * 100 : 0,
      waitTicks: r.waitTicks,
      jamTicks: r.jamTicks,
      deliveredTtl: r.deliveries > 0 ? r.deliveredTtlSum / r.deliveries : undefined
    });
  }
  return out;
}

export function describeVariance(v: Variance): string {
  const tags = [
    v.jamTicks > 0 ? `jam=${v.jamTicks}` : "",
    v.waitTicks > 0 ? `wait=${v.waitTicks}` : "",
    v.jamTicks === 0 && v.waitTicks === 0 && v.idlePct >= 20 ? `idle=${v.idlePct.toFixed(0)}%` : ""
  ].filter(Boolean);
  return (
    `${v.id} ${v.actual.toFixed(2)}/${v.planned.toFixed(2)} ${v.good} (${v.ratio.toFixed(2)}x) ` +
    v.also.map(a => `+${a.actual.toFixed(2)}/${a.planned.toFixed(2)} ${a.good}@${a.at} `).join("") +
    `staff ${v.bodies.toFixed(1)}/${v.wantedBodies.toFixed(1)} ` +
    `body ${v.spentEnergy.toFixed(2)}/${v.plannedEnergy.toFixed(2)} e/t ` +
    `cpu ${v.cpu.toFixed(2)}/${v.plannedCpu.toFixed(2)}${tags.length ? ` ${tags.join(" ")}` : ""}`
  );
}
