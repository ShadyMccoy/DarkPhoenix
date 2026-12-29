import type { Goods, LabPlan, Move, Spot } from "./labs";
import type { WorldNode } from "./types";

export interface BoostView {
  creep: Spot & { store: Goods; capacity: number };
  stand: Spot;
  boost: string;
  /** WORK parts to boost. */
  parts: number;
  lab: { id: string; mineral: string | null; amount: number; energy: number };
  terminal: { id: string; store: Goods };
}

export interface BoostStep {
  goTo?: Spot;
  withdraw?: Move;
  transfer?: Move;
  boost?: boolean;
  giveUp?: boolean;
}

/** Ticks a new upgrader stands at the lab. */
export const BOOST_TICKS = 15;
/** A creep not boosted this long after it was born goes to work as it is. */
const PATIENCE = 200;

const range = (a: Spot, b: Spot): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

const factorOf = (boost: string): number =>
  (BOOSTS.work as Record<string, Record<string, number>>)[boost]?.upgradeController ?? 1;

/** The strongest upgrade boost of which `store` has enough for `parts` WORK, with the lab's energy. */
export function chooseBoost(parts: number, store: Goods): string | null {
  if (parts <= 0 || (store.energy || 0) < parts * LAB_BOOST_ENERGY) return null;
  const ready = Object.keys(BOOSTS.work).filter(b => factorOf(b) > 1 && (store[b] || 0) >= parts * LAB_BOOST_MINERAL);
  return ready.sort((a, b) => factorOf(b) - factorOf(a))[0] ?? null;
}

/** Whether a boost gives more over a life than the detour of `detourTicks` takes from the `arrivalTtl` left for work. */
export const worthDetour = (boost: string, arrivalTtl: number, detourTicks: number): boolean =>
  factorOf(boost) * (arrivalTtl - detourTicks) > arrivalTtl;

/** A tile touching the terminal, a lab and a post: clear of the tenders' posts where it can be. */
export function findStand(
  labs: Spot[],
  terminal: Spot,
  posts: Spot[],
  free: (x: number, y: number) => boolean
): Spot | null {
  const spots: Spot[] = [];
  for (let x = terminal.x - 1; x <= terminal.x + 1; x++) {
    for (let y = terminal.y - 1; y <= terminal.y + 1; y++) {
      const spot = { x, y };
      const touches = (others: Spot[]): boolean => others.some(o => range(o, spot) <= 1);
      if (free(x, y) && touches(labs) && touches(posts)) spots.push(spot);
    }
  }
  return spots.find(s => !posts.some(p => range(p, s) === 0)) ?? spots[0] ?? null;
}

/** What the creep does this tick: empty the lab of other goods, load it, then be boosted. */
export function boostStep(view: BoostView): BoostStep {
  const { creep, stand, boost, parts, lab, terminal } = view;
  if (range(creep, stand) > 0) return { goTo: stand };
  const free = creep.capacity - Object.values(creep.store).reduce((n, a) => n + (a || 0), 0);
  const loaded: Goods = { [boost]: lab.mineral === boost ? lab.amount : 0, energy: lab.energy };
  const missing: Goods = {
    [boost]: parts * LAB_BOOST_MINERAL - loaded[boost],
    energy: parts * LAB_BOOST_ENERGY - loaded.energy
  };
  const held = (r: string): number => creep.store[r] || 0;
  const giveBack = (r: string): BoostStep => ({ transfer: { target: terminal.id, resource: r, amount: held(r) } });

  const foreign = Object.keys(creep.store).find(r => held(r) > 0 && r !== boost && r !== "energy");
  if (foreign) return giveBack(foreign);
  if (lab.mineral && lab.mineral !== boost && lab.amount > 0) {
    if (free > 0) return { withdraw: { target: lab.id, resource: lab.mineral, amount: Math.min(free, lab.amount) } };
    return giveBack(Object.keys(creep.store).find(r => held(r) > 0)!);
  }

  const short = [boost, "energy"].filter(r => missing[r] > 0);
  if (short.length === 0) return held(boost) > 0 ? giveBack(boost) : { boost: true };
  if (short.some(r => held(r) + (terminal.store[r] || 0) < missing[r])) {
    return held(boost) > 0 ? giveBack(boost) : { giveUp: true };
  }
  const step: BoostStep = {};
  const give = short.find(r => held(r) > 0);
  if (give) step.transfer = { target: lab.id, resource: give, amount: Math.min(held(give), missing[give]) };
  const fetch = short.find(r => held(r) < missing[r]);
  if (fetch && free > 0) {
    step.withdraw = { target: terminal.id, resource: fetch, amount: Math.min(free, missing[fetch] - held(fetch)) };
  }
  if (!give && !step.withdraw) return giveBack(Object.keys(creep.store).find(r => held(r) > 0)!);
  return step;
}

function boothLab(node: WorldNode, boost: string): StructureLab | null {
  const { labs, stand } = node;
  if (!labs || !stand) return null;
  const rank = (l: StructureLab): number => (l.mineralType === boost ? -1 : l.mineralType ? l.store[l.mineralType] : 0);
  return labs.filter(l => range(l.pos, stand) <= 1).sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** Somebody is being boosted, or about to be. */
export const boothTaken = (node: WorldNode, creeps: Creep[], tick: number): boolean =>
  creeps.some(
    c => c.memory.boost && tick <= (c.memory.boostBy ?? 0) && !c.spawning && node.stand && range(c.pos, node.stand) <= 2
  );

/** While a creep is boosted the labs rest, and a tender on its tile steps to the other post. */
export function restingPlan(node: WorldNode, tenders: Creep[], making: string | null): LabPlan {
  const { stand, posts = [] } = node;
  const other = posts.find(p => stand && range(p, stand) > 0);
  const orders = tenders
    .filter(t => stand && other && range(t.pos, stand) === 0)
    .map(t => ({ tender: t.id as string, goTo: other }));
  return { make: making, reactions: [], orders };
}

const unboosted = (creep: Creep): number => creep.body.filter(p => p.type === WORK && !p.boost).length;

/** Takes a new creep to the lab for the boost the plan offers. False once it is free to work. */
export function runBoosting(node: WorldNode, offer: string | undefined, creep: Creep, tick: number): boolean {
  const { memory } = creep;
  const { terminal, stand } = node;
  const parts = unboosted(creep);
  if (memory.boostBy === undefined) {
    if (!offer || memory.arrived || creep.getActiveBodyparts(MOVE) === 0) return false;
    memory.boost = offer;
    memory.boostBy = tick + PATIENCE;
  }
  if (!memory.boost) return false;
  const lab = boothLab(node, memory.boost);
  const free = (): false => {
    delete memory.boost;
    const cargo = (Object.keys(creep.store) as ResourceConstant[]).find(
      r => r !== RESOURCE_ENERGY && creep.store[r] > 0
    );
    if (cargo) creep.drop(cargo);
    return false;
  };
  if (!lab || !terminal || !stand || parts === 0 || tick > memory.boostBy!) return free();
  const step = boostStep({
    creep: {
      x: creep.pos.x,
      y: creep.pos.y,
      store: { ...(creep.store as unknown as Goods) },
      capacity: creep.store.getCapacity()
    },
    stand,
    boost: memory.boost,
    parts,
    lab: {
      id: lab.id,
      mineral: lab.mineralType ?? null,
      amount: lab.mineralType ? lab.store[lab.mineralType] : 0,
      energy: lab.store[RESOURCE_ENERGY]
    },
    terminal: { id: terminal.id, store: terminal.store as unknown as Goods }
  });
  const at = (id: string): StructureLab | StructureTerminal => (id === lab.id ? lab : terminal);
  const { goTo, withdraw: w, transfer: t } = step;
  if (step.giveUp) return free();
  if (goTo) creep.moveTo(goTo.x, goTo.y);
  if (w) creep.withdraw(at(w.target), w.resource as ResourceConstant, w.amount);
  if (t) creep.transfer(at(t.target), t.resource as ResourceConstant, t.amount);
  if (step.boost) lab.boostCreep(creep);
  return true;
}

/** Controller points one energy gives with these creeps at work. */
export function pointsPerEnergy(creeps: Creep[]): number {
  const work = creeps.reduce<BodyPartDefinition[]>((all, c) => all.concat(c.body.filter(p => p.type === WORK)), []);
  if (work.length === 0) return 1;
  return work.reduce((sum, p) => sum + (p.boost ? factorOf(p.boost as string) : 1), 0) / work.length;
}
