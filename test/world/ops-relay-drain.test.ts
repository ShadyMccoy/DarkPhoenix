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
});
