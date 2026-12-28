import { assert } from "chai";
import { SPAWN_RATE } from "../../src/primitives";
import { Problem, RoomStart, VirtualOp, describe as tell, keeperOp, levelOps, search, sourceCrew } from "../sim/horizon";
import { scoreReserve } from "../../src/ops/ops";
import { orderSearch } from "../sim/horizonOrder";

const rcl6 = (name: string, at: number, terminal = true): RoomStart => ({ name, at, terminal, level: 6, spare: 40 });

const keeper = keeperOp;

const terminal = (room: string): VirtualOp => ({
  id: `terminal@${room}`,
  room,
  level: 6,
  cost: 100000,
  gain: 0,
  grants: "terminal"
});

function world(rooms: RoomStart[], horizon = 200000, extra: VirtualOp[] = []): Problem {
  const ops = rooms.reduce<VirtualOp[]>(
    (all, r) => all.concat(levelOps(r, 8), [keeper(r.name, "sk1"), keeper(r.name, "sk2")]),
    extra
  );
  return { rooms, ops, horizon };
}

const doneAt = (p: Problem, id: string): number => {
  const step = search(p).steps.find(s => s.finished.includes(id));
  const next = search(p).steps[search(p).steps.indexOf(step as never) + 1];
  return step ? next?.t ?? p.horizon : Infinity;
};

describe("horizon spike: which virtual op to fund next", () => {
  const pair = world([rcl6("A", 0), rcl6("B", 1)]);

  it("pools two rooms so that one unlocks keeper mining sooner", () => {
    const pooled = search(pair);
    const apart = search({ ...pair, transfers: false });
    console.log(`apart ${Math.round(apart.earned)}\n${tell(apart)}\npooled ${Math.round(pooled.earned)}\n${tell(pooled)}`);
    console.log(`expanded ${pooled.expanded}`);
    assert.isAbove(pooled.earned, apart.earned);
    const first = pooled.steps[0].funds;
    assert.equal(first.A, first.B, "both rooms start on the same project");
  });

  it("does not build what cannot pay back inside the horizon", () => {
    const short = world([rcl6("A", 0), rcl6("B", 1)], 40000);
    assert.closeTo(search(short).earned, 80 * 40000, 1);
  });

  it("keeps far rooms without terminals to themselves", () => {
    const far = world([rcl6("A", 0, false), rcl6("B", 8, false)]);
    for (const step of search(far).steps) {
      for (const [room, op] of Object.entries(step.funds)) assert.include(op, `@${room}`);
    }
  });

  it("buys terminals when they are worth it for the pooling", function () {
    this.timeout(120000);
    const bare = [rcl6("A", 0, false), rcl6("B", 2, false)];
    const without = search(world(bare));
    const with_ = search(world(bare, 200000, [terminal("A"), terminal("B")]));
    console.log(`without ${Math.round(without.earned)}, with ${Math.round(with_.earned)}\n${tell(with_)}`);
    assert.isAbove(with_.earned, without.earned);
  });

  it("finds what exhaustive search finds", () => {
    const small: Problem = {
      rooms: [rcl6("A", 0), rcl6("B", 3)],
      horizon: 200000,
      ops: [...levelOps(rcl6("A", 0), 8), ...levelOps(rcl6("B", 3), 8), keeper("A", "sk1"), keeper("B", "sk1")]
    };
    const exact = search(small, false);
    assert.closeTo(search(small).earned, exact.earned, exact.earned * 2e-4);
    assert.isBelow(doneAt(small, "rcl7@A"), Infinity);
  });

  const held = (p: Problem): VirtualOp[] => {
    const finished = search(p).steps.reduce<string[]>((all, s) => all.concat(s.finished), []);
    return p.ops.filter(o => o.takes && finished.includes(o.id));
  };

  it("prices a keeper room from the bodies it takes", () => {
    const op = keeperOp("A", "sk1");
    console.log(`keeper gain ${op.gain.toFixed(1)} e/t, parts ${op.parts?.toFixed(3)}/t, cpu ${op.cpu?.toFixed(1)}`);
    assert.isAbove(op.parts as number, SPAWN_RATE / 2, "more than half a spawn");
    assert.isBelow(op.gain, 40);
  });

  it("never gives a room more crew than its spawns can make", () => {
    const busy = world([{ ...rcl6("A", 0), baseParts: 0.3 }, { ...rcl6("B", 1), baseParts: 0.3 }]);
    const rooms = held(busy).map(o => o.room);
    assert.deepEqual(rooms.sort(), ["A", "B"], "one keeper room each");
  });

  it("takes only the keeper rooms the CPU can run", () => {
    assert.lengthOf(held({ ...pair, cpu: 5 }), 1);
    assert.lengthOf(held({ ...pair, cpu: 10 }), 2);
  });

  const measured = (name: string, at: number): RoomStart => ({ name, at, terminal: true, level: 6, spare: 57, baseParts: 0.245 });

  it("sends a busy neighbour only what its spawn can spend, and keeps the rest", () => {
    const rooms = [measured("A", 0), measured("B", 1)];
    const ops = rooms.reduce<VirtualOp[]>((all, r) => all.concat(levelOps(r, 8, { 7: 26 }, { 7: 0.265 })), []);
    const p: Problem = { rooms, ops, horizon: 200000 };
    const pooled = search(p);
    const apart = search({ ...p, transfers: false });
    console.log(`apart ${(apart.earned / 1e6).toFixed(2)}M pooled ${(pooled.earned / 1e6).toFixed(2)}M\n${tell(pooled)}`);
    assert.isAbove(pooled.earned, apart.earned);
  });

  const chain = (n: number, top = 8, horizon = 200000): Problem => {
    const rooms = Array.from({ length: n }, (_, at) => measured(`R${at}`, at));
    const ops = rooms.reduce<VirtualOp[]>(
      (all, r, i) => all.concat(levelOps(r, top, { 7: 26 }, { 7: 0.265 }), [keeperOp(r.name, `sk${Math.floor(i / 2)}`)]),
      []
    );
    return { rooms, ops, horizon };
  };

  for (const [n, top] of [
    [2, 8],
    [3, 8]
  ]) {
    it(`searching orders earns what the exact search earns on ${n} rooms up to level ${top}`, function () {
      this.timeout(120000);
      const p = chain(n, top, n > 2 ? 80000 : 200000);
      const exact = search(p).earned;
      const fast = orderSearch(p).earned;
      console.log(`${n} rooms: exact ${(exact / 1e6).toFixed(2)}M order ${(fast / 1e6).toFixed(2)}M`);
      assert.isAbove(fast, exact * 0.99);
    });
  }

  it("plans eight rooms, and never does worse than each alone", function () {
    this.timeout(120000);
    const p = chain(8);
    const pooled = orderSearch(p);
    assert.isAtLeast(pooled.earned, orderSearch({ ...p, transfers: false }).earned - 1);
  });

  const maxed = (name: string, at: number): RoomStart => ({ name, at, terminal: true, level: 8, spare: 150, baseParts: 0.6 });
  const feeding = (receiver: RoomStart): Problem => {
    const rooms = [maxed("big", 0), receiver];
    const ops = levelOps(receiver, 8, { 7: 26 }, { 7: 0.265 });
    return { rooms, ops, horizon: 200000 };
  };

  it("has a level 8 room feed a younger one, and credits it for what lands", () => {
    const p = feeding(measured("young", 1));
    const plan = orderSearch(p);
    const alone = orderSearch({ ...p, transfers: false });
    console.log(`alone ${(alone.earned / 1e6).toFixed(2)}M fed ${(plan.earned / 1e6).toFixed(2)}M\n${tell(plan)}\ncredit ${(plan.credits.big / 1e6).toFixed(2)}M`);
    assert.isAbove(plan.earned, alone.earned);
    assert.isAbove(plan.credits.big, 0);
    assert.closeTo(plan.credits.big + plan.credits.young, 0, 1);
  });

  it("sends nothing to a room that can use no more", () => {
    const plan = orderSearch(feeding(maxed("twin", 1)));
    assert.equal(plan.credits.big, 0);
  });

  it("has a fed room drop far sources and put the spawn time into upgrading", () => {
    const sheds = [35, 35, 40, 45, 59].map(dist => {
      const crew = sourceCrew(2300, dist)!;
      const reserve = scoreReserve({ work: 0, carry: 0, move: 2, claim: 2 }, dist, 1).consumes;
      return { gain: crew.hub - reserve.energyEt / 2, parts: crew.parts + reserve.spawnPartsEt / 2 };
    });
    const fixed = orderSearch(feeding(measured("young", 1)));
    const free = orderSearch(feeding({ ...measured("young", 1), sheds }));
    const reached = (p: typeof free): number => p.steps.find(s => s.finished.includes("rcl7@young"))!;
    const at = (p: typeof free): number => p.steps[p.steps.indexOf(reached(p)) + 1].t;
    console.log(
      `level 7 at ${Math.round(at(fixed) / 1000)}k keeping sources, ${Math.round(at(free) / 1000)}k dropping them; ` +
        `total ${(fixed.earned / 1e6).toFixed(2)}M -> ${(free.earned / 1e6).toFixed(2)}M; ` +
        `credit ${(fixed.credits.big / 1e6).toFixed(2)}M -> ${(free.credits.big / 1e6).toFixed(2)}M`
    );
    assert.isBelow(at(free), at(fixed));
    assert.isAtLeast(free.earned, fixed.earned);
  });

  it("scores only energy that is used, and a level 8 room uses 15", () => {
    const plan = orderSearch({ rooms: [maxed("big", 0)], ops: [], horizon: 1000 });
    assert.closeTo(plan.earned, 15 * 1000, 1e-6);
  });

  it("keeps feeding past level 7, since idle energy scores nothing", () => {
    const plan = orderSearch(feeding(measured("young", 1)));
    const funded = plan.steps.filter(s => (s.funds.big ?? "").includes("rcl8@young"));
    assert.isAbove(funded.length, 0);
  });

  it("has a neighbour's idle spawn build upgraders for the room it feeds", () => {
    const busy = feeding(measured("young", 1));
    const roomy: Problem = { ...busy, rooms: [{ ...busy.rooms[0], baseParts: 0.4 }, busy.rooms[1]] };
    const own = orderSearch(roomy);
    const lent = orderSearch({ ...roomy, lending: true });
    console.log(`lending: total ${(own.earned / 1e6).toFixed(2)}M -> ${(lent.earned / 1e6).toFixed(2)}M, credit ${(own.credits.big / 1e6).toFixed(2)}M -> ${(lent.credits.big / 1e6).toFixed(2)}M`);
    assert.isAbove(lent.earned, own.earned);
  });

  it("gives up a maxed room's own upgrading only when the energy earns more elsewhere", () => {
    const small: RoomStart = { ...maxed("big", 0), spare: 15 };
    const receiver = measured("young", 1);
    const credit = (gain: number): number =>
      orderSearch({
        rooms: [small, receiver],
        ops: levelOps(receiver, 8, { 7: gain }, { 7: gain > 0 ? 0.265 : 0 }),
        horizon: 100000
      }).credits.big;
    assert.equal(credit(0), 0, "nothing to unlock: it upgrades its own");
    assert.isAbove(credit(26), 0, "an unlock worth more than the loss: it sends");
  });
});
