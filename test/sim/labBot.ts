import { LabWorld, labStamp, planLabs } from "../../src/ops/labs";

declare const Memory: any;

const TICKS_PER_PART = 3;
const WALK_AND_RETIRE = 40;

export function loop(): void {
  const { target, batch, count, origin, body } = Memory.lab;
  const spawn = Object.values(Game.spawns)[0];
  const room = spawn.room;
  const stamp = labStamp(count, origin);
  const structures = room.find(FIND_MY_STRUCTURES);
  const terminal = structures.find(s => s.structureType === STRUCTURE_TERMINAL) as StructureTerminal;
  const labs = structures.filter(s => s.structureType === STRUCTURE_LAB) as StructureLab[];
  const creeps = Object.values(Game.creeps).filter(c => !c.spawning);
  const world: LabWorld = {
    labs: labs.map(l => ({
      id: l.id,
      x: l.pos.x,
      y: l.pos.y,
      mineral: l.mineralType || null,
      amount: l.mineralAmount,
      cooldown: l.cooldown
    })),
    terminal: { id: terminal.id, x: terminal.pos.x, y: terminal.pos.y, store: { ...terminal.store } as any },
    tenders: creeps.map(c => ({
      id: c.id,
      x: c.pos.x,
      y: c.pos.y,
      ttl: c.ticksToLive!,
      capacity: c.store.getCapacity(),
      store: { ...c.store } as any
    })),
    posts: stamp.posts
  };
  const check = (what: string, code: number): void => {
    if (code !== OK) console.log(`FAIL ${what} ${code}`);
  };
  const plan = planLabs(world, { target, batch }, Memory.lab.make || null);
  Memory.lab.make = plan.make;
  for (const r of plan.reactions) {
    const [a, b] = r.from.map(id => Game.getObjectById(id as Id<StructureLab>)!);
    check("react", Game.getObjectById(r.lab as Id<StructureLab>)!.runReaction(a, b));
  }
  for (const o of plan.orders) {
    const creep = Game.getObjectById(o.tender as Id<Creep>)!;
    const at = (id: string): any => Game.getObjectById(id as Id<any>);
    const { withdraw: w, transfer: t } = o;
    if (w) check("withdraw", creep.withdraw(at(w.target), w.resource as ResourceConstant, w.amount));
    if (t) check("transfer", creep.transfer(at(t.target), t.resource as ResourceConstant, t.amount));
    if (o.goTo) creep.moveTo(o.goTo.x, o.goTo.y);
    if (o.retire) creep.suicide();
  }
  const lead = body.length * TICKS_PER_PART + WALK_AND_RETIRE;
  const staffed = Object.values(Game.creeps).some(c => c.spawning || c.ticksToLive! > lead);
  if (!staffed && !spawn.spawning) spawn.spawnCreep(body, `t${Game.time}`);
}
