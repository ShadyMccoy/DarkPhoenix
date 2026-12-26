/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { objects, opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const CTRL_LINK = { x: 23, y: 12 };
const RELAY = { x: 47, y: 10 };
const PILE = { x: 25, y: 11 };
const SETTLE = 2000;
const WINDOW = 1500;

function openBorderTerrain(exits: { east?: boolean; west?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0 || y === 49) return "#";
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

describe("ops relay link drain", function () {
  this.timeout(300000);
  const bot = opsBot("ops-relay-drain");

  it("two remote sources on one relay: link shots stay near full and relay haulers are not jammed", () => {
    const homeTerrain = openBorderTerrain({ east: true });
    const homeSources = [{ x: 10, y: 20 }];
    const lay = layoutFor(homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const keep = (e: { x: number; y: number }) =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
      !(e.x === RELAY.x && e.y === RELAY.y) &&
      !(e.x === PILE.x && e.y === PILE.y);
    sim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
      ...homeSources.map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 30000 },
      { type: "link", ...CTRL_LINK, energy: 0 },
      { type: "link", ...RELAY, energy: 0 },
      ...lay.towers.slice(0, 2).map(t => ({ type: "tower", x: t.x, y: t.y, energy: 1000 })),
      ...lay.extensions
        .filter(keep)
        .slice(0, 30)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 5, energy: 50 }))
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 6, y: 15 },
      { type: "source", x: 6, y: 21 }
    ]);

    const shots: number[] = [];
    const lastLink: Record<string, number> = {};
    let relayJobTicks = 0;
    let relayJamTicks = 0;
    const lastPos: Record<string, string> = {};
    const tickOnce = (measure: boolean) => {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      const pile = objects(sim).find(o => o.type === "energy" && o.x === PILE.x && o.y === PILE.y);
      if (!pile) sim.roomObjects.__pile = { type: "energy", room: HOME, ...PILE, energy: 400, resourceType: "energy" };
      else if (pile.energy < 200) pile.energy = 400;
      sim.tick();
      if (!measure) return;
      for (const l of objects(sim).filter(o => o.type === "link" && o.x === RELAY.x && o.y === RELAY.y)) {
        const e = l.store.energy;
        const prev = lastLink.relay;
        if (prev !== undefined && e < prev - 100) shots.push(prev - e);
        lastLink.relay = e;
      }
      for (const c of objects(sim).filter(o => o.type === "creep")) {
        const job: string = sim.memoryData.creeps?.[c.name]?.job ?? "";
        if (!/^(haul|roadHaul):.*->relay:/.test(job)) continue;
        const cap = Math.max(1, c.storeCapacity ?? 1);
        const full = (c.store?.energy ?? 0) >= 0.9 * cap;
        const still = lastPos[c.name] === `${c.x},${c.y}`;
        lastPos[c.name] = `${c.x},${c.y}`;
        relayJobTicks++;
        if (full && still) relayJamTicks++;
      }
    };
    for (let t = 0; t < SETTLE; t++) tickOnce(false);
    for (let t = 0; t < WINDOW; t++) tickOnce(true);

    assert.deepEqual(sim.errors, []);
    assert.isAbove(shots.length, 5, "relay never shot");
    const mean = shots.reduce((a, b) => a + b, 0) / shots.length;
    const jam = relayJobTicks > 0 ? relayJamTicks / relayJobTicks : 1;
    assert.isAtLeast(mean, 600, `mean relay shot ${mean.toFixed(0)}e over ${shots.length} shots`);
    assert.isBelow(jam, 0.2, `relay haulers jammed ${(100 * jam).toFixed(0)}% of ${relayJobTicks} hauler-ticks`);
  });

  it("staffed relay-fed controller link does not pull distant 15W1C1M upgraders off a rotting pile", () => {
    const homeTerrain = openBorderTerrain({ east: true });
    const homeSources = [{ x: 10, y: 20 }];
    const lay = layoutFor(homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const keep = (e: { x: number; y: number }) =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
      !(e.x === RELAY.x && e.y === RELAY.y) &&
      !(e.x === 27 && e.y === 8) &&
      !(e.x === 27 && e.y === 9) &&
      !(e.x === 22 && e.y === 12) &&
      !(e.x === 24 && e.y === 12);
    const upBody = [...Array(15).fill("work"), "carry", "move"];
    sim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      ...homeSources.map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 30000 },
      { type: "link", ...CTRL_LINK, energy: 800 },
      { type: "link", ...RELAY, energy: 800 },
      { type: "energy", x: 27, y: 8, energy: 400, resourceType: "energy" },
      { type: "creep", name: "u1", body: upBody, x: 22, y: 12, energy: 30, ttl: 1000 },
      { type: "creep", name: "u2", body: upBody, x: 24, y: 12, energy: 30, ttl: 1000 },
      { type: "creep", name: "u3", body: upBody, x: 27, y: 9, energy: 0, ttl: 1000 },
      ...lay.extensions
        .filter(keep)
        .slice(0, 40)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 7, energy: 50 }))
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 6, y: 15 },
      { type: "source", x: 6, y: 21 }
    ]);
    const ctrlObj = objects(sim).find(o => o.type === "controller" && o.room === HOME)!;
    const job = `upgrade:ctrl:${ctrlObj._id}`;
    sim.memoryData.creeps = {
      u1: { job, opRoom: HOME, arrived: true, d: false },
      u2: { job, opRoom: HOME, arrived: true, d: false },
      u3: { job, opRoom: HOME, arrived: true, d: false }
    };
    const startPile = 400;
    const startLink = 800;
    for (let t = 0; t < 10; t++) sim.tick();
    assert.deepEqual(sim.errors, []);
    const u3 = objects(sim).find(o => o.type === "creep" && o.name === "u3")!;
    const pile = objects(sim).find(o => o.type === "energy" && o.x === 27 && o.y === 8);
    const link = objects(sim).find(o => o.type === "link" && o.x === CTRL_LINK.x && o.y === CTRL_LINK.y)!;
    assert.isBelow(link.store.energy, startLink, "staffed ctrlLink should still be drained by u1/u2");
    assert.equal(u3.x, 27, `u3 walked off pile toward ctrlLink (pos=${u3.x},${u3.y})`);
    assert.equal(u3.y, 9, `u3 walked off pile toward ctrlLink (pos=${u3.x},${u3.y})`);
    assert.isBelow(pile?.energy ?? 0, startPile - 50, "u3 should drain the pile beside it instead of letting it rot");
  });

  it("high-inflow controller link (two relays + spawnLink >= 40 e/t) recruits past 30W instead of capping drain at 30 e/t", () => {
    const relayW = { x: 2, y: 10 };
    const homeTerrain = openBorderTerrain({ east: true, west: true });
    const homeSources = [{ x: 10, y: 20 }];
    const lay = layoutFor(homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const keep = (e: { x: number; y: number }) =>
      !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
      !(e.x === RELAY.x && e.y === RELAY.y) &&
      !(e.x === relayW.x && e.y === relayW.y) &&
      !(e.x === lay.spawnLink!.x && e.y === lay.spawnLink!.y) &&
      !(e.x === 25 && e.y === 11) &&
      !(e.x === 26 && e.y === 11) &&
      !(e.x === 22 && e.y === 12) &&
      !(e.x === 24 && e.y === 12);
    const upBody = [...Array(15).fill("work"), "carry", "move"];
    sim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      ...homeSources.map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 80000 },
      { type: "link", ...CTRL_LINK, energy: 800 },
      { type: "link", ...RELAY, energy: 800 },
      { type: "link", ...relayW, energy: 800 },
      { type: "link", x: lay.spawnLink!.x, y: lay.spawnLink!.y, energy: 800 },
      { type: "energy", x: 26, y: 11, energy: 400, resourceType: "energy" },
      { type: "creep", name: "u1", body: upBody, x: 22, y: 12, energy: 30, ttl: 1000 },
      { type: "creep", name: "u2", body: upBody, x: 24, y: 12, energy: 30, ttl: 1000 },
      { type: "creep", name: "u3", body: upBody, x: 25, y: 11, energy: 0, ttl: 1000 },
      ...lay.extensions
        .filter(keep)
        .slice(0, 50)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 7, energy: 100 }))
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
      { type: "source", x: 6, y: 12 },
      { type: "source", x: 6, y: 18 }
    ]);
    sim.addRoom("W2N1", openBorderTerrain({ east: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
      { type: "source", x: 43, y: 12 },
      { type: "source", x: 43, y: 18 }
    ]);
    const ctrlObj = objects(sim).find(o => o.type === "controller" && o.room === HOME)!;
    const job = `upgrade:ctrl:${ctrlObj._id}`;
    sim.memoryData.creeps = {
      u1: { job, opRoom: HOME, arrived: true, d: false },
      u2: { job, opRoom: HOME, arrived: true, d: false },
      u3: { job, opRoom: HOME, arrived: true, d: false }
    };
    for (let t = 0; t < 20; t++) {
      const lk = objects(sim).find(o => o.type === "link" && o.x === CTRL_LINK.x && o.y === CTRL_LINK.y);
      if (lk && lk.store.energy < 600) lk.store.energy = 800;
      sim.tick();
    }
    assert.deepEqual(sim.errors, []);
    const u3 = objects(sim).find(o => o.type === "creep" && o.name === "u3")!;
    const dist = Math.max(Math.abs(u3.x - CTRL_LINK.x), Math.abs(u3.y - CTRL_LINK.y));
    assert.isAtMost(dist, 1, `u3 was not recruited beside high-inflow ctrlLink (pos=${u3.x},${u3.y}, dist=${dist})`);
  });

  it("full controller link ring does not pull a distant upgrader off a rotting pile even when inflow exceeds adjacent WORK", () => {
    const relayW = { x: 2, y: 10 };
    const homeTerrain = openBorderTerrain({ east: true, west: true });
    const homeSources = [{ x: 10, y: 20 }];
    const lay = layoutFor(homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const ringOffsets = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1]
    ];
    const ringCreeps = ringOffsets.map(([dx, dy], i) => ({
      type: "creep",
      name: `r${i}`,
      body: ["work", "carry", "move"],
      x: CTRL_LINK.x + dx,
      y: CTRL_LINK.y + dy,
      energy: 30,
      ttl: 1000
    }));
    const upBody = [...Array(15).fill("work"), "carry", "move"];
    sim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      ...homeSources.map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 80000 },
      { type: "link", ...CTRL_LINK, energy: 800 },
      { type: "link", ...RELAY, energy: 800 },
      { type: "link", ...relayW, energy: 800 },
      { type: "link", x: lay.spawnLink!.x, y: lay.spawnLink!.y, energy: 800 },
      { type: "energy", x: 27, y: 8, energy: 400, resourceType: "energy" },
      ...ringCreeps,
      { type: "creep", name: "u3", body: upBody, x: 27, y: 9, energy: 0, ttl: 1000 },
      ...lay.extensions
        .filter(
          e =>
            !(e.x === CTRL_LINK.x && e.y === CTRL_LINK.y) &&
            !(e.x === RELAY.x && e.y === RELAY.y) &&
            !(e.x === relayW.x && e.y === relayW.y) &&
            !(e.x === lay.spawnLink!.x && e.y === lay.spawnLink!.y) &&
            Math.max(Math.abs(e.x - CTRL_LINK.x), Math.abs(e.y - CTRL_LINK.y)) > 1
        )
        .slice(0, 50)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 7, energy: 100 }))
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
      { type: "source", x: 6, y: 12 },
      { type: "source", x: 6, y: 18 }
    ]);
    sim.addRoom("W2N1", openBorderTerrain({ east: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime: 10000 } },
      { type: "source", x: 43, y: 12 },
      { type: "source", x: 43, y: 18 }
    ]);
    const ctrlObj = objects(sim).find(o => o.type === "controller" && o.room === HOME)!;
    const job = `upgrade:ctrl:${ctrlObj._id}`;
    sim.memoryData.creeps = {
      u3: { job, opRoom: HOME, arrived: true, d: false },
      ...Object.fromEntries(ringCreeps.map(c => [c.name, { job, opRoom: HOME, arrived: true, d: false }]))
    };
    for (let t = 0; t < 10; t++) sim.tick();
    assert.deepEqual(sim.errors, []);
    const u3 = objects(sim).find(o => o.type === "creep" && o.name === "u3")!;
    const pile = objects(sim).find(o => o.type === "energy" && o.x === 27 && o.y === 8);
    assert.equal(u3.x, 27, `u3 walked off pile toward full ctrlLink ring (pos=${u3.x},${u3.y})`);
    assert.equal(u3.y, 9, `u3 walked off pile toward full ctrlLink ring (pos=${u3.x},${u3.y})`);
    assert.isBelow(pile?.energy ?? 0, 350, "u3 should keep draining its adjacent pile when ctrlLink ring is full");
  });
});
