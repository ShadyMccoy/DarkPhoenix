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

/** The one tower of the level, too far off to mend anything: near it, a tower would do the repairer's work. */
const FAR_TOWER = { type: "tower", x: 3, y: 46, energy: 1000 };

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
    const sim = homeContainerWorld(bot.file, 0.45, undefined, [FAR_TOWER]);
    const ctrlContainer = () => objects(sim).find(o => o._id === "c_ctrl");
    const reached = runUntil(sim, 2500, () => {
      const c = ctrlContainer();
      return Boolean(c && c.hits >= c.hitsMax * 0.95);
    });
    const ratio = ctrlContainer() ? ctrlContainer()!.hits / ctrlContainer()!.hitsMax : 0;
    assert.isTrue(reached, `home controller container stopped at ${(ratio * 100).toFixed(1)}% (expected >=95%)`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  const isRepairer = (sim: any, c: any): boolean =>
    c.type === "creep" && !c.spawning && (sim.memoryData.creeps?.[c.name]?.job ?? "").startsWith("repair:");

  /** Both source containers worn alike, 28 tiles apart: where the repairer works until one is whole. */
  function watchTwoWorn(ticks: number) {
    const sim = homeContainerWorld(bot.file, 1, undefined, [FAR_TOWER]);
    const worn = objects(sim).filter(o => o._id === "c_s1" || o._id === "c_s2");
    for (const c of worn) c.hits = Math.round(c.hitsMax * 0.45);
    let last = "";
    let switches = 0;
    let alive = 0;
    let working = 0;
    const whole = runUntil(sim, ticks, () => {
      const crew = objects(sim).find(c => isRepairer(sim, c));
      if (crew) alive++;
      const at = crew?.actionLog?.repair;
      const on = at && worn.find(c => c.x === at.x && c.y === at.y);
      if (on) {
        working++;
        if (last && last !== on._id) switches++;
        last = on._id;
      }
      return objects(sim).some(o => worn.some(c => c._id === o._id) && o.hits >= o.hitsMax * 0.95);
    });
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    return { whole: Boolean(whole), switches, used: working / Math.max(1, alive) };
  }

  it("a repairer stays with one worn container instead of bouncing to its twin", () => {
    const seen = watchTwoWorn(2500);
    if (process.env.SHOW) console.log(JSON.stringify(seen));
    assert.isTrue(seen.whole, "neither container was made whole");
    assert.equal(seen.switches, 0, `bounced between the two containers ${seen.switches} times`);
    assert.isAtLeast(seen.used, 0.6, `repaired in only ${(seen.used * 100).toFixed(0)}% of its ticks`);
  });

  const isMended = (sim: any) => objects(sim).some(o => o.type === "tower" && o.actionLog?.repair);
  const roadsNear = (sim: any, x: number, y: number, reach: number) =>
    objects(sim).filter(o => o.type === "road" && o.room === HOME && Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) <= reach);

  it("a tower mends the worn roads around it and no repairer is hired", () => {
    const sim = homeContainerWorld(bot.file, 1, undefined, [{ type: "tower", x: 27, y: 25, energy: 1000 }]);
    const near = roadsNear(sim, 27, 25, 5);
    assert.isAbove(near.length, 3);
    for (const r of near) r.hits = Math.round(r.hitsMax * 0.4);
    let hired = false;
    const lifted = runUntil(sim, 400, () => {
      if (objects(sim).some(c => isRepairer(sim, c))) hired = true;
      return roadsNear(sim, 27, 25, 5).every(r => r.hits >= r.hitsMax * 0.5);
    });
    assert.isTrue(lifted, "the roads beside the tower were not mended");
    assert.isFalse(hired, "hired a repairer for roads a tower covers");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a tower spends nothing on roads that are only half worn", () => {
    const sim = homeContainerWorld(bot.file, 1, undefined, [{ type: "tower", x: 27, y: 25, energy: 1000 }]);
    for (const r of roadsNear(sim, 27, 25, 5)) r.hits = Math.round(r.hitsMax * 0.7);
    let mended = false;
    runFor(sim, 200, () => {
      if (isMended(sim)) mended = true;
    });
    assert.isFalse(mended, "paid for wear that could wait");
  });

  it("a tower leaves far containers to the repairer", () => {
    const sim = homeContainerWorld(bot.file, 0.45, undefined, [{ type: "tower", x: 27, y: 28, energy: 1000 }]);
    let shots = 0;
    const lifted = runUntil(sim, 2500, () => {
      for (const o of objects(sim)) if (o.type === "tower" && o.actionLog?.repair?.x === 25 && o.actionLog.repair.y === 12) shots++;
      const c = objects(sim).find(o => o._id === "c_ctrl")!;
      return c.hits >= c.hitsMax * 0.9;
    });
    assert.equal(shots, 0, "a tower spent energy on a container out of its reach");
    assert.isTrue(lifted, "nobody repaired the far container");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("a tower at half charge keeps it for a raid", () => {
    const sim = homeContainerWorld(bot.file, 1, undefined, [{ _id: "t1", type: "tower", x: 27, y: 25, energy: 1000 }]);
    for (const r of roadsNear(sim, 27, 25, 5)) r.hits = Math.round(r.hitsMax * 0.4);
    let least = Infinity;
    let mended = false;
    runFor(sim, 200, () => {
      if (isMended(sim)) mended = true;
      least = Math.min(least, objects(sim).find(o => o._id === "t1")!.store.energy);
    });
    assert.isTrue(mended, "the tower never mended");
    assert.isAtLeast(least, 1000 / 2 - 10, "mending drained the tower");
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
