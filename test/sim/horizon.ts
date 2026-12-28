import { CREEP_LIFE, SPAWN_RATE } from "../../src/primitives";
import { haulerFleetFor } from "../../src/sizing";
import { shipShare } from "../../src/ops/worth";

export const LEVEL_COST: Record<number, number> = { 2: 200, 3: 45000, 4: 135000, 5: 405000, 6: 1215000, 7: 3645000, 8: 10935000 };
const HAUL_BUDGET = 1800;
const TILES_PER_ROOM = 50;
const HAUL_SPAWN_SHARE = 0.5;

export interface RoomStart {
  name: string;
  level: number;
  spare: number;
  at: number;
  terminal?: boolean;
  progress?: number;
}

export interface VirtualOp {
  id: string;
  room: string;
  cost: number;
  gain: number;
  level: number;
  grants?: "level" | "terminal";
  after?: string[];
  takes?: string;
}

export interface Problem {
  rooms: RoomStart[];
  ops: VirtualOp[];
  horizon: number;
  transfers?: boolean;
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

export const levelOps = (room: RoomStart, to: number, gain: Record<number, number> = {}): VirtualOp[] =>
  Array.from({ length: Math.max(0, to - room.level) }, (_, i) => {
    const level = room.level + i;
    return {
      id: `rcl${level + 1}@${room.name}`,
      room: room.name,
      cost: LEVEL_COST[level + 1] - (i === 0 ? room.progress ?? 0 : 0),
      gain: gain[level + 1] ?? 0,
      level,
      grants: "level" as const,
      after: i === 0 ? [] : [`rcl${level}@${room.name}`]
    };
  });

export function transport(sent: number, rooms: number, terminals: boolean): { used: number; lands: number } {
  if (rooms === 0) return { used: sent, lands: sent };
  if (terminals) return { used: sent, lands: sent / (1 + shipShare(rooms)) };
  const fleet = haulerFleetFor(sent, rooms * TILES_PER_ROOM, HAUL_BUDGET);
  if (!fleet) return { used: 0, lands: 0 };
  const parts = fleet.count * (fleet.body.carry + fleet.body.move);
  const scale = Math.min(1, (HAUL_SPAWN_SHARE * SPAWN_RATE * CREEP_LIFE) / parts);
  const wear = (scale * fleet.count * (fleet.body.carry + fleet.body.move) * 50) / CREEP_LIFE;
  return { used: sent * scale, lands: Math.max(0, sent * scale - wear) };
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

export function search(problem: Problem, prune = true): Solution {
  const { rooms, ops, horizon, transfers = true } = problem;
  const index = new Map(ops.map((o, i) => [o.id, i]));
  const home = new Map(rooms.map(r => [r.name, r]));

  const levelOf = (room: string, done: Set<string>): number =>
    (home.get(room) as RoomStart).level + ops.filter(o => o.grants === "level" && o.room === room && done.has(o.id)).length;
  const hasTerminal = (room: string, done: Set<string>): boolean =>
    Boolean(home.get(room)?.terminal) || ops.some(o => o.grants === "terminal" && o.room === room && done.has(o.id));
  const spareOf = (room: RoomStart, done: Set<string>): number =>
    ops.reduce((n, o) => (o.room === room.name && done.has(o.id) ? n + o.gain : n), room.spare);
  const open = (done: Set<string>): VirtualOp[] => {
    const taken = new Set(ops.filter(o => o.takes && done.has(o.id)).map(o => o.takes));
    return ops.filter(
      o =>
        !done.has(o.id) &&
        levelOf(o.room, done) >= o.level &&
        (o.after ?? []).every(id => done.has(id)) &&
        !(o.takes && taken.has(o.takes))
    );
  };
  const ceiling = (s: { t: number; earned: number }): number => {
    const most = rooms.reduce((n, r) => n + r.spare, 0) + ops.reduce((n, o) => n + o.gain, 0);
    return s.earned + most * (horizon - s.t);
  };
  const income = (done: Set<string>): number => rooms.reduce((n, r) => n + spareOf(r, done), 0);

  const seen = new Map<string, State[]>();
  const beaten = (s: State): boolean => {
    const key = [...s.done].sort().join();
    const held = seen.get(key) ?? [];
    const rate = income(s.done);
    const covers = (a: State, b: State): boolean =>
      a.t <= b.t + 1e-6 &&
      a.earned + rate * (b.t - a.t) >= b.earned - 1e-6 &&
      a.progress.every((p, i) => p >= b.progress[i] - 1e-6);
    if (held.some(h => covers(h, s))) return true;
    seen.set(key, [...held.filter(h => !covers(s, h)), s]);
    return false;
  };

  const contests = (funds: Record<string, string>, id: string): boolean => {
    const node = ops[index.get(id) ?? -1]?.takes;
    return Boolean(node) && Object.values(funds).some(f => f !== id && ops[index.get(f) as number].takes === node);
  };
  const assignments = (done: Set<string>): Record<string, string>[] => {
    const targets = open(done);
    return rooms.reduce<Record<string, string>[]>(
      (all, room) => {
        const choices = targets.filter(o => o.room === room.name || transfers);
        const options = choices.length > 0 ? ["", ...choices.map(o => o.id)] : [""];
        return all.reduce<Record<string, string>[]>(
          (out, a) => out.concat(options.filter(id => !contests(a, id)).map(id => (id ? { ...a, [room.name]: id } : a))),
          []
        );
      },
      [{}]
    );
  };

  const advance = (s: State, funds: Record<string, string>): State => {
    const rates = new Map<number, number>();
    let rate = income(s.done);
    for (const [name, id] of Object.entries(funds)) {
      const i = index.get(id) as number;
      const from = home.get(name) as RoomStart;
      const to = home.get(ops[i].room) as RoomStart;
      const wired = hasTerminal(from.name, s.done) && hasTerminal(to.name, s.done);
      const { used, lands } = transport(spareOf(from, s.done), Math.abs(from.at - to.at), wired);
      rate -= used - lands;
      rates.set(i, (rates.get(i) ?? 0) + lands);
    }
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
