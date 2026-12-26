/** What one way of running a group of ops does to its room, per tick. */
export interface Offer {
  id: string;
  /** Energy left at the spawn after paying for the bodies; negative when it only costs. */
  hub: number;
  /** Energy landed at the controller. */
  ctrl: number;
  /** Spawn time used. */
  parts: number;
  cpu: number;
}

/** Take one offer or none. */
export interface Choice {
  id: string;
  offers: Offer[];
}

/** What a room can do with the energy it ends up with: `hub` and `ctrl` are what it needs there. */
export interface Sink extends Offer {
  worth: number;
}

export interface RoomProblem {
  id: string;
  /** Spawn time there is. */
  parts: number;
  choices: Choice[];
  /** The best sinks for this much energy at the controller. */
  sinks: (ctrl: number) => Sink[];
}

export interface Plan {
  /** choice id -> offer id, and room id -> sink id; what is left out is not done. */
  picks: Record<string, string>;
  worth: number;
  cpu: number;
  /** What the last CPU of the allowance earned: the going price of one. */
  cpuPrice: number;
}

export interface Grid {
  parts: number;
  cpu: number;
  ctrl: number;
}

/** Two part-plans in one cell are held to be alike, and the one with more energy at the spawn is kept. */
const GRID: Grid = { parts: 1 / 20, cpu: 0.125, ctrl: 4 };
const EPS = 1e-9;

interface Step {
  hub: number;
  ctrl: number;
  parts: number;
  cpu: number;
  back: Step | null;
  took?: { choice: string; offer: string };
}

const EMPTY: Step = { hub: 0, ctrl: 0, parts: 0, cpu: 0, back: null };

/** Every mix of offers worth telling apart. */
function mixes(room: RoomProblem, cpu: number, grid: Grid): Step[] {
  let live = [EMPTY];
  const cellParts = Math.max(room.parts * grid.parts, EPS);
  for (const { id, offers } of room.choices) {
    const cells = new Map<number, Step>();
    const put = (s: Step): void => {
      const cell =
        (Math.round(s.cpu / grid.cpu) * 512 + Math.round(s.parts / cellParts)) * 512 + Math.round(s.ctrl / grid.ctrl);
      const held = cells.get(cell);
      if (!held || s.hub > held.hub + EPS) cells.set(cell, s);
    };
    for (const s of live) {
      put(s);
      for (const o of offers) {
        const parts = s.parts + o.parts;
        const spent = s.cpu + o.cpu;
        if (parts > room.parts + EPS || spent > cpu + EPS) continue;
        put({
          hub: s.hub + o.hub,
          ctrl: s.ctrl + o.ctrl,
          parts,
          cpu: spent,
          back: s,
          took: { choice: id, offer: o.id }
        });
      }
    }
    live = [...cells.values()];
  }
  return live;
}

interface Finish {
  worth: number;
  cpu: number;
  end: Step;
  sink?: Sink;
}

const NO_FINISH: Finish = { worth: 0, cpu: 0, end: EMPTY };

/** The most a room is worth at each CPU allowance, one entry per `grid.cpu`. */
function curve(room: RoomProblem, cpu: number, grid: Grid): Finish[] {
  const best = Array.from({ length: Math.floor(cpu / grid.cpu + EPS) + 1 }, () => NO_FINISH);
  const known = new Map<number, Sink[]>();
  for (const end of mixes(room, cpu, grid)) {
    // Rounded down, so a sink never counts on energy that is not there.
    const at = Math.floor(end.ctrl * 2) / 2;
    let sinks = known.get(at);
    if (!sinks) known.set(at, (sinks = room.sinks(at)));
    for (const sink of sinks) {
      if (sink.hub > end.hub + EPS || sink.parts + end.parts > room.parts + EPS) continue;
      const spent = sink.cpu + end.cpu;
      const slot = Math.ceil(spent / grid.cpu - EPS);
      if (slot < best.length && sink.worth > best[slot].worth)
        best[slot] = { worth: sink.worth, cpu: spent, end, sink };
    }
  }
  for (let i = 1; i < best.length; i++) if (best[i].worth <= best[i - 1].worth) best[i] = best[i - 1];
  return best;
}

/** One plan for all rooms. CPU is the only thing they share, so each brings its curve and the CPU is split. */
export function solve(rooms: RoomProblem[], cpu: number, tune: Partial<Grid> = {}): Plan {
  const grid = { ...GRID, ...tune };
  let shared = Array.from({ length: Math.floor(cpu / grid.cpu + EPS) + 1 }, () => ({ worth: 0, took: [] as Finish[] }));
  for (const room of rooms) {
    const own = curve(room, cpu, grid);
    shared = shared.map((_, total) => {
      let split = 0;
      for (let mine = 1; mine <= total; mine++) {
        if (own[mine].worth + shared[total - mine].worth > own[split].worth + shared[total - split].worth + EPS) {
          split = mine;
        }
      }
      const rest = shared[total - split];
      return { worth: rest.worth + own[split].worth, took: [...rest.took, own[split]] };
    });
  }
  const { worth, took } = shared[shared.length - 1];
  const back = Math.min(shared.length - 1, Math.round(1 / grid.cpu));
  const cpuPrice = back > 0 ? (worth - shared[shared.length - 1 - back].worth) / (back * grid.cpu) : 0;
  const picks: Record<string, string> = {};
  took.forEach(({ end, sink }, i) => {
    if (sink) picks[rooms[i].id] = sink.id;
    for (let s: Step | null = end; s; s = s.back) if (s.took) picks[s.took.choice] = s.took.offer;
  });
  return { picks, worth, cpu: took.reduce((n, f) => n + f.cpu, 0), cpuPrice };
}
