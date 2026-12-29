/* eslint-disable @typescript-eslint/no-explicit-any */
import * as path from "path";
import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { fillerBody, fillerCount, upgraderBody } from "../../src/sizing";
import { objects, opsBot, plan, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 24, y: 12 };
const CTRL_LINK = { x: 23, y: 14 };
const RELAY = { x: 47, y: 12 };

function openBorderTerrain(exits: { east?: boolean; west?: boolean; south?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return "#";
      if (y === 49) return exits.south && x >= 5 && x <= 44 ? "." : "#";
      if (x === 0) return exits.west && y >= 5 && y <= 44 ? "." : "#";
      if (x === 49) return exits.east && y >= 5 && y <= 44 ? "." : "#";
      return ".";
    }).join("")
  );
}

function layoutFor(terrain: string[], sources: { x: number; y: number }[]): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (terrain[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName: HOME,
      spawnNode: { id: "spawn", ...SPAWN, room: HOME, stores: [], spawns: [{ pos: SPAWN }] },
      controllerNode: { id: "ctrl", ...CTRL, room: HOME },
      sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room: HOME, ...s })),
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      containerPositions: new Set<number>(),
      openSites: []
    } as any);
  } finally {
    g.Game = saved;
  }
}

describe("ops RCL6 backpressure sink hire and stranded relay drain", function () {
  this.timeout(180000);
  const bot = opsBot("ops-r6-sink-hire");

  it("renews 2/3 upgrader ahead of expiring haulers, full-relay hauler, and reserve when ctrlLink and relay back up", () => {
    const homeTerrain = openBorderTerrain({ east: true });
    const homeSources = [
      { x: 10, y: 20 },
      { x: 10, y: 30 }
    ];
    const lay = layoutFor(homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const keep = (e: { x: number; y: number }) =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
      !(e.x === RELAY.x && e.y === RELAY.y) &&
      !(e.x === 23 && e.y === 13);

    const miner = [...Array(5).fill("work"), "carry", "move"];
    const roadHauler = [...Array(8).fill("carry"), ...Array(4).fill("move")];
    const hauler = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const upSpec = upgraderBody(2300, 14)!;
    const upgrader = [...Array(upSpec.work).fill("work"), ...Array(upSpec.carry).fill("carry"), ...Array(upSpec.move).fill("move")];
    const fSpec = fillerBody(2300, 2300)!;
    const fCount = fillerCount(fSpec, 2300, 1, 50, 6);
    const filler = [...Array(fSpec.carry).fill("carry"), ...Array(fSpec.move).fill("move")];

    const crew: any[] = [];
    const jobs: Record<string, object> = {};
    const hire = (name: string, body: string[], x: number, y: number, room: string, job: string, ttl = 1400) => {
      crew.push({ type: "creep", name, body, x, y, room, ticksToLive: ttl });
      jobs[name] = { job, opRoom: HOME, arrived: true };
    };

    hire("m0", miner, 11, 20, HOME, "mine:src:s0");
    hire("h0", roadHauler, 18, 22, HOME, `roadHaul:src:s0->spawn:${HOME}`);
    hire("m1", miner, 11, 30, HOME, "mine:src:s1");
    hire("h1", roadHauler, 18, 28, HOME, `roadHaul:src:s1->spawn:${HOME}`, 30);
    for (let fi = 0; fi < fCount; fi++) hire(`f${fi}`, filler, 25 + fi, 24, HOME, `fill:spawn:${HOME}`);
    hire("mr1", miner, 7, 12, "W0N1", "mine:src:r1", 1400);
    hire("hr1", hauler, 46, 12, HOME, "haul:src:r1->relay:rEast", 60);
    hire("mr2", miner, 7, 18, "W0N1", "mine:src:r2", 1400);
    hire("hr2", hauler, 45, 13, HOME, "haul:src:r2->relay:rEast", 1400);
    hire("mr3", miner, 7, 24, "W0N1", "mine:src:r3", 1400);
    const bigHaul = [...Array(14).fill("carry"), ...Array(14).fill("move")];
    hire("hr3", bigHaul, 20, 24, HOME, `haul:src:r3->spawn:${HOME}`, 1400);
    hire("u0", upgrader, 22, 13, HOME, "upgrade:ctrl:cHome", 1200);
    hire("u1", upgrader, 23, 13, HOME, "upgrade:ctrl:cHome", 1300);

    sim.addRoom(HOME, homeTerrain, [
      { _id: "cHome", type: "controller", ...CTRL, owned: true, level: 6, progress: 0 },
      { _id: "s0", type: "source", ...homeSources[0] },
      { _id: "s1", type: "source", ...homeSources[1] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 500 },
      { _id: "ctrlLink", type: "link", ...CTRL_LINK, energy: 720 },
      { _id: "rEast", type: "link", ...RELAY, energy: 800 },
      { type: "road", x: 18, y: 22, hits: 1500, hitsMax: 5000 },
      ...lay.extensions
        .filter(keep)
        .slice(0, 40)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 6, energy: 50 })),
      ...crew.filter(c => c.room === HOME)
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { _id: "cRem", type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 1000 } },
      { _id: "r1", type: "source", x: 6, y: 12 },
      { _id: "r2", type: "source", x: 6, y: 18 },
      { _id: "r3", type: "source", x: 6, y: 24 },
      ...crew.filter(c => c.room === "W0N1")
    ]);
    sim.memoryData.creeps = jobs;

    let firstOrder: string | undefined;
    const spawned = runUntil(sim, 30, () => {
      const sp = objects(sim).find(o => o.room === HOME && o.type === "spawn");
      if (sp?.spawning) {
        firstOrder = sim.memoryData.creeps?.[sp.spawning.name]?.job;
        return true;
      }
      return false;
    });

    assert.deepEqual(sim.errors, []);
    assert.isTrue(spawned, "spawn stayed idle for 30 ticks");
    assert.equal(
      firstOrder,
      "upgrade:ctrl:cHome",
      `expected backed-up RCL6 colony to renew upgrade:ctrl:cHome before ${firstOrder}`
    );
  });

  it("drains a stranded non-empty relay link even when all sources route away from it", () => {
    const homeTerrain = openBorderTerrain({ south: true });
    const homeSources = [{ x: 15, y: 25 }];
    const lay = layoutFor(homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const southRelay = { x: 24, y: 47 };
    const keep = (e: { x: number; y: number }) =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) && !(e.x === southRelay.x && e.y === southRelay.y);

    const miner = [...Array(5).fill("work"), "carry", "move"];
    const roadHauler = [...Array(6).fill("carry"), ...Array(3).fill("move")];
    const upgrader = [...Array(14).fill("work"), "carry", "move"];

    sim.addRoom(HOME, homeTerrain, [
      { _id: "cHome", type: "controller", ...CTRL, owned: true, level: 6, progress: 0 },
      { _id: "s0", type: "source", ...homeSources[0] },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 1000 },
      { _id: "ctrlLink", type: "link", ...CTRL_LINK, energy: 0 },
      { _id: "rSouth", type: "link", ...southRelay, energy: 781 },
      ...lay.extensions
        .filter(keep)
        .slice(0, 40)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 6, energy: 50 })),
      { type: "creep", name: "m0", body: miner, x: 16, y: 25, ticksToLive: 1400 },
      { type: "creep", name: "h0", body: roadHauler, x: 20, y: 25, ticksToLive: 1400 },
      { type: "creep", name: "f0", body: roadHauler, x: 25, y: 24, ticksToLive: 1400 },
      { type: "creep", name: "u0", body: upgrader, x: 23, y: 13, ticksToLive: 1400 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", opRoom: HOME, arrived: true },
      h0: { job: `roadHaul:src:s0->spawn:${HOME}`, opRoom: HOME, arrived: true },
      f0: { job: `fill:spawn:${HOME}`, opRoom: HOME, arrived: true },
      u0: { job: "upgrade:ctrl:cHome", opRoom: HOME, arrived: true }
    };

    const drained = runUntil(sim, 20, () => {
      const rl = objects(sim).find(o => o.type === "link" && o.x === southRelay.x && o.y === southRelay.y);
      return (rl?.store?.energy ?? 0) === 0;
    });
    assert.deepEqual(sim.errors, []);
    assert.isTrue(drained, "stranded 781e relay link never drained to empty ctrlLink");
  });

  it("3x3v2-rcl6-ss jam window: eliminates stranded relays and prevents 42W upgrader starvation", () => {
    const snapshot = path.join(__dirname, "../fixtures/remodel/3x3v2-rcl6-ss-jam-516f6d0.json");
    const sim = FastSim.loadSnapshot(snapshot, { botFile: bot.file, logConsole: false, audit: true });
    const win = 900;
    let strandedTicks = 0;
    let starvedTicks = 0;
    for (let t = 0; t < win; t++) {
      sim.tick();
      const p = plan(sim, HOME);
      let upWork = 0;
      for (const o of objects(sim)) {
        if (o.type === "creep" && !o.spawning && String(sim.memoryData.creeps?.[o.name]?.job ?? "").startsWith("upgrade:")) {
          upWork += (o.body ?? []).filter((pt: any) => pt.type === "work").length;
        }
        if (o.room !== HOME || o.type !== "link") continue;
        if (Math.max(Math.abs(o.x - CTRL.x), Math.abs(o.y - CTRL.y)) <= 3) continue;
        if (Math.max(Math.abs(o.x - SPAWN.x), Math.abs(o.y - SPAWN.y)) <= 3) continue;
        if ((o.store?.energy ?? 0) >= 400) {
          const hasWire = p?.ops?.some((op: any) => op.kind === "link" && op.inputs?.supply?.at === `relay:${o._id}`);
          if (!hasWire) strandedTicks++;
        }
      }
      if (t >= 150 && upWork < 50) starvedTicks++;
    }
    const cpEt = (sim.getEnergyAudit(HOME).upgraded ?? 0) / win;
    assert.deepEqual(sim.errors, []);
    assert.equal(strandedTicks, 0, `relay >= 400e sat without link op for ${strandedTicks} link-ticks`);
    assert.equal(starvedTicks, 0, `upgrader WORK dropped below 50W for ${starvedTicks} ticks during jam window`);
    assert.isAtLeast(cpEt, 39.0, `3x3v2-rcl6-ss CP/t collapsed to ${cpEt.toFixed(2)}`);
  });
});
