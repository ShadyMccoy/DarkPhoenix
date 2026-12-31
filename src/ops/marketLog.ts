import { MIN_LOT, median } from "./worth";
import type { MarketLogState } from "./ambient";

/** Segment 90 stores the compact ring-buffer index; 91-99 hold newline-delimited JSON records. */
export const MARKET_META_SEGMENT = 90;
export const MARKET_DATA_START = 91;
export const MARKET_DATA_END = 99;
export const MARKET_SEGMENT_MAX_BYTES = 95_000;
export const MARKET_SNAP_INTERVAL = 100;

/** Core resources tracked in periodic top-of-book snapshots for replay and tuning. */
export const TRACKED_MARKET_RESOURCES: readonly string[] = [
  "energy",
  "H",
  "O",
  "U",
  "L",
  "K",
  "Z",
  "X",
  "G",
  "OH",
  "ZK",
  "UL",
  "GH",
  "GH2O",
  "XGH2O",
  "LH",
  "LH2O",
  "XLH2O"
];

export interface MarketSegmentMeta {
  v: 1;
  head: number;
  firstTick: number | null;
  lastTick: number | null;
  counts: { s: number; f: number; o: number };
  segs: Record<string, { minT: number; maxT: number; n: number; bytes: number }>;
}

export interface MarketLogRoomSummary {
  name: string;
  termEnergy: number;
  storEnergy: number;
  termFree: number;
  storFree: number;
}

/** Tuple: [bestBidP, bestBidRng, bestBidAmt, bidDepth, bestAskP, bestAskRng, bestAskAmt, askDepth, histAvg]. */
export type MarketBookRow = [
  number | null,
  number | null,
  number,
  number,
  number | null,
  number | null,
  number,
  number,
  number | null
];

export type MarketLogRecord =
  | {
      k: "s";
      t: number;
      c: number;
      h: string;
      b: Record<string, MarketBookRow>;
      m: [string, string, number, number, string][];
      w: Record<string, [number, number, number, number]>;
    }
  | {
      k: "f";
      t: number;
      d: "in" | "out";
      r: string;
      a: number;
      p: number;
      rm: string;
      rng: number | null;
    }
  | {
      k: "o";
      t: number;
      act: "new" | "chg" | "gone";
      ty: "b" | "s";
      r: string;
      p: number;
      rem: number;
      rm: string;
    };

export interface MarketLogDeps {
  tick: number;
  rawMemory: {
    segments: Record<number, string | undefined>;
    setActiveSegments: (ids: number[]) => void;
  };
  market: typeof Game.market;
  map?: { getRoomLinearDistance?: (a: string, b: string) => number };
  memory: { marketLog?: MarketLogState };
  rooms: MarketLogRoomSummary[];
  /** Skip heavy snapshot collection when CPU is already tight. */
  allowSnap: boolean;
}

interface OrderMemo {
  type: "b" | "s";
  resource: string;
  price: number;
  remaining: number;
  room: string;
}

let lastOrders: Record<string, OrderMemo> | null = null;
let pendingLines: MarketLogRecord[] = [];

/** Test helper: clears in-memory order diff cache and queued rotation lines. */
export function resetMarketLogCache(): void {
  lastOrders = null;
  pendingLines = [];
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const nextDataSeg = (seg: number): number => (seg >= MARKET_DATA_END ? MARKET_DATA_START : seg + 1);

function hasSeg(segments: Record<number, string | undefined>, id: number): boolean {
  return Object.prototype.hasOwnProperty.call(segments, id) && segments[id] !== undefined;
}

function emptyMeta(head: number): MarketSegmentMeta {
  return {
    v: 1,
    head,
    firstTick: null,
    lastTick: null,
    counts: { s: 0, f: 0, o: 0 },
    segs: {}
  };
}

function parseMeta(raw: string | undefined, head: number): MarketSegmentMeta {
  if (!raw) return emptyMeta(head);
  try {
    const parsed = JSON.parse(raw) as Partial<MarketSegmentMeta>;
    if (parsed && parsed.v === 1 && parsed.counts && parsed.segs) {
      return {
        v: 1,
        head: typeof parsed.head === "number" ? parsed.head : head,
        firstTick: parsed.firstTick ?? null,
        lastTick: parsed.lastTick ?? null,
        counts: {
          s: parsed.counts.s ?? 0,
          f: parsed.counts.f ?? 0,
          o: parsed.counts.o ?? 0
        },
        segs: parsed.segs
      };
    }
  } catch {
    // Corrupted metadata segment — start a fresh index rather than stalling logging.
  }
  return emptyMeta(head);
}

function ensureState(memory: { marketLog?: MarketLogState }, tick: number): MarketLogState {
  if (!memory.marketLog) {
    memory.marketLog = { head: MARKET_DATA_START, lastSnap: -MARKET_SNAP_INTERVAL, lastTxTick: tick - 1 };
  }
  const st = memory.marketLog;
  if (st.head < MARKET_DATA_START || st.head > MARKET_DATA_END) st.head = MARKET_DATA_START;
  return st;
}

/** Collects fill events from market incoming/outgoing transactions newer than `lastTxTick`. */
const TRACKED_MARKET_RESOURCE_SET = new Set(TRACKED_MARKET_RESOURCES);

export function collectMarketFills(
  market: typeof Game.market,
  rooms: readonly string[],
  lastTxTick: number,
  map?: MarketLogDeps["map"]
): { fills: MarketLogRecord[]; maxTxTick: number } {
  const incoming = market.incomingTransactions;
  const outgoing = market.outgoingTransactions;
  if ((!incoming || incoming.length === 0) && (!outgoing || outgoing.length === 0)) {
    return { fills: [], maxTxTick: lastTxTick };
  }
  const owned = new Set(rooms);
  const fills: MarketLogRecord[] = [];
  let maxTxTick = lastTxTick;
  const distFn = typeof map?.getRoomLinearDistance === "function" ? map.getRoomLinearDistance.bind(map) : null;

  if (incoming) {
    for (const tx of incoming) {
      if (!tx.order || tx.time <= lastTxTick || !owned.has(tx.to)) continue;
      if (tx.time > maxTxTick) maxTxTick = tx.time;
      fills.push({
        k: "f",
        t: tx.time,
        d: "in",
        r: tx.resourceType,
        a: tx.amount,
        p: r3(tx.order.price),
        rm: tx.from,
        rng: distFn ? distFn(tx.to, tx.from) : null
      });
    }
  }
  if (outgoing) {
    for (const tx of outgoing) {
      if (!tx.order || tx.time <= lastTxTick || !owned.has(tx.from)) continue;
      if (tx.time > maxTxTick) maxTxTick = tx.time;
      fills.push({
        k: "f",
        t: tx.time,
        d: "out",
        r: tx.resourceType,
        a: tx.amount,
        p: r3(tx.order.price),
        rm: tx.to,
        rng: distFn ? distFn(tx.from, tx.to) : null
      });
    }
  }
  return { fills, maxTxTick };
}

/** Compares `market.orders` against the previous tick's in-memory snapshot to capture creates/reprices/fills/closes. */
export function diffMyOrders(market: typeof Game.market, tick: number): MarketLogRecord[] {
  const current: Record<string, OrderMemo> = {};
  const events: MarketLogRecord[] = [];
  for (const order of Object.values(market.orders ?? {})) {
    const memo: OrderMemo = {
      type: order.type === ORDER_BUY ? "b" : "s",
      resource: order.resourceType,
      price: r3(order.price),
      remaining: order.remainingAmount,
      room: order.roomName ?? ""
    };
    current[order.id] = memo;
    if (lastOrders === null) continue;
    const prev = lastOrders[order.id];
    if (!prev) {
      events.push({
        k: "o",
        t: tick,
        act: "new",
        ty: memo.type,
        r: memo.resource,
        p: memo.price,
        rem: memo.remaining,
        rm: memo.room
      });
    } else if (prev.price !== memo.price || prev.remaining !== memo.remaining) {
      events.push({
        k: "o",
        t: tick,
        act: "chg",
        ty: memo.type,
        r: memo.resource,
        p: memo.price,
        rem: memo.remaining,
        rm: memo.room
      });
    }
  }
  if (lastOrders !== null) {
    for (const [id, prev] of Object.entries(lastOrders)) {
      if (!current[id]) {
        events.push({
          k: "o",
          t: tick,
          act: "gone",
          ty: prev.type,
          r: prev.resource,
          p: prev.price,
          rem: prev.remaining,
          rm: prev.room
        });
      }
    }
  }
  lastOrders = current;
  return events;
}

/** Builds a compact top-of-book snapshot across tracked resources plus our orders and room free space. */
export function buildMarketSnapshot(
  market: typeof Game.market,
  tick: number,
  rooms: readonly MarketLogRoomSummary[],
  map?: MarketLogDeps["map"]
): MarketLogRecord {
  const home = rooms[0]?.name ?? "";
  const mine = market.orders ?? {};
  const book: Record<string, MarketBookRow> = {};
  const dist = (roomName: string | undefined): number | null =>
    home && roomName && typeof map?.getRoomLinearDistance === "function"
      ? map.getRoomLinearDistance(home, roomName)
      : null;

  const byRes = new Map<string, Order[]>();
  for (const o of market.getAllOrders() ?? []) {
    if (!TRACKED_MARKET_RESOURCE_SET.has(o.resourceType) || mine[o.id] || !o.roomName || o.amount < MIN_LOT) continue;
    let list = byRes.get(o.resourceType);
    if (!list) {
      list = [];
      byRes.set(o.resourceType, list);
    }
    list.push(o);
  }

  for (const res of TRACKED_MARKET_RESOURCES) {
    const orders = byRes.get(res) ?? [];
    let bestBidP: number | null = null;
    let bestBidRng: number | null = null;
    let bestBidAmt = 0;
    let bidDepth = 0;
    let bestAskP: number | null = null;
    let bestAskRng: number | null = null;
    let bestAskAmt = 0;
    let askDepth = 0;

    for (const o of orders) {
      if (o.type === ORDER_BUY) {
        bidDepth += o.amount;
        if (bestBidP === null || o.price > bestBidP) {
          bestBidP = r3(o.price);
          bestBidRng = dist(o.roomName);
          bestBidAmt = o.amount;
        }
      } else if (o.type === ORDER_SELL) {
        askDepth += o.amount;
        if (bestAskP === null || o.price < bestAskP) {
          bestAskP = r3(o.price);
          bestAskRng = dist(o.roomName);
          bestAskAmt = o.amount;
        }
      }
    }

    const hist = market.getHistory ? market.getHistory(res as MarketResourceConstant) : [];
    const histList = (Array.isArray(hist) ? hist : Object.values(hist ?? {})) as { avgPrice: number }[];
    const histAvg = histList.length > 0 ? median(histList.map(d => d.avgPrice)) : null;
    if (bestBidP !== null || bestAskP !== null || histAvg !== null) {
      book[res] = [
        bestBidP,
        bestBidRng,
        bestBidAmt,
        bidDepth,
        bestAskP,
        bestAskRng,
        bestAskAmt,
        askDepth,
        histAvg !== null ? r3(histAvg) : null
      ];
    }
  }

  const myOrders: [string, string, number, number, string][] = Object.values(mine)
    .filter(o => o.active && o.remainingAmount > 0)
    .map(o => [o.type === ORDER_BUY ? "b" : "s", o.resourceType, r3(o.price), o.remainingAmount, o.roomName ?? ""]);

  const roomMap: Record<string, [number, number, number, number]> = {};
  for (const rm of rooms) {
    roomMap[rm.name] = [rm.termEnergy, rm.storEnergy, rm.termFree, rm.storFree];
  }

  return {
    k: "s",
    t: tick,
    c: Math.round(market.credits ?? 0),
    h: home,
    b: book,
    m: myOrders,
    w: roomMap
  };
}

/**
 * Advances the rolling RawMemory segment market logger (segments 90-99).
 * Safe to call every tick: keeps only ~60 bytes in Memory and waits cleanly until segments are loaded.
 */
export function recordMarketLog(deps: MarketLogDeps): number {
  const { tick, rawMemory, market, map, memory, rooms, allowSnap } = deps;
  if (rooms.length === 0) return 0;

  const state = ensureState(memory, tick);
  const hasTx =
    (market.incomingTransactions && market.incomingTransactions.length > 0) ||
    (market.outgoingTransactions && market.outgoingTransactions.length > 0);
  if (hasTx) {
    const { fills, maxTxTick } = collectMarketFills(
      market,
      rooms.map(r => r.name),
      state.lastTxTick,
      map
    );
    state.lastTxTick = maxTxTick;
    if (fills.length > 0) pendingLines.push(...fills);
  }
  const orderEvents = diffMyOrders(market, tick);
  if (orderEvents.length > 0) pendingLines.push(...orderEvents);

  if (allowSnap && tick - state.lastSnap >= MARKET_SNAP_INTERVAL) {
    pendingLines.push(buildMarketSnapshot(market, tick, rooms, map));
    state.lastSnap = tick;
  }

  // Keep memory footprint bounded even if segments stay unavailable in a test sandbox.
  if (pendingLines.length > 200) pendingLines = pendingLines.slice(-200);

  if (!hasSeg(rawMemory.segments, MARKET_META_SEGMENT) || !hasSeg(rawMemory.segments, state.head)) {
    rawMemory.setActiveSegments([MARKET_META_SEGMENT, state.head]);
    return 0;
  }

  if (pendingLines.length === 0 && !state.pendingClear) return 0;

  const meta = parseMeta(rawMemory.segments[MARKET_META_SEGMENT], state.head);
  let buf = state.pendingClear ? "" : rawMemory.segments[state.head] ?? "";
  if (state.pendingClear) {
    delete meta.segs[String(state.head)];
    state.pendingClear = false;
  }

  let written = 0;
  let rotate = false;
  while (pendingLines.length > 0) {
    const rec = pendingLines[0];
    const line = JSON.stringify(rec);
    const addedBytes = (buf.length > 0 ? 1 : 0) + line.length;
    if (buf.length > 0 && buf.length + addedBytes > MARKET_SEGMENT_MAX_BYTES) {
      rotate = true;
      break;
    }
    buf = buf.length > 0 ? `${buf}\n${line}` : line;
    pendingLines.shift();
    written++;

    meta.counts[rec.k]++;
    if (meta.firstTick === null || rec.t < meta.firstTick) meta.firstTick = rec.t;
    if (meta.lastTick === null || rec.t > meta.lastTick) meta.lastTick = rec.t;
    const key = String(state.head);
    const cur = meta.segs[key];
    meta.segs[key] = cur
      ? { minT: Math.min(cur.minT, rec.t), maxT: Math.max(cur.maxT, rec.t), n: cur.n + 1, bytes: buf.length }
      : { minT: rec.t, maxT: rec.t, n: 1, bytes: buf.length };
  }

  rawMemory.segments[state.head] = buf;
  if (rotate) {
    const next = nextDataSeg(state.head);
    state.head = next;
    state.pendingClear = true;
    meta.head = next;
    rawMemory.setActiveSegments([MARKET_META_SEGMENT, next]);
  }
  rawMemory.segments[MARKET_META_SEGMENT] = JSON.stringify(meta);
  return written;
}

/** Parses one or more raw JSONL data segment strings into typed records. */
export function parseMarketLogSegments(segments: Record<number | string, string | undefined>): MarketLogRecord[] {
  const records: MarketLogRecord[] = [];
  for (let id = MARKET_DATA_START; id <= MARKET_DATA_END; id++) {
    const raw = segments[id] ?? segments[String(id)];
    if (!raw) continue;
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        records.push(JSON.parse(trimmed) as MarketLogRecord);
      } catch {
        // Skip malformed tail line if any.
      }
    }
  }
  records.sort((a, b) => a.t - b.t);
  return records;
}
