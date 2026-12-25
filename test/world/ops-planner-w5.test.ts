import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";

function alcoveTerrain(): string[] {
  const g = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : "."))
  );
  for (let x = 35; x <= 41; x++) for (let y = 22; y <= 28; y++) g[y][x] = "#";
  for (let x = 34; x <= 38; x++) g[25][x] = ".";
  return g.map(r => r.join(""));
}

describe("ops planner Wave 5 guards", function () {
  this.timeout(120000);
  const bot = opsBot("ops-planner-w5");

  it("caps upgrader target to walkable range-3 tiles in a cramped alcove without capping open rooms to range-1", () => {
    const map = alcoveTerrain();
    const cramped = new FastSim({ botFile: bot.file, logConsole: false });
    cramped.addRoom(ROOM, map, [
      { type: "controller", x: 38, y: 25, owned: true, level: 4, progress: 0 },
      { type: "spawn", x: 25, y: 25, name: "Sp0", energy: 300 },
      { type: "storage", x: 26, y: 24, energy: 200000 },
      { type: "container", x: 36, y: 25, energy: 0, freezeDecay: true },
      { type: "source", x: 10, y: 25, energy: 3000, energyCapacity: 3000 },
      ...extensions(20, { energy: 50, level: 4 }).filter((e: any) => map[e.y][e.x] !== "#")
    ]);
    let maxTarget = 0;
    let maxUpgraders = 0;
    runFor(cramped, 400, () => {
      const upOp = (plan(cramped, ROOM)?.ops ?? []).find((o: any) => o.kind === "upgrade");
      if (upOp) maxTarget = Math.max(maxTarget, upOp.target);
      const live = objects(cramped).filter(
        o => o.type === "creep" && (cramped.memoryData.creeps?.[o.name]?.job ?? "").startsWith("upgrade:")
      ).length;
      maxUpgraders = Math.max(maxUpgraders, live);
    });
    assert.equal(cramped.errors.length, 0, cramped.errors[0]);
    assert.isAtLeast(maxTarget, 1, "alcove never planned any upgraders");
    assert.isAtMost(maxTarget, 3, `alcove planned ${maxTarget} upgraders for only 3 range-3 tiles`);
    assert.isAtMost(maxUpgraders, 3, `alcove spawned ${maxUpgraders} upgraders for only 3 range-3 tiles`);

    const open = new FastSim({ botFile: bot.file, logConsole: false });
    open.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
      { type: "spawn", x: 25, y: 25, name: "Sp0", energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 300000 },
      { type: "container", x: 25, y: 12, energy: 0, freezeDecay: true },
      { type: "source", x: 25, y: 40, energy: 3000, energyCapacity: 3000 },
      ...extensions(20, { energy: 50, level: 4 })
    ]);
    let openTarget = 0;
    runFor(open, 100, () => {
      const upOp = (plan(open, ROOM)?.ops ?? []).find((o: any) => o.kind === "upgrade");
      if (upOp) openTarget = Math.max(openTarget, upOp.target);
    });
    assert.equal(open.errors.length, 0, open.errors[0]);
    assert.isAbove(openTarget, 8, `open room upgrader target (${openTarget}) was falsely capped by range-1 spots`);
  });

  it("spawns an imminent movable vital replacement early instead of idling at 100% energy when blocksVital fires", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "source", _id: "s1", x: 40, y: 25 },
      { type: "source", _id: "s2", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 100000 },
      { type: "container", x: 25, y: 12, energy: 0, freezeDecay: true },
      ...extensions(30, { level: 5, energy: 50 }),
      { type: "creep", name: "m1", body: [...Array(5).fill("work"), "move"], x: 39, y: 25, ttl: 120 },
      { type: "creep", name: "h1", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 30, y: 25, ttl: 240 },
      { type: "creep", name: "f1", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 26, y: 24, ttl: 360 }
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
      f1: { job: "fill:spawn:W0N0", arrived: true }
    };
    const eCap = 300 + 30 * 50;
    let idleFullQueued = 0;
    let vitalEarlySpawns = 0;
    for (let t = 1; t <= 600; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
      const sp = objects(sim).find(o => o.type === "spawn");
      const eNow = objects(sim)
        .filter(o => o.type === "spawn" || o.type === "extension")
        .reduce((s, o) => s + (o.store?.energy ?? 0), 0);
      const rep = sim.memoryData.opsSpawn?.[ROOM];
      if (!sp?.spawning && eNow >= eCap && rep && rep.tick === t && !rep.ready && (rep.queue?.length ?? 0) > 0) {
        idleFullQueued++;
      }
      if (rep && rep.tick === t && rep.ready && rep.rule === "vital-early") {
        vitalEarlySpawns++;
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(vitalEarlySpawns, 1, "expected vital-early to fire instead of wasting full-energy spawn ticks");
    assert.isAtMost(idleFullQueued, 5, `spawn still idled at full energy with queued work for ${idleFullQueued} ticks`);
  });

  it("never pre-spawns a stationary teller before its post is about to free", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "link", x: 25, y: 12 },
      { type: "source", _id: "s1", x: 25, y: 40 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 100000 },
      { type: "link", x: 27, y: 25 },
      ...extensions(30, { level: 5, energy: 50 }),
      { type: "creep", name: "m1", body: [...Array(5).fill("work"), "move"], x: 25, y: 39, ttl: 1400 },
      { type: "creep", name: "h1", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 25, y: 35, ttl: 1400 },
      { type: "creep", name: "f1", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 24, y: 24, ttl: 1400 },
      { type: "creep", name: "t1", body: Array(6).fill("carry"), x: 26, y: 24, ttl: 55 }
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
      f1: { job: "fill:spawn:W0N0", arrived: true },
      t1: { job: "haul:spawn:W0N0->spawn:W0N0", arrived: true }
    };
    let earlyTeller = false;
    runFor(sim, 80, tick => {
      const rep = sim.memoryData.opsSpawn?.[ROOM];
      if (rep && rep.tick === tick && rep.ready && rep.rule === "vital-early" && rep.order === "haul:spawn:W0N0->spawn:W0N0") {
        earlyTeller = true;
      }
    });
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isFalse(earlyTeller, "stationary teller was pre-spawned early while its post was still occupied");
  });
});
