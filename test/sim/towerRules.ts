/**
 * The contestants of the tower range (towerRange.js), as one bot: `Memory.rule` names the one that aims.
 * `live` is the bot's own rule. The others exist only here.
 */
import { runTowers, towerPower } from "../../src/ops/ops";

type Rule = (towers: StructureTower[], raiders: Creep[], before: Record<string, number>) => (Creep | undefined)[];

const RAID_HEAL_REACH = 3;

const reach = (a: RoomPosition, b: RoomPosition): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const missing = (c: Creep): number => c.hitsMax - c.hits;
const damage = (towers: StructureTower[], c: Creep): number =>
  towers.reduce((sum, t) => sum + towerPower(reach(t.pos, c.pos)), 0);
const weakest = (a: Creep, b: Creep): number => a.hits - b.hits || (a.id < b.id ? -1 : 1);
const most = (raiders: Creep[], worth: (c: Creep) => number): Creep =>
  raiders.reduce((best, c) => (worth(c) > worth(best) ? c : best));

/** What `healer` can give `c` this tick. Boosts are read off the body. */
function healing(healer: Creep, c: Creep): number {
  const away = reach(healer.pos, c.pos);
  if (away > RAID_HEAL_REACH) return 0;
  const each = away <= 1 ? HEAL_POWER : RANGED_HEAL_POWER;
  const boosts = BOOSTS.heal as Record<string, { heal: number }>;
  return healer.body.reduce(
    (sum, p) => sum + (p.type === HEAL && p.hits > 0 ? each * (p.boost ? boosts[p.boost as string].heal : 1) : 0),
    0
  );
}

/** Every invader healer picks the most wounded raider within reach, as the tick begins; so the pick can be known. */
function healedNow(raiders: Creep[]): (c: Creep) => number {
  const got: Record<string, number> = {};
  for (const h of raiders) {
    const near = raiders.filter(c => healing(h, c) > 0);
    if (near.length === 0) continue;
    const patient = most(near, missing);
    got[patient.id] = (got[patient.id] ?? 0) + healing(h, patient);
  }
  return c => got[c.id] ?? 0;
}

const all = (towers: StructureTower[], target: Creep | undefined): (Creep | undefined)[] => towers.map(() => target);

/** The old bot's focus fire (b137c63, docs/specs/07): who is dropping, else who is hurt, else spread to find out. */
const probe: Rule = (towers, raiders, before) => {
  const dropping = raiders.filter(c => c.hits < (before[c.id] ?? 0));
  const hurt = raiders.filter(c => missing(c) > 0);
  const fresh = raiders.filter(c => before[c.id] === undefined);
  const pool = [dropping, hurt, fresh, raiders].find(p => p.length > 0) ?? [];
  const order = [...pool].sort(weakest);
  return towers.map((_, i) => order[i % order.length]);
};

const RULES: Record<string, Rule> = {
  /** The live rule before it scanned: all at whoever is hurt most, less what every neighbouring healer could give; none if that is nobody. */
  focus: (towers, raiders) => {
    const worth = (c: Creep): number =>
      damage(towers, c) -
      raiders.filter(h => reach(h.pos, c.pos) <= 1).reduce((n, h) => n + HEAL_POWER * h.getActiveBodyparts(HEAL), 0);
    const best = most([...raiders].sort(weakest), worth);
    return all(towers, worth(best) > 0 ? best : undefined);
  },
  nearest: (towers, raiders) => towers.map(t => most(raiders, c => -reach(t.pos, c.pos))),
  probe,
  /** Whoever loses most this tick, once the healing that will really land is in. */
  foresee: (towers, raiders) => {
    const healed = healedNow(raiders);
    return all(towers, most(raiders, c => damage(towers, c) - healed(c)));
  },
  /** Whoever would be dead soonest at this tick's rate. */
  commit: (towers, raiders) => {
    const healed = healedNow(raiders);
    return all(towers, most(raiders, c => (damage(towers, c) - healed(c)) / c.hits));
  },
  /** Shots shared out among all whom no healer will treat, the weakest first. */
  split: (towers, raiders) => {
    const healed = healedNow(raiders);
    const open = raiders.filter(c => healed(c) === 0).sort(weakest);
    if (open.length === 0) return all(towers, most(raiders, c => damage(towers, c) - healed(c)));
    return towers.map((_, i) => open[i % open.length]);
  },
  /**
   * A beat of three ticks, made for three towers. Shoot three raiders; then the two left worst off, whom the healers
   * passed over; then all at the worst off.
   */
  funnel: (towers, raiders) => {
    const order = [...raiders].sort((a, b) => missing(b) - missing(a) || damage(towers, b) - damage(towers, a));
    const picked = order.slice(0, 3 - (Game.time % 3));
    return towers.map((_, i) => picked[i % picked.length]);
  },
  /** One tool for each situation: `split` round one healer or with one tower, `probe` against three, else `commit`. */
  toolbox: (towers, raiders, seen) => {
    const healers = raiders.filter(c => c.getActiveBodyparts(HEAL) > 0).length;
    const tool = healers <= 1 || towers.length === 1 ? "split" : healers === 2 ? "commit" : "probe";
    return RULES[tool](towers, raiders, seen);
  }
};

let before: Record<string, number> = {};

export function loop(): void {
  const { rule } = Memory as unknown as { rule: string };
  const [spawn] = Object.values(Game.spawns);
  const { room } = spawn;
  const raiders = room.find(FIND_HOSTILE_CREEPS);
  const towers = room.find(FIND_MY_STRUCTURES).filter(s => s.structureType === STRUCTURE_TOWER) as StructureTower[];
  if (raiders.length > 0) {
    if (rule === "live") runTowers(room.name, towers, raiders);
    else {
      const aim = RULES[rule](towers, raiders, before);
      towers.forEach((t, i) => aim[i] && t.attack(aim[i] as Creep));
    }
  }
  before = Object.fromEntries(raiders.map(c => [c.id, c.hits]));
}
