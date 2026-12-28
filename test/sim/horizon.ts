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

export function transport(
  sent: number,
  rooms: number,
  terminals: boolean,
  freeParts = Infinity
): { used: number; lands: number } {
  if (rooms === 0) return { used: sent, lands: sent };
  if (terminals) return { used: sent, lands: sent / shipCost(rooms) };
  const leg = { dist: rooms * TILES_PER_ROOM, steps: rooms * TILES_PER_ROOM };
  const best = trips(HAUL_BUDGET, leg, sent, 0).sort((a, b) => b.lands + b.cost.hub - (a.lands + a.cost.hub))[0];
  if (!best) return { used: 0, lands: 0 };
  const scale = Math.min(1, Math.max(0, freeParts) / best.cost.parts);
  return { used: sent * scale, lands: Math.max(0, scale * (best.lands + best.cost.hub)) };
}

interface State {
  t: number;
  earned: number;
  done: Set<string>;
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
  const ceiling = (s: { t: number; earned: number }): number => {
    const most = rooms.reduce((n, r) => n + r.spare, 0) + ops.reduce((n, o) => n + o.gain, 0);
    return s.earned + most * (horizon - s.t);
  };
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

  const seen = new Map<string, State[]>();
  const beaten = (s: State): boolean => {
    const key = [...s.done].sort().join();
    const held = seen.get(key) ?? [];
    const covers = (a: State, b: State): boolean =>
      a.t <= b.t + 1e-6 &&
      a.earned >= b.earned - 1e-6 &&
      a.progress.every((p, i) => p >= b.progress[i] - 1e-6);
    if (held.some(h => covers(h, s))) return true;
    seen.set(key, [...held.filter(h => !covers(s, h)), s]);
    return false;
  };

  const contests = (funds: Record<string, string>, id: string, done: Set<string>): boolean => {
    const held = new Set([...done, ...Object.values(funds), id]);
    return Object.values(funds)
      .concat(id)
      .some(f => f !== "" && !fits(held, ops[index.get(f) as number]));
  };
  const assignments = (done: Set<string>): Record<string, string>[] => {
    const targets = open(done);
    return rooms.reduce<Record<string, string>[]>(
      (all, room) => {
        const choices = targets.filter(o => o.room === room.name || transfers);
        const options = choices.length > 0 ? ["", ...choices.map(o => o.id)] : [""];
        return all.reduce<Record<string, string>[]>(
          (out, a) => out.concat(options.filter(id => !id || !contests(a, id, done)).map(id => (id ? { ...a, [room.name]: id } : a))),
          []
        );
      },
      [{}]
    ).reduce<Record<string, string>[]>(
      (all, a) =>
        rooms
          .filter(r => levelOf(r.name, done) >= 8 && a[r.name])
          .reduce((out, r) => out.concat(out.map(b => ({ ...b, [r.name]: KEEP + b[r.name] }))), [a])
          .concat(all),
      []
    );
  };

  const advance = (s: State, funds: Record<string, string>): State => {
    const rates = new Map<number, number>();
    const room = new Map<string, number>();
    const own15 = new Map<string, number>(rooms.map(r => [r.name, 0]));
    const maxed = (name: string): boolean => levelOf(name, s.done) >= 8;
    const left = new Map(rooms.map(r => [r.name, spareOf(r, s.done)]));
    const upgrade = (name: string): void => {
      const more = maxed(name) ? Math.min(MAXED_UPGRADE - own15.get(name)!, left.get(name)!) : 0;
      own15.set(name, own15.get(name)! + more);
      left.set(name, left.get(name)! - more);
    };
    for (const [name, id] of Object.entries(funds)) if (id.startsWith(KEEP)) upgrade(name);
    funds = Object.fromEntries(
      Object.entries(funds)
        .map(([name, id]) => [name, id.startsWith(KEEP) ? id.slice(KEEP.length) : id])
        .filter(([, id]) => id !== "")
    );
    const space = (to: string): number => room.get(to) ?? takes(to, s.done);
    const give = (i: number, amount: number): void => {
      rates.set(i, (rates.get(i) ?? 0) + amount);
      room.set(ops[i].room, space(ops[i].room) - amount);
    };
    const own = (name: string): boolean => ops[index.get(funds[name]) as number].room === name;
    const names = Object.keys(funds).sort((a, b) => Number(own(b)) - Number(own(a)));
    for (const name of names) {
      const i = index.get(funds[name]) as number;
      const from = home.get(name) as RoomStart;
      const to = home.get(ops[i].room) as RoomStart;
      const spare = left.get(name)!;
      if (from === to) {
        const used = Math.min(spare, space(name));
        left.set(name, spare - used);
        give(i, used);
        continue;
      }
      const wired = hasTerminal(from.name, s.done) && hasTerminal(to.name, s.done);
      const whole = transport(spare, apart(from, to), wired, freeParts(from.name, s.done));
      if (whole.lands <= 0) continue;
      const share = Math.min(1, space(to.name) / whole.lands);
      give(i, share * whole.lands);
      left.set(name, spare - share * whole.used);
      const next = open(s.done).find(o => o.room === name && o.grants === "level");
      if (next) {
        const used = Math.min(spare - share * whole.used, space(name));
        left.set(name, left.get(name)! - used);
        give(index.get(next.id) as number, used);
      }
    }
    for (const r of rooms) upgrade(r.name);
    const rate = [...rates.values(), ...own15.values()].reduce((a, b) => a + b, 0);
    let dt = horizon - s.t;
    for (const [i, r] of rates) if (r > 0) dt = Math.min(dt, (ops[i].cost - s.progress[i]) / r);
    const progress = [...s.progress];
    const done = new Set(s.done);
    const finished: string[] = [];
    for (const [i, r] of rates) {
      progress[i] += r * dt;
      if (progress[i] >= ops[i].cost - 1e-6) {
        done.add(ops[i].id);
        finished.push(ops[i].id);
        progress[i] = ops[i].cost;
      }
    }
    const next = { t: s.t + dt, earned: s.earned + rate * dt, done, progress };
    return { ...next, from: s, step: { t: s.t, funds, finished }, bound: ceiling(next) };
  };

  const start: State = {
    t: 0,
    earned: 0,
    done: new Set(),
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
    for (const funds of assignments(s.done)) {
      const next = advance(s, funds);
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
