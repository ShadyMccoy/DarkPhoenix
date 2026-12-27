import { assert } from "chai";
import { BORDERED_TERRAIN, SimObject, objects, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const parts = (type: string, n: number): string[] => Array(n).fill(type);

function world(loop: string, level: number, creep: object, terrain = BORDERED_TERRAIN) {
  const sim = new FastSim({ botCode: `module.exports.loop = () => { ${loop} };` });
  sim.addRoom("W0N0", terrain, [
    { type: "controller", x: 25, y: 10, owned: true, level, progress: 0 },
    { type: "creep", name: "c", energy: 500, ...creep }
  ]);
  return sim;
}

const creepIn = (sim: any): SimObject => objects(sim).find(o => o.type === "creep")!;

describe("fastSim physics: per-tick engine scratch values do not carry over", () => {
  it("a creep that stood still pays full fatigue when it walks off road", () => {
    const sim = world("if (Game.time > 20) Game.creeps.c.move(LEFT);", 4, {
      x: 40,
      y: 30,
      body: [...parts("carry", 10), ...parts("move", 5)]
    });
    runFor(sim, 20);
    const start = creepIn(sim).x;
    runFor(sim, 20);
    assert.equal(start - creepIn(sim).x, 10, "tiles walked in 20 ticks at 2 ticks a tile");
    assert.equal(sim.errors.length, 0);
  });

  it("the level 8 upgrade cap is per tick, not per lifetime", () => {
    const sim = world("Game.creeps.c.upgradeController(Game.rooms.W0N0.controller);", 8, {
      x: 25,
      y: 12,
      body: [...parts("work", 10), ...parts("carry", 10), "move"]
    });
    runFor(sim, 20);
    assert.equal(500 - creepIn(sim).store.energy, 200, "energy upgraded at 10 a tick");
    assert.equal(sim.errors.length, 0);
  });
});

describe("fastSim physics: moveTo reaches a target in another room, as the engine does", () => {
  it("walks out of its room and stops in range of the target", () => {
    const open = Array(50).fill(".".repeat(50));
    const sim = world(
      "Game.creeps.c.moveTo(new RoomPosition(10, 25, 'W1N0'), { range: 1 });",
      4,
      { x: 5, y: 25, body: ["carry", "move"] },
      open
    );
    sim.addRoom("W1N0", open, []);
    runFor(sim, 80);
    const c: any = creepIn(sim);
    assert.equal(c.room, "W1N0");
    assert.isAtMost(Math.max(Math.abs(c.x - 10), Math.abs(c.y - 25)), 1);
    assert.equal(sim.errors.length, 0);
  });
});

function terrainWith(tiles: Array<{ x: number; y: number; ch: "~" | "#" }>): string[] {
  const rows = BORDERED_TERRAIN.slice();
  for (const { x, y, ch } of tiles) {
    rows[y] = rows[y].slice(0, x) + ch + rows[y].slice(x + 1);
  }
  return rows;
}

function emptyWorld(terrain: string[], roomObjects: object[]) {
  const sim = new FastSim({ botCode: "module.exports.loop = () => {};" });
  sim.addRoom("W0N0", terrain, roomObjects);
  return sim;
}

const roadAt = (sim: any, x: number, y: number): SimObject | undefined =>
  objects(sim).find(o => o.type === "road" && o.x === x && o.y === y);

describe("fastSim physics: placed roads inherit terrain-scaled hits and honor overrides", () => {
  it("starts a placed swamp road at 25,000 / 25,000 and survives over 10,000 idle ticks", () => {
    // Asymmetric coordinates verify y * 50 + x terrain lookup.
    const sim = emptyWorld(terrainWith([{ x: 10, y: 20, ch: "~" }]), [
      { type: "road", x: 10, y: 20 }
    ]);
    const initial: any = roadAt(sim, 10, 20);
    assert.isDefined(initial);
    assert.equal(initial.hits, 25000, "swamp road initial hits");
    assert.equal(initial.hitsMax, 25000, "swamp road hitsMax");

    runFor(sim, 10500);
    const after: any = roadAt(sim, 10, 20);
    assert.isDefined(after, "swamp road should still exist after 10,500 idle ticks");
    assert.equal(after.hits, 20000, "swamp road decayed 10 times at 500 hits per 1,000 ticks");
    assert.equal(after.hitsMax, 25000);
    assert.equal(sim.errors.length, 0);
  });

  it("starts a placed wall road at 750,000 / 750,000", () => {
    const sim = emptyWorld(terrainWith([{ x: 15, y: 25, ch: "#" }]), [
      { type: "road", x: 15, y: 25 }
    ]);
    const road: any = roadAt(sim, 15, 25);
    assert.isDefined(road);
    assert.equal(road.hits, 750000, "wall road initial hits");
    assert.equal(road.hitsMax, 750000, "wall road hitsMax");
    assert.equal(sim.errors.length, 0);
  });

  it("starts a placed plain road at 5,000 / 5,000 and honors explicit hits and hitsMax", () => {
    const sim = emptyWorld(terrainWith([{ x: 12, y: 22, ch: "~" }]), [
      { type: "road", x: 10, y: 10 },
      { type: "road", x: 11, y: 10, hits: 1234 },
      { type: "road", x: 12, y: 22, hits: 4000 },
      { type: "road", x: 13, y: 10, hits: 800, hitsMax: 10000 },
      { type: "road", x: 14, y: 10, hitsMax: 12000 }
    ]);

    const plain: any = roadAt(sim, 10, 10);
    assert.equal(plain.hits, 5000);
    assert.equal(plain.hitsMax, 5000);

    const plainWithHits: any = roadAt(sim, 11, 10);
    assert.equal(plainWithHits.hits, 1234);
    assert.equal(plainWithHits.hitsMax, 5000);

    const swampWithHits: any = roadAt(sim, 12, 22);
    assert.equal(swampWithHits.hits, 4000);
    assert.equal(swampWithHits.hitsMax, 25000);

    const withBoth: any = roadAt(sim, 13, 10);
    assert.equal(withBoth.hits, 800);
    assert.equal(withBoth.hitsMax, 10000);

    const withHitsMaxOnly: any = roadAt(sim, 14, 10);
    assert.equal(withHitsMaxOnly.hits, 12000);
    assert.equal(withHitsMaxOnly.hitsMax, 12000);

    assert.equal(sim.errors.length, 0);
  });
});

describe("fastSim physics: GCL, claimController, unclaim, and snapshot sync", () => {
  const { gclForLevel } = require("../sim/fastSim");
  const fs = require("fs");
  const os = require("os");
  const path = require("path");

  it("blocks claimController with ERR_GCL_NOT_ENOUGH at GCL 1 when one room is owned", () => {
    const sim = new FastSim({
      botCode: `
        module.exports.loop = () => {
          const c = Game.creeps.claimer;
          if (!c) return;
          Memory.lastRc = c.claimController(Game.rooms.W1N1.controller);
          Memory.gclLevel = Game.gcl.level;
        };
      `
    });
    sim.addRoom("W0N1", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 }
    ]);
    sim.addRoom("W1N1", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "creep", name: "claimer", x: 25, y: 11, body: ["claim", "move"] }
    ]);
    runFor(sim, 2);
    assert.equal(sim.memoryData.gclLevel, 1);
    assert.equal(sim.memoryData.lastRc, -15, "ERR_GCL_NOT_ENOUGH");
    const ctrl: any = objects(sim).find(o => o.room === "W1N1" && o.type === "controller");
    assert.isNull(ctrl.user);
    assert.equal(ctrl.level, 0);
    assert.equal(sim.errors.length, 0);
  });

  it("allows claiming at gclLevel=30, upgrades sources to 3,000 cap, and supports unclaim", () => {
    const sim = new FastSim({
      gclLevel: 30,
      botCode: `
        module.exports.loop = () => {
          Memory.gclLevel = Game.gcl.level;
          const ctrl = Game.rooms.W1N1.controller;
          const c = Game.creeps.claimer;
          if (Game.time === 1 && c) Memory.claimRc = c.claimController(ctrl);
          if (Game.time === 5 && ctrl.my) Memory.unclaimRc = ctrl.unclaim();
        };
      `
    });
    sim.addRoom("W0N1", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 }
    ]);
    sim.addRoom("W1N1", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", x: 15, y: 15, energy: 1500, energyCapacity: 1500 },
      { type: "creep", name: "claimer", x: 25, y: 11, body: ["claim", "move"] }
    ]);
    runFor(sim, 3);
    assert.equal(sim.memoryData.gclLevel, 30);
    assert.equal(sim.memoryData.claimRc, 0, "claimController returns OK");
    assert.includeMembers(sim.user.rooms, ["W0N1", "W1N1"]);
    const ctrl: any = objects(sim).find(o => o.room === "W1N1" && o.type === "controller");
    const src: any = objects(sim).find(o => o.room === "W1N1" && o.type === "source");
    assert.equal(ctrl.user, "bot");
    assert.equal(ctrl.level, 1);
    assert.equal(src.energyCapacity, 3000, "owned room source capacity upgrades to 3000");

    runFor(sim, 3);
    assert.equal(sim.memoryData.unclaimRc, 0, "unclaim returns OK");
    assert.isNull(ctrl.user);
    assert.equal(ctrl.level, 0);
    assert.deepEqual(sim.user.rooms, ["W0N1"]);
    assert.equal(sim.errors.length, 0);
  });

  it("keeps sim.user aliased with sim.users.bot and honors gclLevel override across snapshots", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-snap-gcl-"));
    try {
      const snapFile = path.join(tmpDir, "snap.json");
      const sim = new FastSim({
        botCode: "module.exports.loop = () => {};"
      });
      sim.addRoom("W0N1", BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 }
      ]);
      sim.addRoom("W1N1", BORDERED_TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
        { type: "creep", name: "claimer", x: 25, y: 11, body: ["claim", "move"] }
      ]);
      sim.saveSnapshot(snapFile);

      const loaded = FastSim.loadSnapshot(snapFile, {
        gclLevel: 30,
        botCode: `
          module.exports.loop = () => {
            Memory.gclLevel = Game.gcl.level;
            const c = Game.creeps.claimer;
            const ctrl = Game.rooms.W1N1.controller;
            if (c && !ctrl.my) Memory.claimRc = c.claimController(ctrl);
          };
        `
      });
      assert.strictEqual(loaded.user, loaded.users.bot);
      assert.equal(loaded.user.gcl, gclForLevel(30));
      assert.deepEqual(loaded.user.rooms, ["W0N1"]);

      runFor(loaded, 2);
      assert.equal(loaded.memoryData.gclLevel, 30);
      assert.equal(loaded.memoryData.claimRc, 0);
      assert.includeMembers(loaded.user.rooms, ["W0N1", "W1N1"]);
      const ctrl: any = objects(loaded).find(o => o.room === "W1N1" && o.type === "controller");
      assert.equal(ctrl.user, "bot");
      assert.equal(ctrl.level, 1);
      assert.equal(loaded.errors.length, 0);
    } finally {
      for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f));
      fs.rmdirSync(tmpDir);
    }
  });
});

describe("fastSim physics: cross-room terminal.send delivery, tax, cooldown, and audit conservation", () => {
  it("transfers energy and minerals across rooms, charges distance tax, enforces cooldown, and balances audit", () => {
    const sim = new FastSim({
      audit: true,
      botCode: `
        module.exports.loop = () => {
          const t = Game.rooms.W1N1.terminal;
          if (!t) return;
          if (Game.time === 1) Memory.rc1 = t.send(RESOURCE_ENERGY, 10000, "W2N1");
          if (Game.time === 2) Memory.rc2 = t.send(RESOURCE_ENERGY, 1000, "W2N1");
          if (Game.time === 12) Memory.rc3 = t.send("H", 2000, "W2N1");
        };
      `
    });
    const events: any[] = [];
    sim.onTerminalSend = (ev: any) => events.push(ev);

    sim.addRoom("W1N1", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
      { type: "terminal", x: 25, y: 25, energy: 50000, store: { H: 5000 } }
    ]);
    sim.addRoom("W2N1", BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "terminal", x: 25, y: 25, energy: 1000 }
    ]);

    runFor(sim, 15);
    assert.equal(sim.errors.length, 0);
    assert.equal(sim.memoryData.rc1, 0, "first send OK");
    assert.equal(sim.memoryData.rc2, -11, "second send blocked by ERR_TIRED cooldown");
    assert.equal(sim.memoryData.rc3, 0, "third send succeeds after 10-tick cooldown");
    assert.equal(events.length, 2);

    const tFrom: any = objects(sim).find(o => o.room === "W1N1" && o.type === "terminal");
    const tTo: any = objects(sim).find(o => o.room === "W2N1" && o.type === "terminal");
    const expectedEnergyCost = events[0].cost;
    const expectedMineralCost = events[1].cost;
    assert.isAbove(expectedEnergyCost, 0);
    assert.isAbove(expectedMineralCost, 0);

    assert.equal(tTo.store.energy, 11000, "receiver got 10,000 energy");
    assert.equal(tTo.store.H, 2000, "receiver got 2,000 H");
    assert.equal(tFrom.store.H, 3000, "sender deducted 2,000 H");
    assert.equal(
      tFrom.store.energy,
      50000 - 10000 - expectedEnergyCost - expectedMineralCost,
      "sender deducted sent energy plus both transfer costs"
    );

    const auditFrom = sim.getEnergyAudit("W1N1");
    const auditTo = sim.getEnergyAudit("W2N1");
    assert.equal(auditFrom.terminalSent, 10000);
    assert.equal(auditFrom.terminalTax, expectedEnergyCost + expectedMineralCost);
    assert.equal(auditFrom.terminalSends, 2);
    assert.equal(auditTo.terminalReceived, 10000);
    assert.equal(auditFrom.residual, 0, "sender energy audit balances exactly");
    assert.equal(auditTo.residual, 0, "receiver energy audit balances exactly");
  });
});


