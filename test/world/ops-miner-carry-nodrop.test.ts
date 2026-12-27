/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BodyShape } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const SOURCE = { x: 40, y: 25 };
const SPAWN_CAPACITY = 300;
const EXTENSION_CAPACITY: Record<number, number> = { 6: 50, 7: 100, 8: 200 };

const body = (spec: string): string[] => {
  const out: string[] = [];
  const map: Record<string, string> = { W: "work", C: "carry", M: "move" };
  for (const [, n, t] of Array.from(spec.matchAll(/(\d+)([WCM])/g))) {
    for (let i = 0; i < Number(n); i++) out.push(map[t]);
  }
  return out;
};

function makeRoom(
  botFile: string,
  opts: { rcl: number; spawns?: number; exts: number; extra?: Record<string, unknown>[] }
) {
  const sim = new FastSim({ botFile, logConsole: false });
  const spawns = Array.from({ length: opts.spawns ?? 1 }, (_, i) => ({
    type: "spawn",
    name: `Spawn${i + 1}`,
    x: SPAWN.x - i * 2,
    y: SPAWN.y,
    energy: SPAWN_CAPACITY
  }));
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: opts.rcl, progress: 0 },
    { type: "source", ...SOURCE },
    ...spawns,
    ...extensions(opts.exts, { level: opts.rcl, energy: EXTENSION_CAPACITY[opts.rcl] ?? 50 }),
    ...(opts.extra ?? [])
  ]);
  return sim;
}

function topUp(sim: any, rcl: number): void {
  const extCap = EXTENSION_CAPACITY[rcl] ?? 50;
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = SPAWN_CAPACITY;
    if (o.type === "extension") o.store.energy = extCap;
  }
}

function groundEnergyAt(sim: any, x: number, y: number): number {
  return objects(sim)
    .filter(o => o.type === "energy" && o.x === x && o.y === y)
    .reduce((sum, o) => sum + (o.energy ?? 0), 0);
}

function shapeOf(shape: BodyShape): BodyShape {
  return { work: shape.work, carry: shape.carry, move: shape.move };
}

describe("MINER-CARRY-NODROP: 5W1C1M bare-source mining without drop intents", function () {
  this.timeout(60000);
  const bot = opsBot("ops-miner-carry-nodrop");

  it("emits 0 drop intents and auto-overflows excess energy to ground while holding 50e in CARRY", () => {
    const sim = makeRoom(bot.file, {
      rcl: 7,
      spawns: 2,
      exts: 50,
      extra: [
        {
          type: "creep",
          name: "miner_nodrop",
          x: SOURCE.x - 1,
          y: SOURCE.y,
          body: body("5W1C1M"),
          energy: 0
        }
      ]
    });
    assert.isTrue(
      runUntil(sim, 5, () => {
        topUp(sim, 7);
        return Boolean(plan(sim, ROOM)?.ops?.some((op: any) => op.kind === "mine"));
      }),
      "planner never produced a mine op"
    );
    const mineOp = plan(sim, ROOM).ops.find((op: any) => op.kind === "mine");
    const srcNodeId: string = mineOp.inputs.sourceNodeId;
    const miner = objects(sim).find(o => o.type === "creep" && o.name === "miner_nodrop")!;
    assert.exists(miner);
    sim.memoryData.creeps = {
      miner_nodrop: { job: `mine:${srcNodeId}`, opRoom: ROOM, arrived: true }
    };

    const minerId = miner._id;
    let drops = 0;
    let harvests = 0;
    const origProcess = sim._processRooms.bind(sim);
    sim._processRooms = (intentList: Record<string, any>) => {
      const it = intentList[minerId];
      if (it?.drop) drops++;
      if (it?.harvest) harvests++;
      return origProcess(intentList);
    };

    runFor(sim, 12, () => topUp(sim, 7));

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(drops, 0, "5W1C1M miner must emit 0 drop intents");
    assert.isAtLeast(harvests, 10, "5W1C1M miner should keep harvesting every tick");
    const liveMiner = sim.roomObjects[minerId];
    assert.equal(liveMiner.store.energy, 50, "miner should hold 50e decay-free in CARRY");
    assert.isAbove(
      groundEnergyAt(sim, liveMiner.x, liveMiner.y),
      0,
      "excess harvested energy should auto-overflow to ground"
    );
  });

  it("transfers directly to an adjacent hauler via besideMiner with 0 drop intents and 0 ground decay", () => {
    const sim = makeRoom(bot.file, {
      rcl: 7,
      spawns: 2,
      exts: 50,
      extra: [
        {
          type: "creep",
          name: "miner_xfer",
          x: SOURCE.x - 1,
          y: SOURCE.y,
          body: body("5W1C1M"),
          energy: 50
        },
        {
          type: "creep",
          name: "hauler_adj",
          x: SOURCE.x - 2,
          y: SOURCE.y,
          body: body("5C5M"),
          energy: 0
        }
      ]
    });
    const miner = objects(sim).find(o => o.type === "creep" && o.name === "miner_xfer")!;
    const hauler = objects(sim).find(o => o.type === "creep" && o.name === "hauler_adj")!;
    const src = objects(sim).find(o => o.type === "source")!;
    const srcNodeId = `src:${src._id}`;
    sim.memoryData.creeps = {
      miner_xfer: { job: `mine:${srcNodeId}`, opRoom: ROOM, arrived: true },
      hauler_adj: { job: `haul:${srcNodeId}->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: false }
    };

    const minerId = miner._id;
    const haulerId = hauler._id;
    let drops = 0;
    let transfers = 0;
    let harvests = 0;
    const origProcess = sim._processRooms.bind(sim);
    sim._processRooms = (intentList: Record<string, any>) => {
      const it = intentList[minerId];
      if (it?.drop) drops++;
      if (it?.transfer) transfers++;
      if (it?.harvest) harvests++;
      return origProcess(intentList);
    };

    sim.tick();

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(drops, 0, "5W1C1M miner must emit 0 drop intents");
    assert.equal(transfers, 1, "miner should transfer directly to adjacent hauler");
    assert.equal(harvests, 1, "miner should also harvest on the transfer tick");
    assert.equal(sim.roomObjects[haulerId].store.energy, 50, "hauler should receive 50e directly");
    assert.equal(sim.roomObjects[minerId].store.energy, 10, "miner should refill CARRY with tick's 10e harvest");
    assert.equal(groundEnergyAt(sim, SOURCE.x - 1, SOURCE.y), 0, "no energy should touch the ground");
  });

  it("keeps chunk-drop for opening 2W1C1M (workParts < 5) when full with no taker while 5W1C1M emits 0 drops", () => {
    const runMiner = (spec: string, rcl: number, spawns: number, exts: number) => {
      const sim = makeRoom(bot.file, {
        rcl,
        spawns,
        exts,
        extra: [
          {
            type: "creep",
            name: "miner_case",
            x: SOURCE.x - 1,
            y: SOURCE.y,
            body: body(spec),
            energy: 50
          }
        ]
      });
      const miner = objects(sim).find(o => o.type === "creep" && o.name === "miner_case")!;
      const src = objects(sim).find(o => o.type === "source")!;
      const srcNodeId = `src:${src._id}`;
      sim.memoryData.creeps = {
        miner_case: { job: `mine:${srcNodeId}`, opRoom: ROOM, arrived: true }
      };

      const minerId = miner._id;
      let drops = 0;
      let harvests = 0;
      const origProcess = sim._processRooms.bind(sim);
      sim._processRooms = (intentList: Record<string, any>) => {
        const it = intentList[minerId];
        if (it?.drop) drops++;
        if (it?.harvest) harvests++;
        return origProcess(intentList);
      };

      sim.tick();

      assert.equal(sim.errors.length, 0, sim.errors[0]);
      const liveMiner = sim.roomObjects[minerId];
      return {
        drops,
        harvests,
        carryEnergy: liveMiner.store.energy,
        groundEnergy: groundEnergyAt(sim, liveMiner.x, liveMiner.y)
      };
    };

    const opening = runMiner("2W1C1M", 2, 1, 5);
    assert.equal(opening.drops, 1, "2W1C1M (workParts < 5) must still emit drop when full with no taker");
    assert.equal(opening.harvests, 1, "2W1C1M should also harvest on the drop tick");
    assert.isAbove(opening.groundEnergy, 0, "2W1C1M should chunk-drop energy onto the ground");

    const rcl7 = runMiner("5W1C1M", 7, 2, 50);
    assert.equal(rcl7.drops, 0, "5W1C1M (workParts >= 5) must emit 0 drop intents");
    assert.equal(rcl7.harvests, 1, "5W1C1M should harvest on the tick");
    assert.equal(rcl7.carryEnergy, 50, "5W1C1M should retain 50e decay-free in CARRY");
    assert.isAbove(rcl7.groundEnergy, 0, "5W1C1M should auto-overflow excess harvested energy to ground");
  });

  const PLANNER_CASES: {
    name: string;
    rcl: number;
    spawns: number;
    exts: number;
    expectedBudget: number;
    expectedBody: BodyShape;
  }[] = [
    {
      name: "RCL7 with 2 spawns and 50 exts (budget 5600 >= 5000) selects 5W1C1M",
      rcl: 7,
      spawns: 2,
      exts: 50,
      expectedBudget: 5600,
      expectedBody: { work: 5, carry: 1, move: 1 }
    },
    {
      name: "RCL6 with 1 spawn and 40 exts (budget 2300) keeps 5W1M",
      rcl: 6,
      spawns: 1,
      exts: 40,
      expectedBudget: 2300,
      expectedBody: { work: 5, carry: 0, move: 1 }
    },
    {
      name: "RCL7 with 1 spawn and 40 exts (budget 4300 < 5000) keeps 5W1M",
      rcl: 7,
      spawns: 1,
      exts: 40,
      expectedBudget: 4300,
      expectedBody: { work: 5, carry: 0, move: 1 }
    }
  ];

  for (const c of PLANNER_CASES) {
    it(`planner: ${c.name}`, () => {
      const sim = makeRoom(bot.file, { rcl: c.rcl, spawns: c.spawns, exts: c.exts });
      assert.isTrue(
        runUntil(sim, 10, () => {
          topUp(sim, c.rcl);
          return Boolean(plan(sim, ROOM)?.ops?.some((op: any) => op.kind === "mine"));
        }),
        "planner never produced a mine op"
      );
      const extCap = EXTENSION_CAPACITY[c.rcl] ?? 50;
      const roomCap = objects(sim).reduce(
        (sum, o) => sum + (o.type === "spawn" ? SPAWN_CAPACITY : o.type === "extension" ? extCap : 0),
        0
      );
      assert.equal(roomCap, c.expectedBudget);
      const mineOp = plan(sim, ROOM).ops.find((op: any) => op.kind === "mine");
      assert.deepEqual(shapeOf(mineOp.inputs.crew.body), c.expectedBody);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }
});
