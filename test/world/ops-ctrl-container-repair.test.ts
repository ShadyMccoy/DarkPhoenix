import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W0N0";
const REMOTE = "W1N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const UPGRADER = [...Array(6).fill("work"), "carry", "move"];

function openTerrain(): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
  );
}

const HOME_ROADS = [
  [39, 26], [38, 27], [37, 28], [36, 29], [35, 30], [34, 31], [33, 32],
  [32, 31], [31, 30], [30, 29], [29, 28], [28, 27], [27, 28], [26, 27],
  [25, 26], [24, 25], [23, 24], [22, 23], [21, 22], [20, 21], [19, 20], [18, 19],
  [11, 24], [12, 23], [13, 22], [14, 21], [15, 20], [16, 19],
  [17, 18], [18, 17], [19, 16], [20, 15], [21, 14], [22, 13], [23, 12],
  [24, 11], [25, 11], [25, 12]
];

function homeContainerWorld(botFile: string, homeWear: number, remoteWear?: number, extraHome: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(HOME, openTerrain(), [
    { _id: "ctrl0", type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { _id: "s1", type: "source", x: 40, y: 25 },
    { _id: "s2", type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "storage", x: 25, y: 27, store: { energy: 5000 } },
    { _id: "c_s1", type: "container", x: 39, y: 25, store: { energy: 500 } },
    { _id: "c_s2", type: "container", x: 11, y: 25, store: { energy: 500 } },
    { _id: "c_ctrl", type: "container", x: 25, y: 12, store: { energy: 500 } },
    ...HOME_ROADS.map(([x, y]) => ({ type: "road", x, y })),
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "m2", body: MINER, x: 11, y: 25 },
    { type: "creep", name: "h1", body: HAULER, x: 35, y: 30 },
    { type: "creep", name: "h2", body: HAULER, x: 15, y: 20 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 },
    ...extraHome
  ]);
  const mem: Record<string, object> = {
    m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
    m2: { job: "mine:src:s2", opRoom: HOME, arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", opRoom: HOME, arrived: true },
    h2: { job: "haul:src:s2->spawn:W0N0", opRoom: HOME, arrived: true },
    f1: { job: "fill:spawn:W0N0", opRoom: HOME, arrived: true }
  };
  if (remoteWear !== undefined) {
    sim.addRoom(REMOTE, openTerrain(), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { _id: "rs1", type: "source", x: 40, y: 25 },
      { _id: "c_rem", type: "container", x: 41, y: 25, store: { energy: 500 } },
      { type: "creep", name: "rm1", body: MINER, x: 41, y: 25 },
      { type: "creep", name: "rh1", body: HAULER, x: 46, y: 25 }
    ]);
    mem.rm1 = { job: "mine:src:rs1", opRoom: HOME, arrived: true };
    mem.rh1 = { job: "haul:src:rs1->spawn:W0N0", opRoom: HOME, arrived: true };
  }
  sim.memoryData.creeps = mem;
  for (const c of objects(sim).filter(o => o.type === "container" && o.room === HOME)) {
    c.hits = Math.round(c.hitsMax * (c._id === "c_ctrl" ? homeWear : 1));
  }
  if (remoteWear !== undefined) {
    for (const c of objects(sim).filter(o => o.type === "container" && o.room === REMOTE)) {
      c.hits = Math.round(c.hitsMax * remoteWear);
    }
  }
  return sim;
}

describe("ops home container repair and consolidated controller drops", function () {
  this.timeout(120000);
  const bot = opsBot("ops-ctrl-container-repair");

  it("repairs a home controller container below 50% up to at least 95%", () => {
    const sim = homeContainerWorld(bot.file, 0.45);
    const ctrlContainer = () => objects(sim).find(o => o._id === "c_ctrl");
    const reached = runUntil(sim, 2500, () => {
      const c = ctrlContainer();
      return Boolean(c && c.hits >= c.hitsMax * 0.95);
    });
    const ratio = ctrlContainer() ? ctrlContainer()!.hits / ctrlContainer()!.hitsMax : 0;
    assert.isTrue(reached, `home controller container stopped at ${(ratio * 100).toFixed(1)}% (expected >=95%)`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("ignores a home container at 70% when no repairer is active", () => {
    const sim = homeContainerWorld(bot.file, 0.7);
    let hired = false;
    runFor(sim, 300, () => {
      if ((plan(sim, HOME)?.ops ?? []).some((o: any) => o.kind === "repair")) hired = true;
      if (objects(sim).some(c => c.type === "creep" && c.name.startsWith("repair_"))) hired = true;
    });
    assert.isFalse(hired, "hired a repairer for a home container at 70%");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("ignores a remote container below 50% even at urgent wear", () => {
    const sim = homeContainerWorld(bot.file, 1.0, 0.2);
    let hired = false;
    runFor(sim, 300, () => {
      if ((plan(sim, HOME)?.ops ?? []).some((o: any) => o.kind === "repair")) hired = true;
      if (objects(sim).some(c => c.type === "creep" && c.name.startsWith("repair_"))) hired = true;
    });
    assert.isFalse(hired, "hired a repairer for a damaged remote container");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("yields a 35% home container to a standing build site while a 10% container preempts it", () => {
    const site = [{ _id: "site_tower", type: "constructionSite", structureType: "tower", x: 27, y: 25, progress: 0, progressTotal: 5000 }];
    const yielding = homeContainerWorld(bot.file, 0.35, undefined, site);
    let sawBuild = false;
    let sawRepairAt35 = false;
    runFor(yielding, 50, () => {
      const ops = plan(yielding, HOME)?.ops ?? [];
      if (ops.some((o: any) => o.kind === "build")) sawBuild = true;
      if (ops.some((o: any) => o.kind === "repair")) sawRepairAt35 = true;
    });
    assert.isTrue(sawBuild, "expected standing build site to be planned while container is at 35%");
    assert.isFalse(sawRepairAt35, "35% container should yield to a standing build site");
    assert.equal(yielding.errors.length, 0, yielding.errors[0]);

    const urgent = homeContainerWorld(bot.file, 0.1, undefined, site);
    const preempted = runUntil(urgent, 50, () => {
      const ops = plan(urgent, HOME)?.ops ?? [];
      const rep = ops.find((o: any) => o.kind === "repair");
      const bld = ops.find((o: any) => o.kind === "build");
      return Boolean(rep && (!bld || (rep.priority ?? 0) > (bld.priority ?? 0)));
    });
    assert.isTrue(preempted, "10% container should preempt a standing build site");
    assert.equal(urgent.errors.length, 0, urgent.errors[0]);
  });

  it("consolidates controller overflow drops onto a single tile when a controller link stands", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const haulers = [
      { name: "bh1", x: 23, y: 10 },
      { name: "bh2", x: 27, y: 10 },
      { name: "bh3", x: 23, y: 12 },
      { name: "bh4", x: 27, y: 12 }
    ];
    sim.addRoom(HOME, BORDERED_TERRAIN, [
      { _id: "ctrl0", type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { _id: "clink", type: "link", x: 25, y: 12, store: { energy: 800 } },
      { _id: "s1", type: "source", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { level: 5, energy: 50 }),
      { type: "storage", x: 25, y: 27, store: { energy: 50000 } },
      { type: "container", x: 39, y: 25, store: { energy: 500 }, freezeDecay: true },
      { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
      { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 },
      { type: "creep", name: "u1", body: UPGRADER, x: 25, y: 13, energy: 50 },
      ...haulers.map(h => ({
        type: "creep",
        name: h.name,
        body: HAULER,
        x: h.x,
        y: h.y,
        energy: 300
      }))
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
      f1: { job: `fill:${HOME}`, opRoom: HOME, arrived: true },
      u1: { job: "upgrade:ctrl:ctrl0", opRoom: HOME, arrived: true }
    };
    for (const h of haulers) {
      sim.memoryData.creeps[h.name] = { job: `haul:spawn:${HOME}->ctrl:ctrl0`, opRoom: HOME, arrived: true, d: true };
    }
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) if (o.type === "constructionSite") delete sim.roomObjects[id];
      tick();
    };

    const dropTiles = new Set<string>();
    runFor(sim, 25, () => {
      for (const o of objects(sim)) {
        if (o.type === "energy" && o.room === HOME && Math.max(Math.abs(o.x - 25), Math.abs(o.y - 10)) <= 3) {
          dropTiles.add(`${o.x},${o.y}`);
        }
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(dropTiles.size, 1, "no overflow energy was dropped near the controller");
    assert.equal(
      dropTiles.size,
      1,
      `controller overflow drops scattered across ${dropTiles.size} tiles: ${[...dropTiles].join(" ")}`
    );
  });

  it("consolidates bare-controller drops onto an existing open pile within range 2", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const haulers = [
      { name: "bh1", x: 23, y: 10 },
      { name: "bh2", x: 27, y: 10 },
      { name: "bh3", x: 23, y: 12 },
      { name: "bh4", x: 27, y: 12 }
    ];
    sim.addRoom(HOME, BORDERED_TERRAIN, [
      { _id: "ctrl0", type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { _id: "s1", type: "source", x: 40, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(20, { level: 4, energy: 50 }),
      { type: "storage", x: 25, y: 27, store: { energy: 50000 } },
      { type: "container", x: 39, y: 25, store: { energy: 500 }, freezeDecay: true },
      { type: "energy", x: 25, y: 11, energy: 500 },
      { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
      { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 },
      ...haulers.map(h => ({
        type: "creep",
        name: h.name,
        body: HAULER,
        x: h.x,
        y: h.y,
        energy: 300
      }))
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", opRoom: HOME, arrived: true },
      f1: { job: `fill:${HOME}`, opRoom: HOME, arrived: true }
    };
    for (const h of haulers) {
      sim.memoryData.creeps[h.name] = { job: `haul:spawn:${HOME}->ctrl:ctrl0`, opRoom: HOME, arrived: true, d: true };
    }
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) if (o.type === "constructionSite") delete sim.roomObjects[id];
      tick();
    };

    const dropTiles = new Set<string>();
    runFor(sim, 25, () => {
      for (const o of objects(sim)) {
        if (o.type === "energy" && o.room === HOME && Math.max(Math.abs(o.x - 25), Math.abs(o.y - 10)) <= 3) {
          dropTiles.add(`${o.x},${o.y}`);
        }
      }
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.deepEqual([...dropTiles], ["25,11"]);
  });
});
