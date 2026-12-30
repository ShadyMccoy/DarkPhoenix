/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { rangeTo } from "../sim/opsWorld";
const {
  BANK,
  CASES,
  HOME,
  KEEPER_ROOM,
  SPAWN,
  controlOf,
  keeperGymWorld,
  labelOf,
  runKeeperCase
} = require("../sim/keeperGym");

const parts = (type: string, n: number): string[] => Array(n).fill(type);
const IDLE = { botCode: "module.exports.loop = () => {};" };
const NEAR = { rcl: 8, layout: "near" };

/** Holds one source and the mineral of the near layout: kills what guards them, digs, and carries the mineral home. A wounded digger mends first. */
const CREW = `
  const { fighter, miner, digger } = Game.creeps;
  const room = Game.rooms.${KEEPER_ROOM};
  const source = room.lookForAt(LOOK_SOURCES, 9, 25)[0];
  const mineral = room.find(FIND_MINERALS)[0];
  const foes = room.find(FIND_HOSTILE_CREEPS).filter(k => k.pos.inRangeTo(source, 6) || k.pos.inRangeTo(mineral, 6));
  if (fighter) {
    fighter.heal(fighter);
    const foe = fighter.pos.findClosestByRange(foes);
    if (foe && fighter.rangedAttack(foe) === ERR_NOT_IN_RANGE) fighter.moveTo(foe, { range: 3 });
  }
  const lairs = room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR });
  const danger = pos =>
    foes.some(k => k.pos.inRangeTo(pos, 7)) || lairs.some(l => l.pos.inRangeTo(pos, 5) && l.ticksToSpawn < 10);
  const work = (creep, target) => {
    if (creep.hits < creep.hitsMax) creep.heal(creep);
    if (danger(target.pos) || creep.hits < creep.hitsMax) creep.moveTo(15, 21);
    else if (creep.harvest(target) === ERR_NOT_IN_RANGE) creep.moveTo(target);
  };
  if (miner) work(miner, source);
  if (digger) {
    const storage = Game.rooms.${HOME}.storage;
    if (digger.store.getFreeCapacity() > 0 && !digger.memory.home) work(digger, mineral);
    else {
      digger.memory.home = digger.store[mineral.mineralType] > 0;
      if (digger.transfer(storage, mineral.mineralType) === ERR_NOT_IN_RANGE) digger.moveTo(storage);
    }
  }`;

const FIGHTER = { name: "fighter", x: 14, y: 22, body: [...parts("move", 25), ...parts("ranged_attack", 15), ...parts("heal", 10)] };
const MINER = { name: "miner", x: 15, y: 21, body: [...parts("work", 10), ...parts("move", 10)] };
const DIGGER = { name: "digger", x: 15, y: 20, body: [...parts("work", 10), ...parts("carry", 4), ...parts("move", 16), ...parts("heal", 2)] };

function crewed(crew: object[], loop: string): any {
  return runKeeperCase({ botCode: `module.exports.loop = () => { ${loop} };` }, NEAR, {
    warm: 0,
    ticks: 900,
    onWorld: (sim: any) => {
      sim.addRoom(KEEPER_ROOM, sim.terrainStrings[KEEPER_ROOM], crew.map(c => ({ type: "creep", ...c })));
    }
  });
}

/** Steps from the spawn to every tile of both rooms, through the shared border. */
function stepsFromSpawn(sim: any): (room: string, x: number, y: number) => number {
  const obstacles = new Set(
    (Object.values(sim.roomObjects) as any[])
      .filter(o => !["creep", "container", "road"].includes(o.type))
      .map(o => `${o.room}:${o.x},${o.y}`)
  );
  const seen = new Map<string, number>([[`${HOME}:${SPAWN.x},${SPAWN.y}`, 0]]);
  const queue: [string, number, number][] = [[HOME, SPAWN.x, SPAWN.y]];
  const open = (room: string, x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x <= 49 && y <= 49 && sim.terrainStrings[room]?.[y * 50 + x] !== "1" && !obstacles.has(`${room}:${x},${y}`);
  for (const [room, x, y] of queue) {
    const steps = seen.get(`${room}:${x},${y}`)! + 1;
    const next: [string, number, number][] = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dy => [room, x + dx, y + dy] as [string, number, number]));
    if (room === HOME && x === 49) next.push([KEEPER_ROOM, 0, y]);
    if (room === KEEPER_ROOM && x === 0) next.push([HOME, 49, y]);
    for (const [r, nx, ny] of next) {
      if (!open(r, nx, ny) || seen.has(`${r}:${nx},${ny}`)) continue;
      seen.set(`${r}:${nx},${ny}`, steps);
      queue.push([r, nx, ny]);
    }
  }
  return (room, x, y) => Math.min(...[-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dy => seen.get(`${room}:${x + dx},${y + dy}`) ?? Infinity)));
}

describe("the keeper gym", function () {
  this.timeout(60000);

  for (const c of CASES) {
    it(`${labelOf(c)}: every source and the mineral is guarded, and can be walked to from the spawn`, () => {
      const sim = keeperGymWorld(IDLE, c);
      const steps = stepsFromSpawn(sim);
      const next = (Object.values(sim.roomObjects) as any[]).filter(o => o.room === KEEPER_ROOM);
      const lairs = next.filter(o => o.type === "keeperLair");
      const prizes = next.filter(o => o.type === "source" || o.type === "mineral");
      assert.equal(lairs.length, prizes.length);
      for (const p of prizes) {
        assert.isTrue(lairs.some(l => rangeTo(l, p) <= 5), `${p.type} ${p.x},${p.y} has no lair`);
        assert.isBelow(steps(KEEPER_ROOM, p.x, p.y), 150, `${p.type} ${p.x},${p.y} cannot be reached`);
      }
      assert.isBelow(steps(HOME, BANK.x, BANK.y), 5);
    });
  }

  it("the control is the same home with no keeper room", () => {
    const homeOf = (c: object): string[] =>
      (Object.values(keeperGymWorld(IDLE, c).roomObjects) as any[]).filter(o => o.room === HOME).map(o => `${o.type} ${o.x},${o.y}`);
    assert.deepEqual(homeOf(controlOf(NEAR)), homeOf(NEAR));
    assert.doesNotHaveAnyKeys(keeperGymWorld(IDLE, controlOf(NEAR)).rooms, [KEEPER_ROOM]);
  });

  it("a crew that kills keepers is seen to mine energy, land the mineral and lose nobody", () => {
    const r = crewed([FIGHTER, MINER, DIGGER], CREW);
    assert.isNull(r.firstError);
    assert.isAtLeast(r.kills, 4, "kills");
    assert.equal(r.lostEt, 0, "lost e/t");
    assert.isAbove(r.energyMined, 5, "energy mined");
    // Under realBorders: true, trips 2+ pass near the source keeper and lose 100 X en route (2000 HP disables 2 carry parts),
    // landing 400 X in 900t (0.444/t), 500 X in 1200t (0.417/t), and 600 X in 1400t (0.429/t).
    assert.isAbove(r.mineralLanded, 0.4, "mineral landed");
    assert.isAtMost(r.mineralLanded, r.mineralDug, "landed more than was dug");
    assert.approximately(r.mineralCreditPerTick, 4 * r.mineralLanded, 1e-9);
  });

  it("a miner sent in alone is booked as a loss", () => {
    const r = crewed([MINER], `
      const m = Game.creeps.miner;
      if (m && m.harvest(m.room.find(FIND_SOURCES)[1]) === ERR_NOT_IN_RANGE) m.moveTo(9, 24);`);
    assert.equal(r.kills, 0);
    assert.isAbove(r.lostEt, 1, "lost e/t");
  });

  it("a crash the bot catches and logs is still reported", () => {
    const r = runKeeperCase({ botCode: `module.exports.loop = () => console.log("[ops] LOOP ERROR: boom");` }, NEAR, { warm: 0, ticks: 5 });
    assert.equal(r.errorCount, 5);
    assert.include(r.firstError, "boom");
  });
});
