/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, rangeTo, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SOURCE = { x: 43, y: 25 };
const NEAR = { name: "Near", x: 40, y: 25 };
const MID = { name: "Mid", x: 25, y: 25 };
const FAR = { name: "Far", x: 10, y: 25 };

interface Situation {
  order: (typeof NEAR)[];
  exts?: number;
  busy?: string[];
  empty?: string;
}

/** The lowest RCL that allows this many spawns. `order` is the order the room lists them in. */
function world(botFile: string, s: Situation) {
  const sim = new FastSim({ botFile, logConsole: false });
  const level = s.order.length > 2 ? 8 : 7;
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "source", ...SOURCE },
    ...s.order.map(p => ({ type: "spawn", ...p, energy: p.name === s.empty ? 0 : 300 })),
    ...extensions(s.exts ?? 0, { level, energy: level === 8 ? 200 : 100 })
  ]);
  for (const busy of objects(sim).filter(o => o.type === "spawn" && s.busy?.includes(o.name))) {
    const id = `dummy${busy.name}`;
    busy.spawning = { name: id, needTime: 150, spawnTime: sim.gameTime + 150 };
    sim.roomObjects[id] = {
      _id: id,
      type: "creep",
      name: id,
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

const born = (sim: any) => objects(sim).filter(o => o.type === "creep" && !o.name.startsWith("dummy"));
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
    const sim = world(bot.file, { order: [NEAR, FAR], busy: ["Near"] });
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

  it("three spawns all get used", () => {
    const sim = world(bot.file, { order: [FAR, MID, NEAR], exts: 10 });
    const used = new Set<string>();
    assert.isTrue(
      runUntil(sim, 600, () => {
        for (const c of born(sim)) used.add(spawnOf(c as any));
        return used.size === 3;
      }),
      `only ${[...used].join()} ever spawned`
    );
    assert.equal(sim.errors.length, 0);
  });

  it("with two of three spawns busy, the last one takes the order", () => {
    const sim = world(bot.file, { order: [NEAR, MID, FAR], busy: ["Near", "Mid"] });
    assert.equal(firstBirth(sim), "Far");
  });

  for (const order of [
    [NEAR, MID, FAR],
    [MID, NEAR, FAR],
    [FAR, MID, NEAR]
  ]) {
    it(`listed ${order.map(s => s.name).join(", ")}: the op is crewed from the nearest of three`, () => {
      assert.equal(firstBirth(world(bot.file, { order })), "Near");
    });
  }

  for (const order of [
    [NEAR, MID, FAR],
    [NEAR, FAR, MID]
  ]) {
    it(`listed ${order.map(s => s.name).join(", ")}: nearest busy, the next nearest takes the order`, () => {
      assert.equal(firstBirth(world(bot.file, { order, busy: ["Near"] })), "Mid");
    });
  }

  it("three idle spawns with energy for every body hire no more than the op asks", () =>
    hiresToTarget(50, [FAR, MID, NEAR]));

  function hiresToTarget(exts: number, order = [FAR, NEAR]): void {
    const sim = world(bot.file, { order, exts });
    runFor(sim, 1);
    const jobs = born(sim).map(c => sim.memoryData.creeps[(c as any).name].job as string);
    assert.isNotEmpty(jobs, "nothing was ever spawned");
    for (const op of plan(sim, ROOM).ops) {
      const hired = jobs.filter(j => j === op.id).length;
      if (hired > 0) assert.isAtMost(hired, op.target, `${op.id} over-hired on one tick`);
    }
  }
});
