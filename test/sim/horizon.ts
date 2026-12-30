import { SPAWN_RATE } from "../../src/primitives";
import { upgraderBody } from "../../src/sizing";
import { trips, veinOffers } from "../../src/ops/offers";
import { scoreSpawn, scoreUpgrade } from "../../src/ops/ops";
import { SPAWN_HEADROOM } from "../../src/ops/planner";
import { shipShare } from "../../src/ops/worth";

export const LEVEL_COST: Record<number, number> = { 2: 200, 3: 45000, 4: 135000, 5: 405000, 6: 1215000, 7: 3645000, 8: 10935000 };
const HAUL_BUDGET = 1800;
const TILES_PER_ROOM = 50;
const BASE_PARTS = 0.2;
const KEEPER_BUDGET = 5600;
const KEEPER_REFILL = 4000;
const KEEPER_WALK = 75;
const KILLER = { parts: 50, cost: 25 * 50 + 19 * 80 + 6 * 250 };
const KEEPER_CONTAINERS = 3 * 5000;
export const MAXED_UPGRADE = 15;
const KEEP = "keep:";

export interface RoomStart {
  name: string;
  level: number;
  spare: number;
  at: number;
  y?: number;
  terminal?: boolean;
  progress?: number;
  baseParts?: number;
  sheds?: { gain: number; parts: number }[];
}

export const apart = (a: RoomStart, b: RoomStart): number =>
  Math.max(Math.abs(a.at - b.at), Math.abs((a.y ?? 0) - (b.y ?? 0)));

export interface VirtualOp {
  id: string;
  room: string;
  cost: number;
  gain: number;
  level: number;
  grants?: "level" | "terminal";
  after?: string[];
  takes?: string;
  parts?: number;
  cpu?: number;
}

export interface Problem {
  rooms: RoomStart[];
  ops: VirtualOp[];
  horizon: number;
  transfers?: boolean;
  cpu?: number;
  lending?: boolean;
}

export interface Step {
  t: number;
  funds: Record<string, string>;
  finished: string[];
}

export interface Solution {
  earned: number;
  steps: Step[];
  expanded: number;
}

export const levelOps = (
  room: RoomStart,
  to: number,
  gain: Record<number, number> = {},
  parts: Record<number, number> = {}
): VirtualOp[] =>
  Array.from({ length: Math.max(0, to - room.level) }, (_, i) => {
    const level = room.level + i;
    return {
      id: `rcl${level + 1}@${room.name}`,
      room: room.name,
      cost: LEVEL_COST[level + 1] - (i === 0 ? room.progress ?? 0 : 0),
      gain: gain[level + 1] ?? 0,
      parts: parts[level + 1],
      level,
      grants: "level" as const,
      after: i === 0 ? [] : [`rcl${level}@${room.name}`]
    };
  });

export function sourceCrew(budget: number, dist: number, refill?: number) {
  const home = { name: "n", hub: "hub", controller: "ctrl", budget, spawns: 1 };
  const vein = { id: "v", room: "n", spots: 3, controller: "c", refill };
  const leg = { dist, steps: dist };
  const offers = veinOffers({ homes: [home], veins: [vein], legs: { hub: { v: leg }, v: { hub: leg } } }, home, vein, 1);
  return offers.sort((a, b) => b.hub - a.hub)[0] ?? null;
}

export function keeperOp(room: string, node: string, dist = KEEPER_WALK): VirtualOp {
  const source = sourceCrew(KEEPER_BUDGET, dist, KEEPER_REFILL);
  if (!source) throw new Error("no keeper crew");
  const guard = scoreSpawn({ work: 0, carry: 0, move: KILLER.parts, claim: 0 }, 0);
  const life = (guard.arrivalTtl as number) - dist;
  return {
    id: `${node}@${room}`,
    room,
    takes: node,
    level: 7,
    cost: KEEPER_CONTAINERS,
    gain: 3 * source.hub - KILLER.cost / life,
    parts: 3 * source.parts + KILLER.parts / life,
    cpu: 3 * source.cpu + 0.4
  };
}

const spawnsAt = (level: number): number => (level >= 8 ? 3 : level === 7 ? 2 : 1);

const BUDGET_AT: Record<number, number> = { 6: 2300, 7: 5600, 8: 12900 };

const upgradeCost = new Map<number, number>();

function upgradeParts(level: number): number {
  let parts = upgradeCost.get(level);
  if (parts === undefined) upgradeCost.set(level, (parts = priceUpgrade(level)));
  return parts;
}

function priceUpgrade(level: number): number {
  const body = upgraderBody(BUDGET_AT[level] ?? BUDGET_AT[6]);
  if (!body) throw new Error("no upgrader");
  const one = scoreUpgrade(body, 0, scoreSpawn(body, 0).arrivalTtl as number, Infinity);
  return one.consumes.spawnPartsEt / one.cpEt;
}

const shipCosts = new Map<number, number>();

function shipCost(rooms: number): number {
  let cost = shipCosts.get(rooms);
  if (cost === undefined) shipCosts.set(rooms, (cost = 1 + shipShare(rooms)));
  return cost;
}

const haulBest = new Map<string, { parts: number; net: number } | null>();

function bestHaul(sent: number, rooms: number): { parts: number; net: number } | null {
  const key = `${sent}:${rooms}`;
  let cached = haulBest.get(key);
  if (cached === undefined) {
    const leg = { dist: rooms * TILES_PER_ROOM, steps: rooms * TILES_PER_ROOM };
    const best = trips(HAUL_BUDGET, leg, sent, 0).sort((a, b) => b.lands + b.cost.hub - (a.lands + a.cost.hub))[0];
    cached = best ? { parts: best.cost.parts, net: best.lands + best.cost.hub } : null;
    haulBest.set(key, cached);
  }
  return cached;
}

export function transport(
  sent: number,
  rooms: number,
  terminals: boolean,
  freeParts = Infinity
): { used: number; lands: number } {
  if (rooms === 0) return { used: sent, lands: sent };
  if (terminals) return { used: sent, lands: sent / shipCost(rooms) };
  const best = bestHaul(sent, rooms);
  if (!best) return { used: 0, lands: 0 };
  const scale = Math.min(1, Math.max(0, freeParts) / best.parts);
  return { used: sent * scale, lands: Math.max(0, scale * best.net) };
}

interface State {
  t: number;
  earned: number;
  done: Set<string>;
  doneKey: number | string;
  progress: number[];
  from: State | null;
  step: Step | null;
  bound: number;
}

class Queue {
  private items: State[] = [];
  get size(): number {
    return this.items.length;
  }
  push(s: State): void {
    const a = this.items;
    let i = a.push(s) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (a[up].bound >= s.bound) break;
      a[i] = a[up];
      i = up;
    }
    a[i] = s;
  }
  pop(): State {
    const a = this.items;
    const top = a[0];
    const last = a.pop() as State;
    if (a.length === 0) return top;
    let i = 0;
    for (;;) {
      let kid = 2 * i + 1;
      if (kid >= a.length) break;
      if (kid + 1 < a.length && a[kid + 1].bound > a[kid].bound) kid++;
      if (a[kid].bound <= last.bound) break;
      a[i] = a[kid];
      i = kid;
    }
    a[i] = last;
    return top;
  }
}

export function rulesOf(problem: Problem) {
  const { rooms, ops, horizon } = problem;
  const index = new Map(ops.map((o, i) => [o.id, i]));
  const home = new Map(rooms.map(r => [r.name, r]));

  const levelOf = (room: string, done: Set<string>): number =>
    (home.get(room) as RoomStart).level + ops.filter(o => o.grants === "level" && o.room === room && done.has(o.id)).length;
  const hasTerminal = (room: string, done: Set<string>): boolean =>
    Boolean(home.get(room)?.terminal) || ops.some(o => o.grants === "terminal" && o.room === room && done.has(o.id));
  const spareOf = (room: RoomStart, done: Set<string>): number =>
    ops.reduce((n, o) => (o.room === room.name && done.has(o.id) ? n + o.gain : n), room.spare);
  const freeParts = (room: string, done: Set<string>): number =>
    ops.reduce(
      (n, o) => (o.room === room && done.has(o.id) ? n - (o.parts ?? 0) : n),
      spawnsAt(levelOf(room, done)) * SPAWN_RATE * SPAWN_HEADROOM - (home.get(room)?.baseParts ?? BASE_PARTS)
    );
  const fits = (held: Set<string>, op: VirtualOp): boolean => {
    const others = ops.filter(o => o !== op && held.has(o.id));
    if (op.takes && others.some(o => o.takes === op.takes)) return false;
    const parts = others.reduce((n, o) => (o.room === op.room ? n + (o.parts ?? 0) : n), op.parts ?? 0);
    const cpu = others.reduce((n, o) => n + (o.cpu ?? 0), op.cpu ?? 0);
    const spawns = spawnsAt(levelOf(op.room, new Set([...held, op.id])));
    const free = spawns * SPAWN_RATE * SPAWN_HEADROOM - (home.get(op.room)?.baseParts ?? BASE_PARTS);
    return (!op.parts || parts <= free) && (!op.cpu || cpu <= (problem.cpu ?? Infinity));
  };
  const isOpen = (done: Set<string>, o: VirtualOp): boolean =>
    !done.has(o.id) && levelOf(o.room, done) >= o.level && (o.after ?? []).every(id => done.has(id)) && fits(done, o);
  const open = (done: Set<string>): VirtualOp[] => ops.filter(o => isOpen(done, o));
  const baseIncome = rooms.reduce((n, r) => n + r.spare, 0);
  const takesBest = new Map<string, number>();
  let freeGain = 0;
  for (const o of ops) {
    if (o.gain <= 0) continue;
    if (o.takes) {
      const prev = takesBest.get(o.takes) ?? 0;
      if (o.gain > prev) takesBest.set(o.takes, o.gain);
    } else {
      freeGain += o.gain;
    }
  }
  let mostGain = baseIncome + freeGain;
  for (const g of takesBest.values()) mostGain += g;
  const ceiling = (s: { t: number; earned: number }): number => s.earned + mostGain * (horizon - s.t);
  const income = (done: Set<string>): number => rooms.reduce((n, r) => n + spareOf(r, done), 0);

  const takes = (room: string, done: Set<string>): number => roomFor(freeParts(room, done), levelOf(room, done));
  const lends = (from: RoomStart, to: RoomStart): number => {
    const body = upgraderBody(BUDGET_AT[6])!;
    const here = scoreSpawn(body, 0).arrivalTtl as number;
    return (scoreSpawn(body, apart(from, to) * TILES_PER_ROOM).arrivalTtl as number) / here;
  };
  return { index, home, levelOf, hasTerminal, spareOf, freeParts, takes, lends, fits, isOpen, open, ceiling, income };
}

export const roomFor = (parts: number, level: number): number => Math.max(0, parts) / upgradeParts(level);

export function search(problem: Problem, prune = true): Solution {
  const { rooms, ops, horizon, transfers = true } = problem;
  const { index, home, levelOf, hasTerminal, spareOf, freeParts, takes, fits, open, ceiling } = rulesOf(problem);
  const opCount = ops.length;
  const useMask = opCount <= 30;
  const keyOf = (done: Set<string>): number | string => {
    if (useMask) {
      let mask = 0;
      for (let i = 0; i < opCount; i++) if (done.has(ops[i].id)) mask |= 1 << i;
      return mask;
    }
    let key = "";
    for (let i = 0; i < opCount; i++) if (done.has(ops[i].id)) key += `${i},`;
    return key;
  };

  const undoneCache = new Map<number | string, number[]>();
  const undoneOf = (doneKey: number | string, done: Set<string>): number[] => {
    let cached = undoneCache.get(doneKey);
    if (!cached) {
      cached = [];
      for (let i = 0; i < opCount; i++) if (!done.has(ops[i].id)) cached.push(i);
      undoneCache.set(doneKey, cached);
    }
    return cached;
  };

  const seen = new Map<number | string, State[]>();
  const beaten = (s: State): boolean => {
    const held = seen.get(s.doneKey);
    if (!held) {
      seen.set(s.doneKey, [s]);
      return false;
    }
    const undone = undoneOf(s.doneKey, s.done);
    const uLen = undone.length;
    const st = s.t;
    const se = s.earned;
    const sp = s.progress;
    const maxT = st + 1e-6;
    const minT = st - 1e-6;
    const minEarned = se - 1e-6;
    const len = held.length;
    let i = 0;
    let removeFrom = -1;
    for (; i < len; i++) {
      const h = held[i];
      const ht = h.t;
      if (ht > maxT) break;
      if (removeFrom === -1 && ht >= minT) removeFrom = i;
      if (h.earned >= minEarned) {
        const hp = h.progress;
        let ok = true;
        for (let u = 0; u < uLen; u++) {
          const j = undone[u];
          if (hp[j] < sp[j] - 1e-6) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
      }
    }
    const start = removeFrom === -1 ? i : removeFrom;
    let w = start;
    let insertAt = -1;
    for (let k = start; k < len; k++) {
      const h = held[k];
      if (se >= h.earned - 1e-6) {
        const hp = h.progress;
        let covered = true;
        for (let u = 0; u < uLen; u++) {
          const j = undone[u];
          if (sp[j] < hp[j] - 1e-6) {
            covered = false;
            break;
          }
        }
        if (covered) continue;
      }
      if (insertAt === -1 && h.t > st) insertAt = w;
      held[w++] = h;
    }
    if (insertAt === -1) insertAt = w;
    held.length = w + 1;
    for (let k = w; k > insertAt; k--) held[k] = held[k - 1];
    held[insertAt] = s;
    return false;
  };

  const contests = (funds: Record<string, string>, id: string, done: Set<string>): boolean => {
    const held = new Set([...done, ...Object.values(funds), id]);
    return Object.values(funds)
      .concat(id)
      .some(f => f !== "" && !fits(held, ops[index.get(f) as number]));
  };

  interface DoneInfo {
    open: VirtualOp[];
    levels: Map<string, number>;
    terminals: Map<string, boolean>;
    spares: Map<string, number>;
    freeParts: Map<string, number>;
    takes: Map<string, number>;
    nextLevelOp: Map<string, VirtualOp | undefined>;
    assignments: Record<string, string>[];
  }

  const infoCache = new Map<number | string, DoneInfo>();
  const getDoneInfo = (doneKey: number | string, done: Set<string>): DoneInfo => {
    let info = infoCache.get(doneKey);
    if (info) return info;
    const targets = open(done);
    const levels = new Map<string, number>();
    const terminals = new Map<string, boolean>();
    const spares = new Map<string, number>();
    const freePartsMap = new Map<string, number>();
    const takesMap = new Map<string, number>();
    const nextLevelOp = new Map<string, VirtualOp | undefined>();
    for (const r of rooms) {
      levels.set(r.name, levelOf(r.name, done));
      terminals.set(r.name, hasTerminal(r.name, done));
      spares.set(r.name, spareOf(r, done));
      freePartsMap.set(r.name, freeParts(r.name, done));
      takesMap.set(r.name, takes(r.name, done));
      nextLevelOp.set(r.name, targets.find(o => o.room === r.name && o.grants === "level"));
    }
    const assignments = rooms
      .reduce<Record<string, string>[]>(
        (all, room) => {
          const choices = targets.filter(o => o.room === room.name || transfers);
          const options = choices.length > 0 ? ["", ...choices.map(o => o.id)] : [""];
          return all.reduce<Record<string, string>[]>(
            (out, a) =>
              out.concat(
                options.filter(id => !id || !contests(a, id, done)).map(id => (id ? { ...a, [room.name]: id } : a))
              ),
            []
          );
        },
        [{}]
      )
      .reduce<Record<string, string>[]>(
        (all, a) =>
          rooms
            .filter(r => levels.get(r.name)! >= 8 && a[r.name])
            .reduce((out, r) => out.concat(out.map(b => ({ ...b, [r.name]: KEEP + b[r.name] }))), [a])
            .concat(all),
        []
      );
    info = {
      open: targets,
      levels,
      terminals,
      spares,
      freeParts: freePartsMap,
      takes: takesMap,
      nextLevelOp,
      assignments
    };
    infoCache.set(doneKey, info);
    return info;
  };

  const advance = (s: State, info: DoneInfo, funds: Record<string, string>): State => {
    const rates = new Map<number, number>();
    const room = new Map<string, number>();
    const own15 = new Map<string, number>();
    const left = new Map<string, number>();
    for (const r of rooms) {
      own15.set(r.name, 0);
      left.set(r.name, info.spares.get(r.name)!);
    }
    const upgrade = (name: string): void => {
      const more = info.levels.get(name)! >= 8 ? Math.min(MAXED_UPGRADE - own15.get(name)!, left.get(name)!) : 0;
      own15.set(name, own15.get(name)! + more);
      left.set(name, left.get(name)! - more);
    };
    const cleanFunds: Record<string, string> = {};
    for (const [name, id] of Object.entries(funds)) {
      if (id.startsWith(KEEP)) {
        upgrade(name);
        const trimmed = id.slice(KEEP.length);
        if (trimmed !== "") cleanFunds[name] = trimmed;
      } else if (id !== "") {
        cleanFunds[name] = id;
      }
    }
    const space = (to: string): number => room.get(to) ?? info.takes.get(to)!;
    const give = (i: number, amount: number): void => {
      rates.set(i, (rates.get(i) ?? 0) + amount);
      room.set(ops[i].room, space(ops[i].room) - amount);
    };
    const own = (name: string): boolean => ops[index.get(cleanFunds[name]) as number].room === name;
    const names = Object.keys(cleanFunds).sort((a, b) => Number(own(b)) - Number(own(a)));
    for (const name of names) {
      const i = index.get(cleanFunds[name]) as number;
      const from = home.get(name) as RoomStart;
      const to = home.get(ops[i].room) as RoomStart;
      const spare = left.get(name)!;
      if (from === to) {
        const used = Math.min(spare, space(name));
        left.set(name, spare - used);
        give(i, used);
        continue;
      }
      const wired = info.terminals.get(from.name)! && info.terminals.get(to.name)!;
      const whole = transport(spare, apart(from, to), wired, info.freeParts.get(from.name)!);
      if (whole.lands <= 0) continue;
      const share = Math.min(1, space(to.name) / whole.lands);
      give(i, share * whole.lands);
      left.set(name, spare - share * whole.used);
      const next = info.nextLevelOp.get(name);
      if (next) {
        const used = Math.min(spare - share * whole.used, space(name));
        left.set(name, left.get(name)! - used);
        give(index.get(next.id) as number, used);
      }
    }
    for (const r of rooms) upgrade(r.name);
    let rate = 0;
    for (const v of rates.values()) rate += v;
    for (const v of own15.values()) rate += v;
    let dt = horizon - s.t;
    for (const [i, r] of rates) if (r > 0) dt = Math.min(dt, (ops[i].cost - s.progress[i]) / r);
    const progress = [...s.progress];
    let done = s.done;
    let doneKey = s.doneKey;
    const finished: string[] = [];
    for (const [i, r] of rates) {
      progress[i] += r * dt;
      if (progress[i] >= ops[i].cost - 1e-6) {
        if (done === s.done) done = new Set(s.done);
        done.add(ops[i].id);
        finished.push(ops[i].id);
        progress[i] = ops[i].cost;
        if (useMask) doneKey = (doneKey as number) | (1 << i);
      }
    }
    if (!useMask && finished.length > 0) doneKey = keyOf(done);
    const next = { t: s.t + dt, earned: s.earned + rate * dt, done, doneKey, progress };
    return { ...next, from: s, step: { t: s.t, funds: cleanFunds, finished }, bound: ceiling(next) };
  };

  const startDone = new Set<string>();
  const start: State = {
    t: 0,
    earned: 0,
    done: startDone,
    doneKey: useMask ? 0 : "",
    progress: ops.map(() => 0),
    from: null,
    step: null,
    bound: 0
  };
  start.bound = ceiling(start);
  const queue = new Queue();
  queue.push(start);
  let best = start;
  let bestEarned = -Infinity;
  let expanded = 0;
  while (queue.size > 0) {
    const s = queue.pop();
    if (prune && s.bound <= bestEarned * (1 + 1e-4)) break;
    expanded++;
    const info = getDoneInfo(s.doneKey, s.done);
    for (const funds of info.assignments) {
      const next = advance(s, info, funds);
      if (next.t >= horizon - 1e-6) {
        if (next.earned > bestEarned) {
          best = next;
          bestEarned = next.earned;
        }
      } else if (!prune || (next.bound > bestEarned && !beaten(next))) {
        queue.push(next);
      }
    }
  }
  const steps: Step[] = [];
  for (let s: State | null = best; s && s.step; s = s.from) steps.unshift(s.step);
  return { earned: bestEarned, steps, expanded };
}

export function describe(solution: Solution): string {
  return solution.steps
    .map(s => {
      const funds = Object.entries(s.funds)
        .map(([room, op]) => `${room}->${op}`)
        .join("  ");
      return `t=${Math.round(s.t / 1000)}k  ${funds || "bank"}${s.finished.length ? `  => ${s.finished.join(", ")}` : ""}`;
    })
    .join("\n");
}
