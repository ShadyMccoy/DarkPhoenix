export interface Spot {
  x: number;
  y: number;
}

export type Goods = Record<string, number>;

export interface LabView extends Spot {
  id: string;
  mineral: string | null;
  amount: number;
  cooldown: number;
}

export interface TenderView extends Spot {
  id: string;
  ttl: number;
  capacity: number;
  store: Goods;
}

export interface LabWorld {
  labs: LabView[];
  terminal: Spot & { id: string; store: Goods };
  tenders: TenderView[];
  posts: Spot[];
}

export interface LabGoal {
  target: string;
  batch: number;
}

export interface Reaction {
  lab: string;
  from: [string, string];
}

export interface Move {
  target: string;
  resource: string;
  amount: number;
}

export interface TenderOrder {
  tender: string;
  withdraw?: Move;
  transfer?: Move;
  goTo?: Spot;
  retire?: boolean;
}

export interface LabPlan {
  make: string | null;
  reactions: Reaction[];
  orders: TenderOrder[];
}

/** Units one reaction makes. */
export const FIRE = 5;
const REACH = 2;
const LAB_CAP = 3000;
const TURNAROUND = 3;
const RETIRE_TTL = 12;
const LOAD_SHARE = 0.35;
const FREE_SHARE = 0.2;
const DRAIN_AT = 200;
const CLOSING_ROUNDS = 2;

const range = (a: Spot, b: Spot): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const sameSpot = (a: Spot, b: Spot): boolean => a.x === b.x && a.y === b.y;
const sum = (goods: Goods): number => Object.values(goods).reduce((total, n) => total + (n || 0), 0);

export function recipeOf(product: string): [string, string] | null {
  const table = REACTIONS as Record<string, Record<string, string>>;
  for (const a of Object.keys(table)) {
    for (const b of Object.keys(table[a])) if (table[a][b] === product) return [a, b];
  }
  return null;
}

export function recipeChain(target: string): string[] {
  const chain: string[] = [];
  const visit = (product: string): void => {
    const recipe = recipeOf(product);
    if (!recipe || chain.includes(product)) return;
    recipe.forEach(visit);
    chain.push(product);
  };
  visit(target);
  return chain;
}

export interface Recipe {
  /** What leaves the stock. */
  uses: Goods;
  /** What the labs must react, step by step. */
  makes: Goods;
}

/** How `amount` of `target` comes out of `stock`, taking intermediates before making more. Null when it cannot. */
export function planRecipe(target: string, amount: number, stock: Goods): Recipe | null {
  const left = { ...stock };
  const uses: Goods = {};
  const makes: Goods = {};
  const get = (resource: string, n: number, fromStock: boolean): boolean => {
    const held = fromStock ? Math.min(n, left[resource] || 0) : 0;
    if (held > 0) {
      left[resource] -= held;
      uses[resource] = (uses[resource] || 0) + held;
    }
    if (held === n) return true;
    const recipe = recipeOf(resource);
    if (!recipe) return false;
    makes[resource] = (makes[resource] || 0) + n - held;
    return recipe.every(r => get(r, n - held, true));
  };
  return get(target, amount, false) ? { uses, makes } : null;
}

/** The most of `target` the stock can make at once, or null when that is under `least`. */
export function largestBatch(target: string, least: number, most: number, stock: Goods): number | null {
  if (!planRecipe(target, least, stock)) return null;
  let fits = least;
  let over = most + 1;
  while (over - fits > 1) {
    const middle = Math.floor((fits + over) / 2);
    if (planRecipe(target, middle, stock)) fits = middle;
    else over = middle;
  }
  return fits;
}

export function ringSize(labCount: number, reactionTime: number): number {
  return reactionTime >= 3 * TURNAROUND ? 3 : Math.min(5, labCount);
}

export function firingPeriod(labCount: number, reactionTime: number): number {
  const turnaround = labCount === 3 ? 3 * TURNAROUND : labCount === 4 ? 2 * TURNAROUND : 5;
  return Math.max(reactionTime, turnaround);
}

/** With too little left for a full round of every lab, the steps of what can still be made, one after the other. */
function chooseLastStep(goal: LabGoal, current: string | null, deepestFirst: string[], stock: Goods): string | null {
  const batch = largestBatch(goal.target, FIRE, goal.batch, stock);
  const recipe = batch && planRecipe(goal.target, batch, stock);
  if (!recipe) return null;
  const open = deepestFirst.filter(
    p => (recipe.makes[p] || 0) >= FIRE && recipeOf(p)!.every(r => (stock[r] || 0) >= FIRE)
  );
  return current && open.includes(current) ? current : open[0] || null;
}

export function chooseReaction(goal: LabGoal, current: string | null, labCount: number, stock: Goods): string | null {
  const has = (resource: string): number => stock[resource] || 0;
  const wanted = (product: string, level: number): boolean => product === goal.target || has(product) < level;
  const floor = FIRE * labCount;
  if (current && wanted(current, goal.batch) && recipeOf(current)?.every(r => has(r) >= floor)) return current;
  const ready = (r: string): boolean => has(r) >= (recipeOf(r) ? goal.batch / 2 : floor);
  const deepestFirst = recipeChain(goal.target).reverse();
  const next = deepestFirst.find(p => wanted(p, goal.batch / 2) && recipeOf(p)!.every(ready));
  return next || chooseLastStep(goal, current, deepestFirst, stock);
}

export function totalStock(world: LabWorld): Goods {
  const stock: Goods = { ...world.terminal.store };
  const add = (resource: string, amount: number): void => {
    stock[resource] = (stock[resource] || 0) + amount;
  };
  for (const lab of world.labs) if (lab.mineral) add(lab.mineral, lab.amount);
  for (const tender of world.tenders) for (const r of Object.keys(tender.store)) add(r, tender.store[r]);
  return stock;
}

interface Roles {
  ring: LabView[];
  crowd: LabView[];
  holds: string[];
  needs: number[];
}

function pickRing(world: LabWorld, size: number): LabView[] {
  const reach = (lab: LabView): number => world.labs.filter(o => range(o, lab) <= REACH).length;
  const ring: LabView[] = [];
  const home = world.posts[0];
  for (const lab of [...world.labs].sort((a, b) => reach(b) - reach(a) || range(a, home) - range(b, home))) {
    if (ring.length < size && ring.every(o => range(o, lab) <= REACH)) ring.push(lab);
  }
  return ring;
}

function assignRoles(world: LabWorld, recipe: [string, string], reactionTime: number): Roles {
  const isReagent = (r: string | null): boolean => r === recipe[0] || r === recipe[1];
  const other = (r: string): string => (r === recipe[0] ? recipe[1] : recipe[0]);
  const held = (lab: LabView): number => (isReagent(lab.mineral) ? lab.amount : 0);

  const members = pickRing(world, ringSize(world.labs.length, reactionTime));
  const soonest = (a: LabView, b: LabView): number => a.cooldown - b.cooldown || held(a) - held(b);
  const lead = [...members].sort(soonest)[0];
  const followers = members.filter(lab => lab !== lead);
  const ring = [
    lead,
    ...followers.filter(lab => held(lab) > 0).sort(soonest),
    ...followers.filter(lab => held(lab) === 0).sort(soonest)
  ];
  const crowd = world.labs.filter(lab => !ring.includes(lab));

  const second = ring[1].mineral;
  const third = ring[2].mineral;
  const holds = ["", isReagent(second) ? second! : isReagent(third) ? other(third!) : recipe[0]];
  for (let i = 2; i < ring.length; i++) holds.push(other(holds[i - 1]));

  const firesWith = (lab: LabView): number =>
    ring.findIndex(
      (member, i) =>
        member.cooldown >= lab.cooldown &&
        range(lab, ring[(i + 1) % ring.length]) <= REACH &&
        range(lab, ring[(i + 2) % ring.length]) <= REACH
    );
  const firings = ring.map(() => 1);
  for (const lab of crowd) {
    const turn = firesWith(lab);
    if (turn >= 0) firings[turn]++;
  }
  const needs = ring.map((_lab, i) => FIRE * ((firings[i - 1] || 0) + (firings[i - 2] || 0)));
  return { ring, crowd, holds, needs };
}

function react(roles: Roles, recipe: [string, string], product: string): Reaction[] {
  const left = new Map(roles.ring.map(lab => [lab.id, lab.amount]));
  const reactions: Reaction[] = [];
  for (const lab of [roles.ring[0], ...roles.crowd, ...roles.ring.slice(1)]) {
    if (lab.cooldown > 0 || (lab.mineral && lab.mineral !== product) || lab.amount + FIRE > LAB_CAP) continue;
    const source = (r: string): LabView | undefined =>
      roles.ring.slice(1).find(o => o !== lab && o.mineral === r && left.get(o.id)! >= FIRE && range(o, lab) <= REACH);
    const a = source(recipe[0]);
    const b = source(recipe[1]);
    if (!a || !b) continue;
    for (const o of [a, b]) left.set(o.id, left.get(o.id)! - FIRE);
    reactions.push({ lab: lab.id, from: [a.id, b.id] });
  }
  return reactions;
}

interface Task extends Move {
  at: Spot;
}

function serviceTasks(
  world: LabWorld,
  tender: TenderView,
  roles: Roles,
  recipe: [string, string],
  product: string,
  remaining: number,
  upcoming: string[]
): { withdraws: Task[]; transfers: Task[] } {
  const { ring, crowd, holds, needs } = roles;
  const { terminal } = world;
  const withdraws: Task[] = [];
  const transfers: Task[] = [];
  const carried = (r: string): number => tender.store[r] || 0;
  const free = tender.capacity - sum(tender.store);
  const take = (from: Spot & { id: string }, resource: string, amount: number): void => {
    const fits = Math.min(amount, free);
    if (fits > 0) withdraws.push({ at: from, target: from.id, resource, amount: fits });
  };
  const give = (to: Spot & { id: string }, resource: string, amount: number): void => {
    const has = Math.min(amount, carried(resource));
    if (has > 0) transfers.push({ at: to, target: to.id, resource, amount: has });
  };
  const share = Math.min(Math.floor(tender.capacity * LOAD_SHARE), Math.max(FIRE * world.labs.length, remaining));
  const restock = (r: string): void => take(terminal, r, Math.min(share - carried(r), terminal.store[r] || 0));

  const stuck = crowd.filter(lab => lab.mineral && lab.mineral !== product);
  for (const lab of stuck.sort((a, b) => a.cooldown - b.cooldown)) {
    if (lab.cooldown <= TURNAROUND) take(lab, lab.mineral!, lab.amount);
  }
  for (const r of recipe) if (!carried(r)) restock(r);

  for (let i = 1; i < ring.length; i++) {
    const lab = ring[i];
    if (lab.mineral && lab.mineral !== holds[i]) break;
    const short = Math.min(needs[i], Math.max(FIRE, remaining)) - lab.amount;
    if (short <= 0) continue;
    if (carried(holds[i]) < short) restock(holds[i]);
    give(lab, holds[i], short);
    if (!lab.mineral) break;
  }
  ring.forEach((lab, i) => {
    if (lab.mineral && lab.mineral !== (i ? holds[i] : product)) take(lab, lab.mineral, lab.amount);
  });
  for (const lab of stuck) take(lab, lab.mineral!, lab.amount);
  for (const r of upcoming) if (!carried(r)) restock(r);

  const surplus = (r: string): number => carried(r) - (recipe.includes(r) || upcoming.includes(r) ? share : 0);
  const cargo = Object.keys(tender.store)
    .filter(r => surplus(r) > 0)
    .sort((a, b) => surplus(b) - surplus(a));
  const tight = free < tender.capacity * FREE_SHARE;
  for (const r of cargo) if (tight || r !== product || carried(r) >= DRAIN_AT) give(terminal, r, surplus(r));
  for (const r of recipe) if (carried(r) < share / 2) restock(r);
  for (const lab of crowd) {
    const finishing = remaining <= lab.amount * world.labs.length;
    if (lab.mineral === product && (lab.amount >= DRAIN_AT || finishing)) take(lab, product, lab.amount);
  }
  return { withdraws, transfers };
}

function orderFor(world: LabWorld, tender: TenderView, withdraws: Task[], transfers: Task[]): TenderOrder {
  const near = (task: Task): boolean => range(task.at, tender) <= 1;
  const bare = ({ target, resource, amount }: Task): Move => ({ target, resource, amount });
  const withdraw = withdraws.find(near);
  const transfer = transfers.find(near);
  const order: TenderOrder = { tender: tender.id };
  if (withdraw) order.withdraw = bare(withdraw);
  if (transfer) order.transfer = bare(transfer);

  const open = world.posts.filter(p => !world.tenders.some(t => t !== tender && sameSpot(t, p)));
  const far = [transfers[0], withdraws[0]].find(task => task && !near(task));
  const post = far ? open.find(p => range(p, far.at) <= 1) : open[0];
  if (post && !sameSpot(post, tender)) order.goTo = post;
  return order;
}

/** A worn-out tender banks its cargo, or hands it to its relief, before it goes. */
function retireOrder(world: LabWorld, tender: TenderView): TenderOrder {
  const cargo = Object.keys(tender.store).find(r => tender.store[r] > 0);
  if (!cargo) return { tender: tender.id, retire: true };
  const give = (target: string, fits: number): TenderOrder => {
    const amount = Math.min(tender.store[cargo], fits);
    return { tender: tender.id, transfer: { target, resource: cargo, amount } };
  };
  if (range(tender, world.terminal) <= 1) return give(world.terminal.id, Infinity);
  const room = (t: TenderView): number => t.capacity - sum(t.store);
  const relief = world.tenders.find(t => t.ttl > RETIRE_TTL && range(t, tender) <= 1 && room(t) > 0);
  if (relief) return give(relief.id, room(relief));
  return { tender: tender.id, goTo: world.posts.find(p => range(p, world.terminal) <= 1) };
}

/** Two neighbouring tiles, the first beside the terminal, from which every lab is in reach. */
export function findPosts(labs: Spot[], terminal: Spot, free: (x: number, y: number) => boolean): Spot[] | null {
  const around = (s: Spot): Spot[] => {
    const tiles: Spot[] = [];
    for (let x = s.x - 1; x <= s.x + 1; x++)
      for (let y = s.y - 1; y <= s.y + 1; y++) if (free(x, y)) tiles.push({ x, y });
    return tiles;
  };
  for (const first of around(terminal)) {
    for (const second of around(first)) {
      if (sameSpot(first, second)) continue;
      if (labs.every(l => range(l, first) <= 1 || range(l, second) <= 1)) return [first, second];
    }
  }
  return null;
}

/** With nothing to make, one tender carries what the labs hold back to the terminal. */
function clearLabs(world: LabWorld, tender: TenderView): TenderOrder {
  const cargo = Object.keys(tender.store).filter(r => tender.store[r] > 0);
  const free = tender.capacity - sum(tender.store);
  const full = world.labs.filter(l => l.mineral && l.amount > 0);
  const withdraws = full.map(l => ({ at: l, target: l.id, resource: l.mineral!, amount: Math.min(l.amount, free) }));
  const transfers = cargo.map(r => ({
    at: world.terminal,
    target: world.terminal.id,
    resource: r,
    amount: tender.store[r]
  }));
  return free > 0 && full.length > 0 ? orderFor(world, tender, withdraws, []) : orderFor(world, tender, [], transfers);
}

export function planLabs(world: LabWorld, goal: LabGoal | null, making: string | null): LabPlan {
  const stock = totalStock(world);
  const make = goal && chooseReaction(goal, making, world.labs.length, stock);
  const onPost = (t: TenderView): boolean => world.posts.some(p => sameSpot(p, t));
  const active = world.tenders.filter(t => t.ttl > RETIRE_TTL);
  const worker = active.filter(onPost).sort((a, b) => a.ttl - b.ttl)[0];
  const orders: TenderOrder[] = world.tenders.filter(t => !active.includes(t)).map(t => retireOrder(world, t));
  for (const t of active) {
    const open = world.posts.find(p => !world.tenders.some(o => sameSpot(o, p)));
    if (!onPost(t) && open) orders.push({ tender: t.id, goTo: open });
  }
  if (!goal && worker) orders.push(clearLabs(world, worker));
  if (!goal || !make) return { make, reactions: [], orders };

  const recipe = recipeOf(make)!;
  const roles = assignRoles(world, recipe, (REACTION_TIME as Goods)[make]);
  if (worker) {
    const remaining = make === goal.target ? Infinity : goal.batch - (stock[make] || 0);
    const closing = remaining <= CLOSING_ROUNDS * FIRE * world.labs.length;
    const next = closing && chooseReaction(goal, null, world.labs.length, { ...stock, [make]: goal.batch });
    const upcoming = (next && recipeOf(next)) || [];
    const { withdraws, transfers } = serviceTasks(world, worker, roles, recipe, make, remaining, upcoming);
    orders.push(orderFor(world, worker, withdraws, transfers));
  }
  return { make, reactions: react(roles, recipe, make), orders };
}
