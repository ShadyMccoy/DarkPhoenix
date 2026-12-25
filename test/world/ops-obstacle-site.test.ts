import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const UPGRADER = [...Array(12).fill("work"), "carry", "move"];
const BUILDER = [...Array(5).fill("work"), ...Array(5).fill("carry"), ...Array(5).fill("move")];

const SITE = { x: 23, y: 12 };

function blockedSiteWorld(
  botFile: string,
  structureType: string,
  opts: { blocker?: { x: number; y: number; body: string[]; job: string; energy?: number }; extra?: object[] } = {}
) {
  const blocker = opts.blocker ?? { x: SITE.x, y: SITE.y, body: UPGRADER, job: "upgrade:ctrl:c1", energy: 50 };
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", _id: "c1", x: 25, y: 10, owned: true, level: 5, progress: 0 },
    { type: "container", x: 24, y: 12, energy: 2000 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "source", _id: "s2", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 26, energy: 10000 },
    ...extensions(30, { level: 5, energy: 50 }),
    { type: "constructionSite", x: SITE.x, y: SITE.y, structureType },
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25 },
    { type: "creep", name: "m2", body: MINER, x: 11, y: 25 },
    { type: "creep", name: "h1", body: HAULER, x: 35, y: 25 },
    { type: "creep", name: "h2", body: HAULER, x: 15, y: 25 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26 },
    { type: "creep", name: "u1", body: blocker.body, x: blocker.x, y: blocker.y, energy: blocker.energy ?? 50, ttl: 700 },
    { type: "creep", name: "b1", body: BUILDER, x: 22, y: 14, energy: 250, ttl: 1200 },
    { type: "creep", name: "b2", body: BUILDER, x: 23, y: 14, energy: 250, ttl: 1200 },
    ...(opts.extra ?? [])
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", arrived: true },
    m2: { job: "mine:src:s2", arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
    h2: { job: "haul:src:s2->spawn:W0N0", arrived: true },
    f1: { job: "fill:spawn:W0N0", arrived: true },
    u1: { job: blocker.job, arrived: true, d: true },
    b1: { job: `build:${ROOM}:${SITE.x},${SITE.y}:${structureType}`, arrived: true, d: true },
    b2: { job: `build:${ROOM}:${SITE.x},${SITE.y}:${structureType}`, arrived: true, d: true }
  };
  return sim;
}

const siteAt = (sim: any, structureType: string) =>
  objects(sim).find(o => o.type === "constructionSite" && o.x === SITE.x && o.y === SITE.y && o.structureType === structureType);

const creepByName = (sim: any, name: string) => objects(sim).find(o => o.type === "creep" && o.name === name);

describe("ops obstacle construction site clearing", function () {
  this.timeout(120000);
  const bot = opsBot("ops-obstacle-site");

  it("clears a parked 12W1C1M upgrader off a controller link site and builds promptly", () => {
    const sim = blockedSiteWorld(bot.file, "link");
    const progressed = runUntil(sim, 80, () => {
      const container = objects(sim).find(o => o.type === "container" && o.x === 24 && o.y === 12);
      if (container) container.store.energy = 2000;
      const built = objects(sim).find(o => o.type === "link" && o.x === SITE.x && o.y === SITE.y);
      const site = siteAt(sim, "link");
      return Boolean(built || (site && site.progress >= 500));
    });
    const u1 = creepByName(sim, "u1");
    const site = siteAt(sim, "link");
    assert.isTrue(
      progressed,
      `controller link site stalled (progress=${site?.progress ?? "missing"}, u1=${u1 ? `${u1.x},${u1.y}` : "dead"})`
    );
    assert.isTrue(!u1 || u1.x !== SITE.x || u1.y !== SITE.y, "upgrader remained parked on the link site");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("clears a parked 12W1C1M upgrader off an extension site and builds promptly", () => {
    const sim = blockedSiteWorld(bot.file, "extension");
    const progressed = runUntil(sim, 80, () => {
      const container = objects(sim).find(o => o.type === "container" && o.x === 24 && o.y === 12);
      if (container) container.store.energy = 2000;
      const built = objects(sim).find(o => o.type === "extension" && o.x === SITE.x && o.y === SITE.y);
      const site = siteAt(sim, "extension");
      return Boolean(built || (site && site.progress >= 500));
    });
    const u1 = creepByName(sim, "u1");
    const site = siteAt(sim, "extension");
    assert.isTrue(
      progressed,
      `extension site stalled (progress=${site?.progress ?? "missing"}, u1=${u1 ? `${u1.x},${u1.y}` : "dead"})`
    );
    assert.isTrue(!u1 || u1.x !== SITE.x || u1.y !== SITE.y, "upgrader remained parked on the extension site");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("does not displace a parked upgrader standing on a non-obstacle road site", () => {
    const sim = blockedSiteWorld(bot.file, "road");
    let leftTile = false;
    runFor(sim, 10, () => {
      const container = objects(sim).find(o => o.type === "container" && o.x === 24 && o.y === 12);
      if (container) container.store.energy = 2000;
      const u1 = creepByName(sim, "u1");
      if (!u1 || u1.x !== SITE.x || u1.y !== SITE.y) leftTile = true;
    });
    assert.isFalse(leftTile, "upgrader was moved off a walkable road site");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("moves a parked upgrader off a link site to a tile still within upgrade range", () => {
    const sim = blockedSiteWorld(bot.file, "link");
    runFor(sim, 15, () => {
      const container = objects(sim).find(o => o.type === "container" && o.x === 24 && o.y === 12);
      if (container) container.store.energy = 2000;
    });
    const u1 = creepByName(sim, "u1")!;
    assert.exists(u1, "upgrader disappeared");
    assert.isTrue(u1.x !== SITE.x || u1.y !== SITE.y, "upgrader did not leave the link site");
    const ctrlDist = Math.max(Math.abs(u1.x - 25), Math.abs(u1.y - 10));
    assert.isAtMost(ctrlDist, 3, `upgrader pushed out of upgrade range (${u1.x},${u1.y})`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});
