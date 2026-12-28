import { SPAWN_HEADROOM } from "./planner";
import { SPAWN_RATE } from "../primitives";
import { scoreSpawn } from "./ops";
import { scoreUpgrade } from "./upgradeScore";
import { shipShare } from "./worth";
import { trips } from "./offers";
import { upgraderBody } from "../sizing";

const TILES_PER_ROOM = 50;
const MAXED_UPGRADE = 15;
const BASE_PARTS = 0.2;
const DEFAULT_HORIZON = 200000;
const DEFAULT_HYSTERESIS = 0.02;
const SINK = "maxed:";

export interface RoomStart {
  name: string;
  level: number;
  spare: number;
  at: number;
  y?: number;
  terminal?: boolean;
  progress?: number;
  baseParts?: number;
  budget?: number;
  sheds?: { gain: number; parts: number }[];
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
  sinkWeight?: number;
}

export interface Step {
  t: number;
  funds: Record<string, string>;
  finished: string[];
}

export interface Ambition {
  id: string;
  alone: boolean;
  lean?: boolean;
}

export interface EmpireOrder {
  sendTo?: string;
  yieldUpgrade?: boolean;
  targetStock?: number;
}

export interface EmpirePlan {
  problemKey: string;
  order: Ambition[];
  earned: number;
  steps: Step[];
  feeds: Record<string, EmpireOrder>;
  builtAt: number;
}

export interface SearchJob {
  problemKey: string;
  topoKey: string;
  starts: Ambition[][];
  startIdx: number;
  order: Ambition[];
  orderEarned: number | null;
  from: number;
  stale: number;
  phase: 0 | 1 | 2;
  toCursor: number;
  bestOrder: Ambition[];
  bestEarned: number | null;
  expanded: number;
  done: boolean;
}

interface SimState {
  key: string;
  done: Set<string>;
  live: Uint8Array;
  level: number[];
  wired: boolean[];
  spare: number[];
  free: number[];
  takes: number[];
  each: number[];
  held: { gain: number; parts: number }[][];
  fits: Int8Array;
  next: SimState[];
}

interface Mark {
  state: SimState;
  progress: number[];
  t: number;
  earned: number;
}

interface Engine {
  ids: string[];
  count: number;
  itemAt: Map<string, number>;
  code: (a: Ambition) => number;
  ambition: (c: number) => Ambition;
  run: (order: number[], floor: number, record?: Step[]) => number;
  attempt: (order: number[], next: number[], curEarned: number) => number | null;
  lift: (order: number[], from: number, to: number) => number[];
  expanded: () => number;
}

export const apart = (a: RoomStart, b: RoomStart): number =>
  Math.max(Math.abs(a.at - b.at), Math.abs((a.y ?? 0) - (b.y ?? 0)));

export const spawnsAt = (level: number): number => Math.max(1, CONTROLLER_STRUCTURES.spawn?.[level] ?? 1);

export const budgetAt = (level: number): number =>
  spawnsAt(level) * SPAWN_ENERGY_CAPACITY +
  (CONTROLLER_STRUCTURES.extension?.[level] ?? 0) * (EXTENSION_ENERGY_CAPACITY?.[level] ?? 50);

export const levelCost = (nextLevel: number): number => CONTROLLER_LEVELS?.[nextLevel - 1] ?? 0;

export const terminalCost = (): number => CONSTRUCTION_COST?.[STRUCTURE_TERMINAL] ?? 100000;

function upgradeParts(level: number, budgetOverride?: number): number {
  const budget = budgetOverride ?? budgetAt(level);
  const body = upgraderBody(budget);
  if (!body) return Infinity;
  const one = scoreUpgrade(body, 0, scoreSpawn(body, 0).arrivalTtl ?? 0, Infinity);
  return one.ok && one.cpEt > 0 ? one.consumes.spawnPartsEt / one.cpEt : Infinity;
}

export const roomFor = (parts: number, level: number, budgetOverride?: number): number =>
  Math.max(0, parts) / upgradeParts(level, budgetOverride);

export function transport(
  sent: number,
  rooms: number,
  terminals: boolean,
  freeParts = Infinity,
  budget = budgetAt(5)
): { used: number; lands: number } {
  if (sent <= 0) return { used: 0, lands: 0 };
  if (rooms === 0) return { used: sent, lands: sent };
  if (terminals) return { used: sent, lands: sent / (1 + shipShare(rooms)) };
  const leg = { dist: rooms * TILES_PER_ROOM, steps: rooms * TILES_PER_ROOM };
  const best = trips(budget, leg, sent, 0).sort((a, b) => b.lands + b.cost.hub - (a.lands + a.cost.hub))[0];
  if (!best) return { used: 0, lands: 0 };
  const scale = Math.min(1, Math.max(0, freeParts) / Math.max(best.cost.parts, 1e-9));
  return { used: sent * scale, lands: Math.max(0, scale * (best.lands + best.cost.hub)) };
}

export function levelOps(room: RoomStart, to = 8): VirtualOp[] {
  return Array.from({ length: Math.max(0, to - room.level) }, (_, i) => {
    const level = room.level + i;
    return {
      id: `rcl${level + 1}@${room.name}`,
      room: room.name,
      cost: Math.max(1, levelCost(level + 1) - (i === 0 ? room.progress ?? 0 : 0)),
      gain: 0,
      level,
      grants: "level" as const,
      after: i === 0 ? [] : [`rcl${level}@${room.name}`]
    };
  });
}

export function buildEmpireProblem(rooms: RoomStart[], horizon = DEFAULT_HORIZON): Problem {
  const ops: VirtualOp[] = [];
  for (const room of rooms) {
    ops.push(...levelOps(room, 8));
    if (!room.terminal && rooms.length > 1) {
      const hasFar = rooms.some(o => o.name !== room.name && apart(room, o) >= 2);
      if (hasFar) {
        ops.push({
          id: `terminal@${room.name}`,
          room: room.name,
          level: 6,
          cost: terminalCost(),
          gain: 0,
          grants: "terminal"
        });
      }
    }
  }
  return { rooms, ops, horizon, transfers: rooms.length > 1 };
}

export function topoKeyOf(problem: Problem): string {
  const rs = problem.rooms
    .map(r => `${r.name}:${r.level}:${r.terminal ? 1 : 0}`)
    .sort()
    .join("|");
  const mode = `${problem.sinkWeight ?? 1}:${problem.cpu ?? ""}:${problem.transfers === false ? 0 : 1}:${
    problem.lending ? 1 : 0
  }`;
  return `${problem.horizon}|${mode}|${rs}`;
}

export function problemKeyOf(problem: Problem): string {
  const rs = problem.rooms
    .map(r => `${r.name}:${r.level}:${r.terminal ? 1 : 0}:${Math.round(r.spare * 10)}:${Math.round(r.progress ?? 0)}`)
    .sort()
    .join("|");
  const os = problem.ops
    .map(o => o.id)
    .sort()
    .join(",");
  const mode = `${problem.sinkWeight ?? 1}:${problem.cpu ?? ""}:${problem.transfers === false ? 0 : 1}:${
    problem.lending ? 1 : 0
  }`;
  return `${problem.horizon}|${mode}|${rs}|${os}`;
}

function makeEngine(problem: Problem): Engine {
  const { rooms, ops, horizon, transfers = true } = problem;
  const count = ops.length;
  const roomAt = new Map(rooms.map((r, i) => [r.name, i]));
  const ids = ops.map(o => o.id).concat(rooms.map(r => SINK + r.name));
  const itemAt = new Map(ids.map((id, i) => [id, i]));
  const roomOf = ops.map(o => roomAt.get(o.room)!).concat(rooms.map((_, i) => i));
  const gaps = rooms.map(from => rooms.map(to => apart(from, to)));
  const nearest = rooms.map((_, to) => rooms.map((__, i) => i).sort((a, b) => gaps[a][to] - gaps[b][to]));
  const solo = rooms.map((_, i) => [i]);
  const home = new Map(rooms.map(r => [r.name, r]));
  const most = rooms.reduce((sum, r) => sum + r.spare, 0) + ops.reduce((sum, o) => sum + Math.max(0, o.gain), 0);
  let expandedCount = 0;

  const levelOf = (room: string, done: Set<string>): number =>
    (home.get(room) as RoomStart).level +
    ops.filter(o => o.grants === "level" && o.room === room && done.has(o.id)).length;
  const hasTerminal = (room: string, done: Set<string>): boolean =>
    Boolean(home.get(room)?.terminal) || ops.some(o => o.grants === "terminal" && o.room === room && done.has(o.id));
  const spareOf = (room: RoomStart, done: Set<string>): number =>
    ops.reduce((sum, o) => (o.room === room.name && done.has(o.id) ? sum + o.gain : sum), room.spare);
  const freeParts = (room: string, done: Set<string>): number =>
    ops.reduce(
      (sum, o) => (o.room === room && done.has(o.id) ? sum - (o.parts ?? 0) : sum),
      spawnsAt(levelOf(room, done)) * SPAWN_RATE * SPAWN_HEADROOM - (home.get(room)?.baseParts ?? BASE_PARTS)
    );
  const fits = (held: Set<string>, op: VirtualOp): boolean => {
    const others = ops.filter(o => o !== op && held.has(o.id));
    if (op.takes && others.some(o => o.takes === op.takes)) return false;
    const parts = others.reduce((sum, o) => (o.room === op.room ? sum + (o.parts ?? 0) : sum), op.parts ?? 0);
    const cpu = others.reduce((sum, o) => sum + (o.cpu ?? 0), op.cpu ?? 0);
    const spawns = spawnsAt(levelOf(op.room, new Set([...held, op.id])));
    const free = spawns * SPAWN_RATE * SPAWN_HEADROOM - (home.get(op.room)?.baseParts ?? BASE_PARTS);
    return (!op.parts || parts <= free) && (!op.cpu || cpu <= (problem.cpu ?? Infinity));
  };
  const isOpen = (done: Set<string>, o: VirtualOp): boolean =>
    !done.has(o.id) && levelOf(o.room, done) >= o.level && (o.after ?? []).every(id => done.has(id)) && fits(done, o);

  const needs = (op: VirtualOp): Set<number> => {
    const list = ops.filter(
      o => (op.after ?? []).includes(o.id) || (o.grants === "level" && o.room === op.room && o.level < op.level)
    );
    return list.reduce((all, o) => new Set([...all, ...needs(o), itemAt.get(o.id)!]), new Set<number>());
  };
  const before = ops.map(needs).concat(rooms.map(() => new Set<number>()));
  const touches = ops.map(added =>
    ops
      .map((_, j) => j)
      .filter(j => {
        const o = ops[j];
        return (
          o.room === added.room ||
          (o.takes !== undefined && o.takes === added.takes) ||
          (o.after ?? []).includes(added.id) ||
          Boolean(o.cpu && added.cpu && problem.cpu !== undefined)
        );
      })
  );
  const shedsOf = (r: number, done: Set<string>): { gain: number; parts: number }[] =>
    (rooms[r].sheds ?? [])
      .concat(
        ops
          .filter(o => o.takes && o.room === rooms[r].name && done.has(o.id))
          .map(o => ({ gain: o.gain, parts: o.parts! }))
      )
      .sort((a, b) => a.gain / a.parts - b.gain / b.parts);

  const settle = (state: SimState, r: number): void => {
    const { name } = rooms[r];
    const level = levelOf(name, state.done);
    const budget = level === rooms[r].level ? rooms[r].budget : undefined;
    state.level[r] = level;
    state.wired[r] = hasTerminal(name, state.done);
    state.spare[r] = spareOf(rooms[r], state.done);
    state.free[r] = freeParts(name, state.done);
    state.takes[r] = roomFor(state.free[r], level, budget);
    state.each[r] = 1 / roomFor(1, level, budget);
    state.held[r] = shedsOf(r, state.done);
    state.live[count + r] = Number(level >= 8);
  };

  const start: SimState = {
    key: "0".repeat(count),
    done: new Set(),
    live: new Uint8Array(ids.length),
    level: [],
    wired: [],
    spare: [],
    free: [],
    takes: [],
    each: [],
    held: [],
    fits: new Int8Array(count),
    next: []
  };
  rooms.forEach((_, r) => settle(start, r));
  ops.forEach((o, j) => (start.live[j] = Number(isOpen(start.done, o))));
  const states = new Map<string, SimState>([[start.key, start]]);

  const grown = (state: SimState, i: number): SimState => {
    if (state.next[i]) return state.next[i];
    const key = `${state.key.slice(0, i)}1${state.key.slice(i + 1)}`;
    let child = states.get(key);
    if (!child) {
      child = {
        key,
        done: new Set(state.done).add(ids[i]),
        live: state.live.slice(),
        level: state.level.slice(),
        wired: state.wired.slice(),
        spare: state.spare.slice(),
        free: state.free.slice(),
        takes: state.takes.slice(),
        each: state.each.slice(),
        held: state.held.slice(),
        fits: new Int8Array(count),
        next: []
      };
      settle(child, roomOf[i]);
      for (const j of touches[i]) child.live[j] = Number(isOpen(child.done, ops[j]));
      states.set(key, child);
    }
    return (state.next[i] = child);
  };

  const checkFits = (held: SimState, i: number): boolean => {
    if (!held.fits[i]) held.fits[i] = fits(held.done, ops[i]) ? 1 : -1;
    return held.fits[i] > 0;
  };

  const hauls = new Map<string, { used: number; lands: number }>();
  const haul = (
    sent: number,
    dist: number,
    wired: boolean,
    free: number,
    budget: number
  ): { used: number; lands: number } => {
    if (wired) return transport(sent, dist, true, free, budget);
    const key = `${sent}|${dist}|${free}|${budget}`;
    let found = hauls.get(key);
    if (!found) hauls.set(key, (found = transport(sent, dist, false, free, budget)));
    return found;
  };

  const n = rooms.length;
  const left = new Array<number>(n);
  const space = new Array<number>(n);
  const spent = new Array<number>(n);
  const spare15 = new Array<number>(n);
  const shed = new Array<boolean>(n);
  const rates = new Array<number>(count).fill(0);
  const rated: number[] = [];
  const finished: number[] = [];

  const runFrom = (order: number[], from: Mark, floor: number, marks?: Mark[], record?: Step[]): number => {
    expandedCount++;
    let state = from.state;
    const progress = from.progress.slice();
    let t = from.t;
    let earned = from.earned;
    while (t < horizon - 1e-6) {
      if (earned + most * (horizon - t) <= floor) return -Infinity;
      marks?.push({ state, progress: progress.slice(), t, earned });
      const { live } = state;
      for (let r = 0; r < n; r++) {
        left[r] = state.spare[r];
        space[r] = state.takes[r];
        spent[r] = 0;
        spare15[r] = MAXED_UPGRADE;
        shed[r] = false;
      }
      let funded = state;
      let value = 0;
      const funds: Record<string, string> | null = record ? {} : null;
      for (const c of order) {
        const item = Math.floor(c / 4);
        if (!live[item]) continue;
        const alone = c % 4 >= 2;
        const sink = item >= count;
        const to = roomOf[item];
        if (!sink && (ops[item].takes || ops[item].cpu) && !checkFits(funded, item)) continue;
        let room = sink ? spare15[to] : space[to];
        const donors = alone || !transfers ? solo[to] : nearest[to];
        if (c % 2 === 1 && !sink && !shed[to]) {
          shed[to] = true;
          let offer = 0;
          for (const d of donors) {
            if (d === to) offer += left[d];
            else {
              const b = rooms[d].budget ?? budgetAt(state.level[d]);
              offer += haul(left[d], gaps[d][to], state.wired[d] && state.wired[to], state.free[d], b).lands;
            }
          }
          for (const source of state.held[to]) {
            const freed = roomFor(source.parts, state.level[to]);
            if (offer <= room || freed <= source.gain) continue;
            const share = Math.min(1, (offer - room) / (freed + source.gain));
            room += share * freed;
            offer -= share * source.gain;
            left[to] -= share * source.gain;
          }
        }
        const each = state.each[to];
        for (const d of donors) {
          const spare = left[d];
          if (room <= 1e-6) break;
          if (spare <= 1e-6) continue;
          let lands = Math.min(spare, room);
          let used = lands;
          if (d !== to) {
            const b = rooms[d].budget ?? budgetAt(state.level[d]);
            const whole = haul(spare, gaps[d][to], state.wired[d] && state.wired[to], state.free[d], b);
            if (whole.lands <= whole.used / 2) continue;
            const share = Math.min(1, room / whole.lands);
            lands = share * whole.lands;
            used = share * whole.used;
          }
          left[d] = spare - used;
          room -= lands;
          spent[to] = Math.min(state.free[to], spent[to] + lands * each);
          if (sink) value += lands * (problem.sinkWeight ?? 1);
          else {
            if (rates[item] === 0) rated.push(item);
            rates[item] += lands;
            if (!funded.done.has(ids[item])) funded = grown(funded, item);
          }
          if (funds) {
            const name = rooms[d].name;
            funds[name] = funds[name] ? `${funds[name]}+${ids[item]}` : ids[item];
          }
        }
        if (sink) spare15[to] = room;
        else space[to] = room;
      }
      for (let r = 0; r < n; r++)
        if (state.level[r] >= 8) value += Math.min(spare15[r], left[r]) * (problem.sinkWeight ?? 1);
      let dt = horizon - t;
      for (const i of rated) dt = Math.min(dt, (ops[i].cost - progress[i]) / rates[i]);
      finished.length = 0;
      for (const i of rated) {
        progress[i] += rates[i] * dt;
        if (progress[i] >= ops[i].cost - 1e-6) finished.push(i);
      }
      record?.push({ t, funds: funds!, finished: finished.map(i => ids[i]) });
      for (const i of rated) {
        value += rates[i];
        rates[i] = 0;
      }
      rated.length = 0;
      earned += value * dt;
      for (const i of finished) state = grown(state, i);
      t += dt;
    }
    return earned;
  };

  const origin: Mark = { state: start, progress: ops.map(() => 0), t: 0, earned: 0 };

  const code = (a: Ambition): number => itemAt.get(a.id)! * 4 + (a.alone ? 2 : 0) + (a.lean ? 1 : 0);
  const itemOf = (c: number): number => Math.floor(c / 4);
  const ambition = (c: number): Ambition => ({
    id: ids[itemOf(c)],
    alone: c % 4 >= 2,
    ...(c % 2 === 1 ? { lean: true } : {})
  });
  const lift = (order: number[], from: number, to: number): number[] => {
    const chain = before[itemOf(order[from])];
    const moved = order.filter((a, i) => i === from || (i >= to && chain.has(itemOf(a))));
    moved.sort((a, b) =>
      a === order[from] ? 1 : b === order[from] ? -1 : before[itemOf(a)].size - before[itemOf(b)].size
    );
    const rest = order.filter(a => !moved.includes(a));
    return [...rest.slice(0, to), ...moved, ...rest.slice(to)];
  };

  const attempt = (order: number[], next: number[], curEarned: number): number | null => {
    const floor = curEarned * (1 + 1e-6);
    const est = runFrom(next, origin, floor);
    if (!(est > floor)) return null;
    return runFrom(next, origin, -Infinity);
  };

  return {
    ids,
    count,
    itemAt,
    code,
    ambition,
    run: (order, floor, record) => runFrom(order, origin, floor, undefined, record),
    attempt,
    lift,
    expanded: () => expandedCount
  };
}

function buildStarts(problem: Problem, warm?: Ambition[]): Ambition[][] {
  const { rooms, ops } = problem;
  const sinks: Ambition[] = rooms.map(r => ({ id: SINK + r.name, alone: false }));
  const ids = new Set(ops.map(o => o.id).concat(sinks.map(s => s.id)));
  if (warm && warm.length > 0) {
    const kept = warm.filter(a => ids.has(a.id));
    const seen = new Set(kept.map(a => a.id));
    const missing = [...ids].filter(id => !seen.has(id)).map(id => ({ id, alone: false }));
    if (kept.length > 0) return [kept.concat(missing)];
  }
  const listed = (list: VirtualOp[], alone: boolean): Ambition[] => list.map(o => ({ id: o.id, alone }));
  const byRoom = rooms.reduce<VirtualOp[]>(
    (all, r) => all.concat(ops.filter(o => o.room === r.name).sort((a, b) => a.level - b.level)),
    []
  );
  const byLevel = [...ops].sort((a, b) => a.level - b.level);
  const byPayback = [...ops].sort((a, b) => a.cost / (a.gain + 1e-9) - b.cost / (b.gain + 1e-9));
  const fresh = [byRoom, byLevel, byPayback, [...byRoom].reverse()].map(list => listed(list, false));
  return fresh
    .concat([listed(byRoom, false).map(a => ({ ...a, lean: true }))])
    .map(list => list.concat(sinks))
    .concat([
      listed(byRoom, true).concat(sinks.map(s => ({ ...s, alone: true }))),
      sinks.concat(listed(byRoom, false))
    ]);
}

export function startEmpireSearch(problem: Problem, warm?: Ambition[]): SearchJob {
  const starts = buildStarts(problem, warm);
  const first = starts[0] ?? [];
  return {
    problemKey: problemKeyOf(problem),
    topoKey: topoKeyOf(problem),
    starts,
    startIdx: 0,
    order: first.map(a => ({ ...a })),
    orderEarned: null,
    from: 0,
    stale: 0,
    phase: 0,
    toCursor: 0,
    bestOrder: first.map(a => ({ ...a })),
    bestEarned: null,
    expanded: 0,
    done: starts.length === 0 || first.length === 0
  };
}

let cachedEngine: { key: string; problem: Problem; engine: Engine } | null = null;
function engineFor(problem: Problem, key = problemKeyOf(problem)): Engine {
  if (cachedEngine && cachedEngine.key === key) return cachedEngine.engine;
  const engine = makeEngine(problem);
  cachedEngine = { key, problem, engine };
  return engine;
}

export function pinnedProblemFor(job: SearchJob, fallback: Problem): Problem {
  return cachedEngine && cachedEngine.key === job.problemKey ? cachedEngine.problem : fallback;
}

export function feedsFromSteps(steps: Step[], problem: Problem): Record<string, EmpireOrder> {
  const feeds: Record<string, EmpireOrder> = {};
  if (problem.rooms.length <= 1 || steps.length === 0) return feeds;
  const opById = new Map(problem.ops.map(o => [o.id, o]));
  const roomByName = new Map(problem.rooms.map(r => [r.name, r]));
  for (const [donor, assigned] of Object.entries(steps[0].funds)) {
    const tokens = assigned.split("+").filter(Boolean);
    const other = tokens.map(id => opById.get(id)).find(o => o && o.room !== donor);
    if (!other) continue;
    const mine = roomByName.get(donor);
    const selfUpgrade = tokens.some(id => id === SINK + donor || opById.get(id)?.room === donor);
    feeds[donor] = {
      sendTo: other.room,
      yieldUpgrade: Boolean(mine && mine.level >= 8 && !selfUpgrade),
      targetStock: Math.min(200000, Math.max(0, other.cost))
    };
  }
  return feeds;
}

export function feedsFromPlan(plan: EmpirePlan, problem: Problem): Record<string, EmpireOrder> {
  return feedsFromSteps(plan.steps, problem);
}

export function evaluateOrder(problem: Problem, order: Ambition[]): { earned: number; steps: Step[] } {
  const engine = engineFor(problem);
  const codes = order.filter(a => engine.itemAt.has(a.id)).map(engine.code);
  const steps: Step[] = [];
  const earned = engine.run(codes, -Infinity, steps);
  return { earned, steps };
}

export function stepEmpireSearch(
  problem: Problem,
  job: SearchJob,
  cpuBudget = 1.5,
  nowCpu: () => number = () => (typeof Game !== "undefined" ? Game.cpu.getUsed() : 0)
): { job: SearchJob; done: boolean; plan?: EmpirePlan } {
  if (job.done) return { job, done: true };
  const activeProblem = pinnedProblemFor(job, problem);
  const engine = engineFor(activeProblem, job.problemKey);
  const startCpu = nowCpu();
  const nextJob: SearchJob = {
    ...job,
    order: job.order.map(a => ({ ...a })),
    bestOrder: job.bestOrder.map(a => ({ ...a }))
  };

  let curCodes = nextJob.order.map(engine.code);
  if (nextJob.orderEarned === null) {
    nextJob.orderEarned = engine.run(curCodes, -Infinity);
    if (nextJob.bestEarned === null || nextJob.orderEarned > nextJob.bestEarned) {
      nextJob.bestEarned = nextJob.orderEarned;
      nextJob.bestOrder = curCodes.map(engine.ambition);
    }
  }

  let stepped = false;
  while (!nextJob.done && (!stepped || nowCpu() - startCpu < cpuBudget)) {
    stepped = true;
    if (nextJob.stale >= curCodes.length || curCodes.length === 0) {
      if (nextJob.bestEarned === null || (nextJob.orderEarned !== null && nextJob.orderEarned > nextJob.bestEarned)) {
        nextJob.bestEarned = nextJob.orderEarned;
        nextJob.bestOrder = curCodes.map(engine.ambition);
      }
      nextJob.startIdx++;
      if (nextJob.startIdx >= nextJob.starts.length) {
        nextJob.done = true;
        break;
      }
      curCodes = nextJob.starts[nextJob.startIdx].map(engine.code);
      nextJob.order = curCodes.map(engine.ambition);
      nextJob.orderEarned = engine.run(curCodes, -Infinity);
      nextJob.from = 0;
      nextJob.stale = 0;
      nextJob.phase = 0;
      nextJob.toCursor = 0;
      continue;
    }

    const from = nextJob.from;
    const isSink = Math.floor(curCodes[from] / 4) >= engine.count;
    let improved = false;
    const curEarned = nextJob.orderEarned ?? -Infinity;

    if (nextJob.phase === 0) {
      nextJob.phase = 1;
      if (problem.transfers !== false) {
        const cand = curCodes.slice();
        const c = cand[from];
        cand[from] = c % 4 >= 2 ? c - 2 : c + 2;
        const win = engine.attempt(curCodes, cand, curEarned);
        if (win !== null) {
          curCodes = cand;
          nextJob.order = curCodes.map(engine.ambition);
          nextJob.orderEarned = win;
          improved = true;
        }
      }
    } else if (nextJob.phase === 1) {
      nextJob.phase = 2;
      nextJob.toCursor = 0;
      if (!isSink) {
        const cand = curCodes.slice();
        const c = cand[from];
        cand[from] = c % 2 === 1 ? c - 1 : c + 1;
        const win = engine.attempt(curCodes, cand, curEarned);
        if (win !== null) {
          curCodes = cand;
          nextJob.order = curCodes.map(engine.ambition);
          nextJob.orderEarned = win;
          improved = true;
        }
      }
    } else {
      const to = nextJob.toCursor++;
      if (to >= curCodes.length) {
        nextJob.from = (nextJob.from + 1) % curCodes.length;
        nextJob.stale++;
        nextJob.phase = 0;
        nextJob.toCursor = 0;
        continue;
      }
      if (to !== from) {
        const cand = engine.lift(curCodes, from, to);
        const win = engine.attempt(curCodes, cand, curEarned);
        if (win !== null) {
          curCodes = cand;
          nextJob.order = curCodes.map(engine.ambition);
          nextJob.orderEarned = win;
          improved = true;
        }
      }
    }

    if (improved) {
      nextJob.stale = 0;
      nextJob.from = (nextJob.from + 1) % curCodes.length;
      nextJob.phase = 0;
      nextJob.toCursor = 0;
    }
  }

  nextJob.expanded += engine.expanded();
  if (!nextJob.done) return { job: nextJob, done: false };

  const bestCodes = nextJob.bestOrder.map(engine.code);
  const steps: Step[] = [];
  const earned = engine.run(bestCodes, -Infinity, steps);
  const plan: EmpirePlan = {
    problemKey: topoKeyOf(activeProblem),
    order: nextJob.bestOrder,
    earned,
    steps: steps.slice(0, 1),
    feeds: feedsFromSteps(steps, activeProblem),
    builtAt: typeof Game !== "undefined" ? Game.time : 0
  };
  return { job: nextJob, done: true, plan };
}

export function commitEmpirePlan(
  active: EmpirePlan | null,
  candidate: EmpirePlan,
  problem: Problem,
  nowTick: number,
  hysteresis = DEFAULT_HYSTERESIS
): { plan: EmpirePlan; switched: boolean } {
  const validIds = new Set(problem.ops.map(o => o.id).concat(problem.rooms.map(r => SINK + r.name)));
  const activeValid =
    active !== null &&
    active.order.length > 0 &&
    active.order.every(a => validIds.has(a.id)) &&
    problem.rooms.every(r => active.order.some(a => a.id === SINK + r.name));
  if (!activeValid) {
    return { plan: { ...candidate, steps: candidate.steps.slice(0, 1), builtAt: nowTick }, switched: true };
  }
  const rescored = evaluateOrder(problem, active.order);
  if (candidate.earned > rescored.earned + Math.abs(rescored.earned) * hysteresis) {
    return { plan: { ...candidate, steps: candidate.steps.slice(0, 1), builtAt: nowTick }, switched: true };
  }
  return {
    plan: {
      ...active,
      problemKey: topoKeyOf(problem),
      earned: rescored.earned,
      steps: rescored.steps.slice(0, 1),
      feeds: feedsFromSteps(rescored.steps, problem),
      builtAt: nowTick
    },
    switched: false
  };
}
