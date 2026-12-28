import { Problem, Solution, Step, VirtualOp, apart, rulesOf, transport } from "./horizon";

export interface Ambition {
  id: string;
  alone: boolean;
}

export interface Ordered extends Solution {
  order: Ambition[];
  credits: Record<string, number>;
}

export function orderSearch(problem: Problem, warm: Ambition[] = []): Ordered {
  const { rooms, ops, horizon, transfers = true } = problem;
  const rules = rulesOf(problem);
  const byId = new Map(ops.map(o => [o.id, o]));
  const slot = rules.index;
  const nearest = new Map(
    rooms.map(to => [to.name, [...rooms].sort((a, b) => apart(a, to) - apart(b, to))])
  );
  let expanded = 0;

  const needs = (op: VirtualOp): Set<string> => {
    const list = ops.filter(o => (op.after ?? []).includes(o.id) || (o.grants === "level" && o.room === op.room && o.level < op.level));
    return list.reduce((all, o) => new Set([...all, ...needs(o), o.id]), new Set<string>());
  };
  const before = new Map(ops.map(o => [o.id, needs(o)]));

  const run = (order: Ambition[], record?: Step[], credits?: Record<string, number>): number => {
    expanded++;
    const done = new Set<string>();
    const progress = ops.map(() => 0);
    let t = 0;
    let earned = 0;
    while (t < horizon - 1e-6) {
      const open = new Set(rules.open(done).map(o => o.id));
      const left = new Map(rooms.map(r => [r.name, rules.spareOf(r, done)]));
      const space = new Map<string, number>();
      const funded = new Set(done);
      const rates = new Map<number, number>();
      const sent: [string, string, number][] = [];
      const funds: Record<string, string> = {};
      let loss = 0;
      for (const { id, alone } of order) {
        if (!open.has(id)) continue;
        const op = byId.get(id) as VirtualOp;
        if ((op.takes || op.cpu) && !rules.fits(funded, op)) continue;
        const to = rules.home.get(op.room)!;
        let room = space.get(op.room) ?? rules.takes(op.room, done);
        for (const from of alone || !transfers ? [to] : nearest.get(op.room)!) {
          const spare = left.get(from.name)!;
          if (room <= 1e-6) break;
          if (spare <= 1e-6) continue;
          let lands = Math.min(spare, room);
          let used = lands;
          if (from !== to) {
            const wired = rules.hasTerminal(from.name, done) && rules.hasTerminal(to.name, done);
            const whole = transport(spare, apart(from, to), wired, rules.freeParts(from.name, done));
            if (whole.lands <= whole.used / 2) continue;
            const share = Math.min(1, room / whole.lands);
            lands = share * whole.lands;
            used = share * whole.used;
          }
          if (from !== to) sent.push([from.name, to.name, lands]);
          left.set(from.name, spare - used);
          room -= lands;
          loss += used - lands;
          rates.set(slot.get(id)!, (rates.get(slot.get(id)!) ?? 0) + lands);
          funded.add(id);
          if (record) funds[from.name] = funds[from.name] ? `${funds[from.name]}+${id}` : id;
        }
        space.set(op.room, room);
      }
      let dt = horizon - t;
      for (const [i, r] of rates) dt = Math.min(dt, (ops[i].cost - progress[i]) / r);
      const finished: string[] = [];
      for (const [i, r] of rates) {
        progress[i] += r * dt;
        if (progress[i] >= ops[i].cost - 1e-6) finished.push(ops[i].id);
      }
      record?.push({ t, funds, finished });
      if (credits) {
        for (const [from, to, lands] of sent) {
          credits[from] += lands * dt;
          credits[to] -= lands * dt;
        }
      }
      earned += (rules.income(done) - loss) * dt;
      for (const id of finished) done.add(id);
      t += dt;
    }
    return earned;
  };

  const lift = (order: Ambition[], from: number, to: number): Ambition[] => {
    const chain = before.get(order[from].id)!;
    const moved = order.filter((a, i) => i === from || (i >= to && chain.has(a.id)));
    moved.sort((a, b) => (a === order[from] ? 1 : b === order[from] ? -1 : before.get(a.id)!.size - before.get(b.id)!.size));
    const rest = order.filter(a => !moved.includes(a));
    return [...rest.slice(0, to), ...moved, ...rest.slice(to)];
  };

  const climb = (start: Ambition[]): { order: Ambition[]; earned: number } => {
    let order = start;
    let earned = run(order);
    for (let improved = true; improved; ) {
      improved = false;
      for (let from = 0; from < order.length; from++) {
        const flipped = order.map((a, i) => (i === from ? { ...a, alone: !a.alone } : a));
        const tries = [flipped];
        for (let to = 0; to < order.length; to++) if (to !== from) tries.push(lift(order, from, to));
        for (const next of tries) {
          const worth = run(next);
          if (worth > earned * (1 + 1e-6)) {
            order = next;
            earned = worth;
            improved = true;
            break;
          }
        }
      }
    }
    return { order, earned };
  };

  const listed = (list: VirtualOp[], alone: boolean): Ambition[] => list.map(o => ({ id: o.id, alone }));
  const byRoom = rooms.reduce<VirtualOp[]>(
    (all, r) => all.concat(ops.filter(o => o.room === r.name).sort((a, b) => a.level - b.level)),
    []
  );
  const byLevel = [...ops].sort((a, b) => a.level - b.level);
  const byPayback = [...ops].sort((a, b) => a.cost / (a.gain + 1e-9) - b.cost / (b.gain + 1e-9));
  const fresh = [byRoom, byLevel, byPayback, [...byRoom].reverse()].map(list => listed(list, false));
  const starts = warm.length > 0 ? [warm] : fresh.concat([listed(byRoom, true)]);
  const best = starts.map(climb).reduce((a, b) => (b.earned > a.earned ? b : a));
  const steps: Step[] = [];
  const credits: Record<string, number> = {};
  for (const r of rooms) credits[r.name] = 0;
  run(best.order, steps, credits);
  return { earned: best.earned, steps, expanded, order: best.order, credits };
}
