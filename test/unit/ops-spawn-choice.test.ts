/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, rangeTo, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SOURCE = { x: 43, y: 25 };
const NEAR = { name: "Near", x: 40, y: 25 };
const FAR = { name: "Far", x: 10, y: 25 };

interface Situation {
  order: (typeof NEAR)[];
  exts?: number;
  busy?: string;
  empty?: string;
}

/** RCL7, the first level that allows two spawns. `order` is the order the room lists them in. */
function world(botFile: string, s: Situation) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
    { type: "source", ...SOURCE },
    ...s.order.map(p => ({ type: "spawn", ...p, energy: p.name === s.empty ? 0 : 300 })),
    ...extensions(s.exts ?? 0, { level: 7, energy: 100 })
  ]);
  const busy = objects(sim).find(o => o.type === "spawn" && o.name === s.busy);
  if (busy) {
    busy.spawning = { name: "dummy", needTime: 150, spawnTime: sim.gameTime + 150 };
    sim.roomObjects.dummy = {
      _id: "dummy",
      type: "creep",
      name: "dummy",
      room: ROOM,
      x: busy.x,
      y: busy.y,
      user: "bot",
      body: [{ type: "move", hits: 100 }],
      hits: 100,
      hitsMax: 100,
      store: {},
      storeCapacity: 0,
      spawning: true,
      fatigue: 0,
      ageTime: 1e6
    };
  }
  return sim;
}

const born = (sim: any) => objects(sim).filter(o => o.type === "creep" && o.name !== "dummy");
const spawnOf = (creep: { name: string }): string => creep.name.split("_").pop()!;
const firstBirth = (sim: any): string => {
  assert.isTrue(
    runUntil(sim, 100, () => born(sim).length > 0),
    "nothing was ever spawned"
  );
  return spawnOf(born(sim)[0] as any);
};

describe("ops spawn choice", function () {
  this.timeout(120000);
  const bot = opsBot("ops-spawn-choice");

  it("two spawns both get used", () => {
    const sim = world(bot.file, { order: [FAR, NEAR], exts: 10 });
    const used = new Set<string>();
    assert.isTrue(
      runUntil(sim, 300, () => {
        for (const c of born(sim)) used.add(spawnOf(c as any));
        return used.size === 2;
      }),
      `only ${[...used].join()} ever spawned`
    );
    assert.equal(sim.errors.length, 0);
  });

  it("the nearer spawn being busy does not wedge the order: the far one takes it", () => {
    const sim = world(bot.file, { order: [NEAR, FAR], busy: "Near" });
    assert.equal(firstBirth(sim), "Far");
  });

  it("the nearer spawn being empty still takes the order, paid from the other's energy", () => {
    const sim = world(bot.file, { order: [NEAR, FAR], empty: "Near" });
    assert.equal(firstBirth(sim), "Near");
  });

  it("two idle spawns with energy for one body hire no more than the op asks", () => hiresToTarget(0));

  for (const order of [
    [NEAR, FAR],
    [FAR, NEAR]
  ]) {
    const listed = order.map(s => s.name).join(", ");

    it(`listed ${listed}: the op is crewed from the spawn nearer the work`, () => {
      assert.equal(firstBirth(world(bot.file, { order })), "Near");
    });

    it(`listed ${listed}: the plan prices the miner's walk from the nearer spawn`, () => {
      const sim = world(bot.file, { order });
      sim.tick();
      const hire = plan(sim, ROOM).ops.find((o: any) => o.id.startsWith("spawn:mine:"));
      assert.isAtMost(hire.inputs.walk, rangeTo(NEAR, SOURCE), "walk measured from the far spawn");
    });
  }

  it("two idle spawns with energy for both bodies hire no more than the op asks", () => hiresToTarget(50));

  function hiresToTarget(exts: number): void {
    const sim = world(bot.file, { order: [FAR, NEAR], exts });
    runFor(sim, 1);
    const jobs = born(sim).map(c => sim.memoryData.creeps[(c as any).name].job as string);
    assert.isNotEmpty(jobs, "nothing was ever spawned");
    for (const op of plan(sim, ROOM).ops) {
      const hired = jobs.filter(j => j === op.id).length;
      if (hired > 0) assert.isAtMost(hired, op.target, `${op.id} over-hired on one tick`);
    }
  }
});
