import { Problem, Solution, Step, VirtualOp, MAXED_UPGRADE, apart, roomFor, rulesOf, transport } from "./horizon";

const SINK = "maxed:";

export interface Ambition {
  id: string;
  alone: boolean;
  lean?: boolean;
}

export interface Ordered extends Solution {
  order: Ambition[];
  credits: Record<string, number>;
}

interface State {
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
  next: State[];
}

interface Mark {
  state: State;
  progress: number[];
  t: number;
  earned: number;
}

export function orderSearch(problem: Problem, warm: Ambition[] = []): Ordered {
  const { rooms, ops, horizon, transfers = true } = problem;
  const rules = rulesOf(problem);
  const count = ops.length;
  const roomAt = new Map(rooms.map((r, i) => [r.name, i]));
  const ids = ops.map(o => o.id).concat(rooms.map(r => SINK + r.name));
  const itemAt = new Map(ids.map((id, i) => [id, i]));
  const roomOf = ops.map(o => roomAt.get(o.room)!).concat(rooms.map((_, i) => i));
  const gaps = rooms.map(from => rooms.map(to => apart(from, to)));
  const nearest = rooms.map((_, to) => rooms.map((__, i) => i).sort((a, b) => gaps[a][to] - gaps[b][to]));
  const solo = rooms.map((_, i) => [i]);
  const lends = problem.lending ? rooms.map(from => rooms.map(to => rules.lends(from, to))) : [];
  const most =
    rooms.reduce((n, r) => n + r.spare, 0) + ops.reduce((n, o) => n + Math.max(0, o.gain), 0);
  let expanded = 0;

  const needs = (op: VirtualOp): Set<number> => {
    const list = ops.filter(o => (op.after ?? []).includes(o.id) || (o.grants === "level" && o.room === op.room && o.level < op.level));
    return list.reduce((all, o) => new Set([...all, ...needs(o), itemAt.get(o.id)!]), new Set<number>());
  };
  const before = ops.map(needs).concat(rooms.map(() => new Set<number>()));

  const touches = ops.map(added =>
    ops.map((_, j) => j).filter(j => {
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
      .concat(ops.filter(o => o.takes && o.room === rooms[r].name && done.has(o.id)).map(o => ({ gain: o.gain, parts: o.parts! })))
      .sort((a, b) => a.gain / a.parts - b.gain / b.parts);
  const settle = (state: State, r: number): void => {
    const { name } = rooms[r];
    const level = rules.levelOf(name, state.done);
    state.level[r] = level;
    state.wired[r] = rules.hasTerminal(name, state.done);
    state.spare[r] = rules.spareOf(rooms[r], state.done);
    state.free[r] = rules.freeParts(name, state.done);
    state.takes[r] = rules.takes(name, state.done);
    state.each[r] = 1 / roomFor(1, level);
    state.held[r] = shedsOf(r, state.done);
    state.live[count + r] = Number(level >= 8);
  };

  const start: State = {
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
  ops.forEach((o, j) => (start.live[j] = Number(rules.isOpen(start.done, o))));
  const states = new Map<string, State>([[start.key, start]]);
  const grown = (state: State, i: number): State => {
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
      for (const j of touches[i]) child.live[j] = Number(rules.isOpen(child.done, ops[j]));
      states.set(key, child);
    }
    return (state.next[i] = child);
  };
  const fits = (held: State, i: number): boolean => {
    if (!held.fits[i]) held.fits[i] = rules.fits(held.done, ops[i]) ? 1 : -1;
    return held.fits[i] > 0;
  };

  const hauls = new Map<string, { used: number; lands: number }>();
  const haul = (sent: number, dist: number, wired: boolean, free: number): { used: number; lands: number } => {
    if (wired) return transport(sent, dist, true);
    const key = `${sent}|${dist}|${free}`;
    let found = hauls.get(key);
    if (!found) hauls.set(key, (found = transport(sent, dist, false, free)));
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
  const sent: [number, number, number][] = [];

  const firstChange = (order: number[], next: number[], lo: number, hi: number, marks: Mark[]): number => {
    for (let k = 0; k < marks.length; k++) {
      const { live } = marks[k].state;
      let i = lo;
      for (let j = lo; j <= hi; j++) {
        if (!live[next[j] >> 2]) continue;
        while (i <= hi && !live[order[i] >> 2]) i++;
        if (i > hi || order[i++] !== next[j]) return k;
      }
      while (i <= hi && !live[order[i] >> 2]) i++;
      if (i <= hi) return k;
    }
    return -1;
  };

  const run = (order: number[], from: Mark, floor: number, marks?: Mark[], record?: Step[], credits?: number[]): number => {
    expanded++;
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
      for (const code of order) {
        const item = code >> 2;
        if (!live[item]) continue;
        const alone = (code & 2) !== 0;
        const sink = item >= count;
        const to = roomOf[item];
        if (!sink && (ops[item].takes || ops[item].cpu) && !fits(funded, item)) continue;
        let room = sink ? spare15[to] : space[to];
        const donors = alone || !transfers ? solo[to] : nearest[to];
        if (code & 1 && !sink && !shed[to]) {
          shed[to] = true;
          let offer = 0;
          for (const d of donors) {
            if (d === to) offer += left[d];
            else offer += haul(left[d], gaps[d][to], state.wired[d] && state.wired[to], state.free[d]).lands;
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
        if (problem.lending && !alone && !sink) {
          let offered = 0;
          for (const d of donors) offered += left[d];
          for (const d of nearest[to]) {
            if (d === to || offered <= room) continue;
            const worth = lends[d][to];
            const parts = Math.min(Math.max(0, state.free[d] - spent[d]), ((offered - room) * each) / Math.max(worth, 1e-9));
            if (parts <= 0 || worth <= 0) continue;
            spent[d] += parts;
            room += (parts * worth) / each;
          }
        }
        for (const d of donors) {
          const spare = left[d];
          if (room <= 1e-6) break;
          if (spare <= 1e-6) continue;
          let lands = Math.min(spare, room);
          let used = lands;
          if (d !== to) {
            const whole = haul(spare, gaps[d][to], state.wired[d] && state.wired[to], state.free[d]);
            if (whole.lands <= whole.used / 2) continue;
            const share = Math.min(1, room / whole.lands);
            lands = share * whole.lands;
            used = share * whole.used;
            if (credits) sent.push([d, to, lands]);
          }
          left[d] = spare - used;
          room -= lands;
          spent[to] = Math.min(state.free[to], spent[to] + lands * each);
          if (sink) value += lands;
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
      for (let r = 0; r < n; r++) if (state.level[r] >= 8) value += Math.min(spare15[r], left[r]);
      let dt = horizon - t;
      for (const i of rated) dt = Math.min(dt, (ops[i].cost - progress[i]) / rates[i]);
      finished.length = 0;
      for (const i of rated) {
        progress[i] += rates[i] * dt;
        if (progress[i] >= ops[i].cost - 1e-6) finished.push(i);
      }
      record?.push({ t, funds: funds!, finished: finished.map(i => ids[i]) });
      if (credits) {
        for (const [a, b, lands] of sent) {
          credits[a] += lands * dt;
          credits[b] -= lands * dt;
        }
        sent.length = 0;
      }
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

  const lift = (order: number[], from: number, to: number): number[] => {
    const chain = before[order[from] >> 2];
    const moved = order.filter((a, i) => i === from || (i >= to && chain.has(a >> 2)));
    moved.sort((a, b) => (a === order[from] ? 1 : b === order[from] ? -1 : before[a >> 2].size - before[b >> 2].size));
    const rest = order.filter(a => !moved.includes(a));
    return [...rest.slice(0, to), ...moved, ...rest.slice(to)];
  };

  const climb = (start: number[]): { order: number[]; earned: number } => {
    let order = start;
    let marks: Mark[] = [];
    let earned = run(order, origin, -Infinity, marks);
    const attempt = (next: number[]): boolean => {
      let lo = 0;
      let hi = next.length - 1;
      while (lo <= hi && order[lo] === next[lo]) lo++;
      while (hi > lo && order[hi] === next[hi]) hi--;
      const k = firstChange(order, next, lo, hi, marks);
      if (k < 0) return false;
      const floor = earned * (1 + 1e-6);
      if (!(run(next, marks[k], floor) > floor)) return false;
      const tail: Mark[] = [];
      earned = run(next, marks[k], -Infinity, tail);
      order = next;
      marks = marks.slice(0, k).concat(tail);
      return true;
    };
    const better = (from: number): boolean => {
      const flip = (bit: number): boolean => {
        const next = order.slice();
        next[from] ^= bit;
        return attempt(next);
      };
      const sink = order[from] >> 2 >= count;
      if (transfers && flip(2)) return true;
      if (!sink && flip(1)) return true;
      for (let to = 0; to < order.length; to++) {
        if (to !== from && attempt(lift(order, from, to))) return true;
      }
      return false;
    };
    for (let from = 0, stale = 0; stale < order.length; from = (from + 1) % order.length) {
      stale = better(from) ? 0 : stale + 1;
    }
    return { order, earned };
  };

  const code = (a: Ambition): number => itemAt.get(a.id)! * 4 + (a.alone ? 2 : 0) + (a.lean ? 1 : 0);
  const ambition = (c: number): Ambition => ({
    id: ids[c >> 2],
    alone: (c & 2) !== 0,
    ...(c & 1 ? { lean: true } : {})
  });

  const sinks: Ambition[] = rooms.map(r => ({ id: SINK + r.name, alone: false }));
  const listed = (list: VirtualOp[], alone: boolean): Ambition[] => list.map(o => ({ id: o.id, alone }));
  const byRoom = rooms.reduce<VirtualOp[]>(
    (all, r) => all.concat(ops.filter(o => o.room === r.name).sort((a, b) => a.level - b.level)),
    []
  );
  const byLevel = [...ops].sort((a, b) => a.level - b.level);
  const byPayback = [...ops].sort((a, b) => a.cost / (a.gain + 1e-9) - b.cost / (b.gain + 1e-9));
  const fresh = [byRoom, byLevel, byPayback, [...byRoom].reverse()].map(list => listed(list, false));
  const starts = (
    warm.length > 0
      ? [warm.filter(a => itemAt.has(a.id))]
      : fresh
          .concat([listed(byRoom, false).map(a => ({ ...a, lean: true }))])
          .map(list => list.concat(sinks))
          .concat([listed(byRoom, true).concat(sinks.map(s => ({ ...s, alone: true }))), sinks.concat(listed(byRoom, false))])
  ).map(list => list.map(code));
  if (transfers && warm.length === 0)
    starts.push(orderSearch({ ...problem, transfers: false }).order.map(a => code({ ...a, alone: true })));
  const best = starts.map(climb).reduce((a, b) => (b.earned > a.earned ? b : a));
  const steps: Step[] = [];
  const net = rooms.map(() => 0);
  run(best.order, origin, -Infinity, [], steps, net);
  const credits: Record<string, number> = {};
  rooms.forEach((r, i) => (credits[r.name] = net[i]));
  return { earned: best.earned, steps, expanded, order: best.order.map(ambition), credits };
}
