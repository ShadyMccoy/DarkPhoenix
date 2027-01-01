import type { Good, Report } from "./flow";
import type { Op, OpKind, OpOf, Score } from "./contract";
import { opsBodyCost, opsPartCount } from "./ops";
import { scoreAt, typeOf } from "./kinds";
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

const EMPTY_STATION: OpsBodyShape[] = [];
const KEY_CACHE_MAX = 4096;
const OP_CACHE_SYM = Symbol("opCache");

let keyCacheSize = 0;
const keyCache = new Map<Good, Map<string, string>>();
const stockKeyCache = new Map<string, string>();
const creepKindCache = Object.create(null) as Partial<Record<OpKind, boolean>>;

interface CachedScore {
  bodies: number[] | null;
  b0w: number;
  b0c: number;
  b0m: number;
  b0cl: number;
  b0r: number;
  b0a: number;
  b0h: number;
  bodyCount: number;
  giveKey0: string | undefined;
  giveRate0: number;
  giveKeys: string[] | null;
  giveRates: number[] | null;
  cpuPerBody: number;
}

interface OpCache {
  score: Score;
  inputs: Op["inputs"];
  kind: OpKind;
  isCreep: boolean;
  giveGood0: Good | undefined;
  giveAt0: string | undefined;
  giveKey0: string | undefined;
  giveRate0: number;
  giveKeys: string[] | null;
  supplyFrom: string | undefined;
  supplyGood: Good | undefined;
  zero: CachedScore | null;
  last: CachedScore | null;
}

type OpWithCache = Op & { [OP_CACHE_SYM]?: OpCache };

const opCacheFallback = new WeakMap<Op, OpCache>();

function isCreepKind(kind: OpKind): boolean {
  let cached = creepKindCache[kind];
  if (cached === undefined) {
    cached = typeOf(kind).actor === "creep";
    creepKindCache[kind] = cached;
  }
  return cached;
}

function createRow(rows: Record<string, LedgerRow>, id: string, kind: OpKind): LedgerRow {
  const r: LedgerRow = {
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
  };
  rows[id] = r;
  return r;
}

function row(ledger: RoomLedger, id: string, kind: OpKind): LedgerRow {
  const rows = ledger.rows;
  let r = rows[id];
  if (r === undefined) {
    r = createRow(rows, id, kind);
  }
  return r;
}

function key(good: Good, at: string): string {
  let byAt = keyCache.get(good);
  if (byAt === undefined) {
    byAt = new Map();
    keyCache.set(good, byAt);
  }
  let cached = byAt.get(at);
  if (cached === undefined) {
    if (keyCacheSize >= KEY_CACHE_MAX) {
      keyCache.clear();
      keyCacheSize = 0;
      byAt = new Map();
      keyCache.set(good, byAt);
    }
    cached = `${good}@${at}`;
    byAt.set(at, cached);
    keyCacheSize += 1;
  }
  return cached;
}

function stockKey(raw: string): string {
  let cached = stockKeyCache.get(raw);
  if (cached === undefined) {
    if (stockKeyCache.size >= KEY_CACHE_MAX) stockKeyCache.clear();
    cached = raw.indexOf("@") !== -1 ? raw : key("energy", raw);
    stockKeyCache.set(raw, cached);
  }
  return cached;
}

const stockOf = (map: Record<string, number> | undefined, good: Good, place: string): number =>
  map?.[key(good, place)] ?? (good === "energy" ? map?.[place] : undefined) ?? 0;

function getOpCache(op: Op): OpCache {
  const holder = op as OpWithCache;
  let entry = holder[OP_CACHE_SYM];
  if (entry === undefined) entry = opCacheFallback.get(op);
  if (entry === undefined || entry.score !== op.score || entry.inputs !== op.inputs || entry.kind !== op.kind) {
    const gives = op.score.gives;
    const len = gives.length;
    const giveGood0 = len > 0 ? gives[0].good : undefined;
    const giveAt0 = len > 0 ? gives[0].at : undefined;
    const giveKey0 = len > 0 ? key(gives[0].good, gives[0].at) : undefined;
    const giveRate0 = len > 0 ? gives[0].rate : 0;
    let giveKeys: string[] | null = null;
    if (len > 1) {
      giveKeys = new Array<string>(len);
      giveKeys[0] = giveKey0!;
      for (let i = 1; i < len; i++) giveKeys[i] = key(gives[i].good, gives[i].at);
    }
    const supply = (op.inputs as { supply?: { good?: Good; at: string } }).supply;
    entry = {
      score: op.score,
      inputs: op.inputs,
      kind: op.kind,
      isCreep: isCreepKind(op.kind),
      giveGood0,
      giveAt0,
      giveKey0,
      giveRate0,
      giveKeys,
      supplyFrom: op.kind === "spawn" ? op.inputs.spawnNodeId : supply?.at,
      supplyGood: op.kind === "spawn" ? "energy" : supply?.good,
      zero: null,
      last: null
    };
    if (Object.isExtensible(op)) {
      if (holder[OP_CACHE_SYM] !== undefined) {
        holder[OP_CACHE_SYM] = entry;
      } else {
        Object.defineProperty(op, OP_CACHE_SYM, { value: entry, writable: true });
      }
    } else {
      opCacheFallback.set(op, entry);
    }
  }
  return entry;
}

function snapshotBodies(station: OpsBodyShape[]): number[] {
  const n = station.length;
  const bodies = new Array<number>(n * 7);
  for (let i = 0; i < n; i++) {
    const b = station[i];
    const o = i * 7;
    bodies[o] = b.work;
    bodies[o + 1] = b.carry;
    bodies[o + 2] = b.move;
    bodies[o + 3] = b.claim ?? 0;
    bodies[o + 4] = b.ranged ?? 0;
    bodies[o + 5] = b.attack ?? 0;
    bodies[o + 6] = b.heal ?? 0;
  }
  return bodies;
}

function bodiesMatch(cached: number[], station: OpsBodyShape[]): boolean {
  const n = station.length;
  for (let i = 0; i < n; i++) {
    const b = station[i];
    const o = i * 7;
    if (
      b.work !== cached[o] ||
      b.carry !== cached[o + 1] ||
      b.move !== cached[o + 2] ||
      (b.claim ?? 0) !== cached[o + 3] ||
      (b.ranged ?? 0) !== cached[o + 4] ||
      (b.attack ?? 0) !== cached[o + 5] ||
      (b.heal ?? 0) !== cached[o + 6]
    ) {
      return false;
    }
  }
  return true;
}

function buildCachedScore(op: Op, entry: OpCache, station: OpsBodyShape[], bodyCount: number): CachedScore {
  const given = scoreAt(op, station);
  const gives = given.gives;
  const len = gives.length;
  const sameAsBase = given === entry.score;
  let giveKey0: string | undefined;
  let giveRate0 = 0;
  let giveKeys: string[] | null = null;
  let giveRates: number[] | null = null;
  if (len > 0) {
    const firstKey = sameAsBase && entry.giveKey0 !== undefined ? entry.giveKey0 : key(gives[0].good, gives[0].at);
    giveKey0 = firstKey;
    giveRate0 = gives[0].rate;
    if (len > 1) {
      const reuseKeys = sameAsBase && entry.giveKeys !== null;
      giveKeys = reuseKeys ? entry.giveKeys : new Array<string>(len);
      giveRates = new Array<number>(len);
      if (!reuseKeys) giveKeys![0] = firstKey;
      giveRates[0] = giveRate0;
      for (let i = 1; i < len; i++) {
        if (!reuseKeys) giveKeys![i] = key(gives[i].good, gives[i].at);
        giveRates[i] = gives[i].rate;
      }
    }
  }
  if (bodyCount === 1) {
    const b = station[0];
    return {
      bodies: null,
      b0w: b.work,
      b0c: b.carry,
      b0m: b.move,
      b0cl: b.claim ?? 0,
      b0r: b.ranged ?? 0,
      b0a: b.attack ?? 0,
      b0h: b.heal ?? 0,
      bodyCount,
      giveKey0,
      giveRate0,
      giveKeys,
      giveRates,
      cpuPerBody: given.cpuPerBody
    };
  }
  return {
    bodies: bodyCount > 1 ? snapshotBodies(station) : null,
    b0w: 0,
    b0c: 0,
    b0m: 0,
    b0cl: 0,
    b0r: 0,
    b0a: 0,
    b0h: 0,
    bodyCount,
    giveKey0,
    giveRate0,
    giveKeys,
    giveRates,
    cpuPerBody: given.cpuPerBody
  };
}

function getCachedScore(op: Op, entry: OpCache, station: OpsBodyShape[] | undefined, stationLen: number): CachedScore {
  if (stationLen === 0) {
    let cached = entry.zero;
    if (cached === null) {
      cached = buildCachedScore(op, entry, EMPTY_STATION, 0);
      entry.zero = cached;
    }
    return cached;
  }
  const last = entry.last;
  if (last !== null && last.bodyCount === stationLen) {
    if (stationLen === 1) {
      const b = station![0];
      if (
        b.work === last.b0w &&
        b.carry === last.b0c &&
        b.move === last.b0m &&
        (b.claim ?? 0) === last.b0cl &&
        (b.ranged ?? 0) === last.b0r &&
        (b.attack ?? 0) === last.b0a &&
        (b.heal ?? 0) === last.b0h
      ) {
        return last;
      }
    } else if (last.bodies !== null && bodiesMatch(last.bodies, station!)) {
      return last;
    }
  }
  const built = buildCachedScore(op, entry, station!, stationLen);
  entry.last = built;
  return built;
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
  for (const raw in stock) {
    if (!Object.prototype.hasOwnProperty.call(stock, raw)) continue;
    const k = stockKey(raw);
    const v = stock[raw];
    if (from[k] === undefined) from[k] = v;
    to[k] = v;
  }
  const rows = ledger.rows;
  const opsLen = ops.length;
  for (let i = 0; i < opsLen; i++) {
    const op = ops[i];
    const id = op.id;
    let r = rows[id];
    if (r === undefined) r = createRow(rows, id, op.kind);
    const entry = getOpCache(op);
    r.from = entry.supplyFrom;
    r.fromGood = entry.supplyGood;
    r.priority = op.priority;
    const station = onStation.get(id);
    const stationLen = station === undefined ? 0 : station.length;
    const wanted = op.retiring ? stationLen : op.target;
    const score = entry.score;
    if (entry.isCreep) {
      const given = getCachedScore(op, entry, station, stationLen);
      const gk0 = given.giveKey0;
      if (gk0 !== undefined) {
        if (!r.headline) r.headline = gk0;
        const promised = r.promised;
        const gKeys = given.giveKeys;
        if (gKeys === null) {
          const prev = promised[gk0];
          const rate = given.giveRate0;
          promised[gk0] = prev === undefined ? rate : prev + rate;
        } else {
          const gRates = given.giveRates!;
          for (let j = 0; j < gKeys.length; j++) {
            const gk = gKeys[j];
            const prev = promised[gk];
            const rate = gRates[j];
            promised[gk] = prev === undefined ? rate : prev + rate;
          }
        }
      }
      r.plannedEnergy += score.energyEt;
      r.plannedCpu += given.cpuPerBody * stationLen;
      r.wantedBodyTicks += wanted;
    } else {
      const gk0 = entry.giveKey0;
      if (gk0 !== undefined) {
        if (!r.headline) r.headline = gk0;
        const promised = r.promised;
        const gKeys = entry.giveKeys;
        if (gKeys === null) {
          const prev = promised[gk0];
          const rate = entry.giveRate0;
          promised[gk0] = prev === undefined ? rate : prev + rate;
        } else {
          const gives = score.gives;
          for (let j = 0; j < gKeys.length; j++) {
            const gk = gKeys[j];
            const prev = promised[gk];
            const rate = gives[j].rate;
            promised[gk] = prev === undefined ? rate : prev + rate;
          }
        }
      }
      r.plannedEnergy += score.energyEt;
      r.plannedCpu += score.cpuPerBody * wanted;
    }
  }
}

export function bookRun(ledger: RoomLedger, op: Op, res: Report): void {
  const rows = ledger.rows;
  const id = op.id;
  let r = rows[id];
  if (r === undefined) r = createRow(rows, id, op.kind);
  const gave = res.gave;
  const len = gave.length;
  let entry: OpCache | undefined;
  if (len > 0) {
    const rGave = r.gave;
    for (let i = 0; i < len; i++) {
      const a = gave[i];
      const amount = a.amount;
      if (amount > 0) {
        if (entry === undefined) entry = getOpCache(op);
        const k =
          entry.giveKey0 !== undefined && a.good === entry.giveGood0 && a.at === entry.giveAt0
            ? entry.giveKey0
            : key(a.good, a.at);
        const prev = rGave[k];
        rGave[k] = prev === undefined ? amount : prev + amount;
      }
    }
  }
  r.cpu += res.cpu;
  if (entry !== undefined ? entry.isCreep : isCreepKind(op.kind)) r.bodyTicks += 1;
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

const LINK_KEEP = 0.97;

function drawnOtherAt(rows: LedgerRow[], place: string, skip: Set<LedgerRow>): number {
  let sum = 0;
  for (const s of rows) {
    if (skip.has(s) || s.from !== place || (s.fromGood ?? "energy") !== "energy") continue;
    sum += s.kind === "spawn" ? s.spentEnergy : drawn(s, "energy", place);
  }
  return sum;
}

function tellerCap(ledger: RoomLedger, rows: LedgerRow[], teller: LedgerRow, place: string): number | undefined {
  const k = key("energy", place);
  let hasLink = false;
  let inGave = 0;
  let grossOut = 0;
  const outLinks = new Set<LedgerRow>();
  for (const s of rows) {
    if (s.kind !== "link") continue;
    if (s.from !== place && (s.promised[k] ?? 0) > 0) {
      hasLink = true;
      inGave += s.gave[k] ?? 0;
    } else if (s.from === place && (s.fromGood ?? "energy") === "energy") {
      let outPromised = 0;
      for (const ok of Object.keys(s.promised)) {
        const [g, at] = ok.split("@") as [Good, string];
        if (g === "energy" && at !== place) outPromised += s.promised[ok] ?? 0;
      }
      if (outPromised <= 0) continue;
      hasLink = true;
      outLinks.add(s);
      grossOut += outPromised / LINK_KEEP;
    }
  }
  if (!hasLink) return undefined;
  let outCap = grossOut;
  if (grossOut > 0) {
    const upstream = rows.filter(
      s => !(s.from === place && (s.fromGood ?? "energy") === "energy") && (s.promised[k] ?? 0) > 0
    );
    if (upstream.length > 0) {
      const reached = upstream.reduce((n, s) => n + (s.gave[k] ?? 0), 0);
      const skip = new Set<LedgerRow>(outLinks);
      skip.add(teller);
      const other = drawnOtherAt(rows, place, skip);
      const drawnDown = stockOf(ledger.stockFrom, "energy", place) - stockOf(ledger.stockTo, "energy", place);
      outCap = Math.min(grossOut, Math.max(0, reached - other + drawnDown));
    }
  }
  return inGave + outCap;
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
    const isSelfEnergyHaul =
      r.kind === "haul" &&
      fedAt !== undefined &&
      fedGood === "energy" &&
      lines[0] !== undefined &&
      lines[0].good === "energy" &&
      lines[0].at === fedAt;
    const left = isSelfEnergyHaul
      ? tellerCap(ledger, all, r, fedAt)
      : fedAt && lines[0] && !(lines[0].good === fedGood && lines[0].at === fedAt)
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

export interface RoomCrewShortfall {
  room: string;
  shortfall: number;
  ops: number;
  worstOp: string;
  worstShortfall: number;
}

export function crewShortfalls(byRoom: Record<string, Variance[]> | undefined, limit = 5): RoomCrewShortfall[] {
  if (!byRoom || limit <= 0) return [];
  const out: RoomCrewShortfall[] = [];
  for (const room of Object.keys(byRoom)) {
    const rows = byRoom[room];
    if (!rows) continue;
    let shortfall = 0;
    let ops = 0;
    let worstOp = "";
    let worstShortfall = 0;
    for (const v of rows) {
      if (v.good !== "crew") continue;
      const gap = v.planned - v.actual;
      if (gap <= 0) continue;
      shortfall += gap;
      ops += 1;
      if (gap > worstShortfall) {
        worstShortfall = gap;
        worstOp = v.id;
      }
    }
    if (shortfall > 0) out.push({ room, shortfall, ops, worstOp, worstShortfall });
  }
  out.sort((a, b) => b.shortfall - a.shortfall || a.room.localeCompare(b.room));
  return out.slice(0, limit);
}

export function describeCrewShortfalls(byRoom: Record<string, Variance[]> | undefined, limit = 5): string | undefined {
  const worst = crewShortfalls(byRoom, limit);
  if (worst.length === 0) return undefined;
  return (
    `[CREW] ` +
    worst
      .map(
        r => `${r.room} -${r.shortfall.toFixed(2)} (${r.ops} ops, worst ${r.worstOp} -${r.worstShortfall.toFixed(2)})`
      )
      .join(" | ")
  );
}
