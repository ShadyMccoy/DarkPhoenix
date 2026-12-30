/* eslint-disable @typescript-eslint/no-explicit-any */
import * as path from "path";
import { assert } from "chai";
import { planUpgraders } from "../../src/ops/upgradeScore";
import { upgraderBody } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const ROOM = "W0N0";
const RCL8_CAPACITY = 300 + 60 * 200;

function getUserGcl(sim: any): number {
  const u = (sim.users && sim.users["bot"]) || sim.user;
  return (u && u.gcl) || 0;
}

function partsOf(creep: any): { work: number; carry: number; move: number } {
  const count = (t: string) => creep.body.filter((p: any) => p.type === t).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
}

describe("ops RCL8 single upgrader (V2-R8-SINGLE-UPGRADER)", function () {
  this.timeout(180000);
  const bot = opsBot("ops-r8-single-upgrader");

  it("3x3v2-rcl8-ss plans 1x15W2C1M matching planUpgraders instead of 2x8W1C1M", () => {
    const snapshot = path.join(__dirname, "../fixtures/3x3v2-rcl8-ss.json");
    const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false, audit: false });
    for (let t = 0; t < 30; t++) sim.tick();
    assert.deepEqual(sim.errors, []);

    const p = plan(sim, HOME);
    const op = p?.ops.find((o: any) => o.kind === "upgrade");
    assert.isOk(op, "missing upgrade op in 3x3v2-rcl8-ss plan");

    const expected = planUpgraders(
      op.inputs.supply.rate,
      RCL8_CAPACITY,
      op.inputs.dist,
      op.inputs.crew.walk,
      20
    )!;
    assert.equal(expected.count, 1, "planUpgraders should pick a single upgrader at RCL8");
    assert.equal(op.target, expected.count, `expected target ${expected.count}, got ${op.target}`);
    assert.deepEqual(op.body, { work: 15, carry: 2, move: 1 });
    assert.deepEqual(op.body, upgraderBody(RCL8_CAPACITY, expected.body.work, op.inputs.crew.walk));
  });

  it("synthetic RCL8 ctrl.link room staffs 1x15W2C1M and sustains 15 CP/t with lower intent CPU", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    const spawn = { x: 25, y: 25 };
    const ctrl = { x: 24, y: 12 };
    const storage = { x: 25, y: 23 };
    const spawnLink = { x: 27, y: 25 };
    const ctrlLink = { x: 23, y: 14 };
    const reserved = (x: number, y: number) =>
      (x === spawn.x && y === spawn.y) ||
      (x === storage.x && y === storage.y) ||
      (x === spawnLink.x && y === spawnLink.y) ||
      (x === ctrlLink.x && y === ctrlLink.y) ||
      (Math.abs(x - ctrl.x) <= 2 && Math.abs(y - ctrl.y) <= 2);

    const roads = [];
    for (let y = 14; y <= 24; y++) roads.push({ type: "road", x: 24, y, hits: 5000, hitsMax: 5000 });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", ...ctrl, owned: true, level: 8, progress: 0 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn1", ...spawn, energy: 300 },
      { type: "storage", ...storage, energy: 200000 },
      { type: "link", ...spawnLink, energy: 800 },
      { type: "link", ...ctrlLink, energy: 800 },
      ...roads,
      ...extensions(60, { level: 8, energy: 200 }).filter((e: any) => !reserved(e.x, e.y) && !(e.x === 24 && e.y >= 14 && e.y <= 24))
    ]);

    const keepFed = () => {
      for (const o of objects(sim) as any[]) {
        if (o.type === "link" && o.x === spawnLink.x && o.y === spawnLink.y) o.store.energy = 800;
        if (o.type === "extension") o.store.energy = 200;
        if (o.type === "storage" && o.store.energy < 200000) o.store.energy = 200000;
        if (o.type === "constructionSite") delete sim.roomObjects[o._id];
      }
    };

    const spawned = runUntil(sim, 600, () => {
      keepFed();
      return objects(sim).some(
        (o: any) =>
          o.type === "creep" &&
          !o.spawning &&
          sim.memoryData.creeps?.[o.name]?.job?.startsWith("upgrade:") &&
          sim.memoryData.creeps?.[o.name]?.arrived
      );
    });
    assert.isTrue(spawned, "upgrader never arrived at ctrl.link");

    const op = plan(sim, ROOM)?.ops.find((o: any) => o.kind === "upgrade");
    assert.isOk(op, "missing upgrade op");
    assert.equal(op.target, 1, `expected 1 upgrader, plan asks for ${op.target}`);

    const ups = objects(sim).filter(
      (o: any) => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job?.startsWith("upgrade:")
    );
    assert.lengthOf(ups, 1, `expected 1 live upgrader, found ${ups.length}`);
    assert.deepEqual(partsOf(ups[0]), { work: 15, carry: 2, move: 1 });
    assert.deepEqual(partsOf(ups[0]), upgraderBody(RCL8_CAPACITY, 15, op.inputs.crew.walk));

    const win = 300;
    const g0 = getUserGcl(sim);
    let emptyCtrlLinkTicks = 0;
    let prevUpEnergy: number | undefined;
    let upWithdraws = 0;
    let upUpgrades = 0;
    for (let t = 0; t < win; t++) {
      keepFed();
      const gBefore = getUserGcl(sim);
      sim.tick();
      if (getUserGcl(sim) > gBefore) upUpgrades++;
      const cl = objects(sim).find(
        (o: any) => o.type === "link" && o.x === ctrlLink.x && o.y === ctrlLink.y
      );
      if (cl && cl.store.energy === 0) emptyCtrlLinkTicks++;
      const up = objects(sim).find(
        (o: any) => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job?.startsWith("upgrade:")
      );
      const energy = up?.store?.energy ?? 0;
      if (prevUpEnergy !== undefined && energy > prevUpEnergy) upWithdraws++;
      prevUpEnergy = energy;
    }

    assert.deepEqual(sim.errors, []);
    const cpEt = (getUserGcl(sim) - g0) / win;
    const upIntentCpuEt = ((upWithdraws + upUpgrades) * 0.2) / win;
    assert.isAtLeast(cpEt, 14.9, `1x15W2C1M only sustained ${cpEt.toFixed(2)} CP/t on ctrl.link`);
    assert.equal(emptyCtrlLinkTicks, 0, `ctrl.link sat empty for ${emptyCtrlLinkTicks} ticks`);
    assert.isBelow(
      upIntentCpuEt,
      0.28,
      `1x15W2C1M used ${upIntentCpuEt.toFixed(3)} iCPU/t (${upWithdraws} withdraws, ${upUpgrades} upgrades; 1x15W1C1M is ~0.307, 2x8W1C1M is ~0.48)`
    );
  });
});
