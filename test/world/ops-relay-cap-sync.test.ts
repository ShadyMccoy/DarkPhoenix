/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { objects, opsBot, plan, rangeTo, runUntil, towers } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 24, y: 12 };
const CTRL_LINK = { x: 23, y: 14 };
const SPAWN_LINK = { x: 27, y: 25 };

function openBorderTerrain(exits: { north?: boolean; south?: boolean; east?: boolean; west?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return exits.north && x >= 14 && x <= 38 ? "." : "#";
      if (y === 49) return exits.south && x >= 14 && x <= 38 ? "." : "#";
      if (x === 0) return exits.west && y >= 21 && y <= 29 ? "." : "#";
      if (x === 49) return exits.east && y >= 10 && y <= 40 ? "." : "#";
      return ".";
    }).join("")
  );
}

function clearRingExts(n: number, level: number): object[] {
  const out: object[] = [];
  for (let r = 2; r <= 12 && out.length < n; r++) {
    for (let x = 25 - r; x <= 25 + r && out.length < n; x++) {
      for (let y = 25 - r; y <= 25 + r && out.length < n; y++) {
        if (Math.max(Math.abs(x - 25), Math.abs(y - 25)) !== r) continue;
        if ((x + y) % 2 !== 0) continue;
        if (x <= 16 && y >= 19 && y <= 23) continue;
        if (x >= 22 && x <= 26 && y >= 10 && y <= 15) continue;
        if (x === 27 && y === 25) continue;
        if (x === 25 && y === 27) continue;
        if (x === 38 && y === 36) continue;
        out.push({ type: "extension", x, y, level, energy: 100 });
      }
    }
  }
  return out;
}

describe("ops relay cap sync and coverage", function () {
  this.timeout(120000);
  const bot = opsBot("ops-relay-cap-sync");

  it("places the RCL7 south relay within range 32 of ctrlLink and admits both south sources on one link", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(HOME, openBorderTerrain({ south: true }), [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      { type: "source", x: 14, y: 21 },
      { type: "source", x: 39, y: 36 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: "Spawn2", x: 23, y: 22, energy: 300 },
      { type: "storage", x: 25, y: 27, energy: 40000 },
      { type: "container", x: 15, y: 21, energy: 0 },
      { type: "container", x: 38, y: 36, energy: 0 },
      { type: "container", x: 24, y: 14, energy: 0 },
      { type: "link", ...CTRL_LINK, energy: 0 },
      ...towers(7),
      ...clearRingExts(50, 7)
    ]);
    sim.addRoom("W1N0", openBorderTerrain({ north: true }), [
      { type: "controller", x: 25, y: 38, owned: false, level: 0 },
      { type: "source", x: 16, y: 16 },
      { type: "source", x: 24, y: 24 },
      { type: "source", x: 34, y: 28 },
      { type: "source", x: 20, y: 30 }
    ]);

    const placed = runUntil(sim, 60, () =>
      objects(sim).some(o => o.room === HOME && o.type === "constructionSite" && o.structureType === "link")
    );
    assert.deepEqual(sim.errors, []);
    assert.isTrue(placed, "bot never placed the south relay link site");

    const site = objects(sim).find(
      o => o.room === HOME && o.type === "constructionSite" && o.structureType === "link"
    )!;
    const linkRange = rangeTo(site, CTRL_LINK);
    const plannerCapEt = 0.8 * (800 / linkRange);
    assert.isAtMost(
      linkRange,
      32,
      `south relay site (${site.x},${site.y}) is range ${linkRange} (> 32) from ctrlLink (${CTRL_LINK.x},${CTRL_LINK.y}); cap=${plannerCapEt.toFixed(2)}`
    );

    const southSrcs = objects(sim).filter(o => o.type === "source" && o.room === "W1N0");
    const ctrlHauls = (plan(sim, HOME)?.ops ?? []).filter(
      (o: any) =>
        (o.kind === "haul" || o.kind === "roadHaul") &&
        typeof o.inputs?.toNodeId === "string" &&
        o.inputs.toNodeId.startsWith("ctrl:") &&
        southSrcs.some(s => o.inputs?.supply?.at === `src:${s._id}`)
    );
    assert.isAtLeast(ctrlHauls.length, 2, "expected at least 2 south sources hauling to ctrl");

    const sim2 = new FastSim({ botFile: bot.file, logConsole: false });
    sim2.addRoom(HOME, openBorderTerrain({ south: true }), [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      { type: "source", x: 14, y: 21 },
      { type: "source", x: 39, y: 36 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: "Spawn2", x: 23, y: 22, energy: 300 },
      { type: "storage", x: 25, y: 27, energy: 40000 },
      { type: "container", x: 15, y: 21, energy: 0 },
      { type: "container", x: 38, y: 36, energy: 0 },
      { type: "container", x: 24, y: 14, energy: 0 },
      { type: "link", ...CTRL_LINK, energy: 0 },
      { type: "link", x: site.x, y: site.y, energy: 0 },
      ...towers(7),
      ...clearRingExts(50, 7)
    ]);
    sim2.addRoom("W1N0", openBorderTerrain({ north: true }), [
      { type: "controller", x: 25, y: 38, owned: false, level: 0 },
      { type: "source", x: 16, y: 16 },
      { type: "source", x: 24, y: 24 },
      { type: "source", x: 34, y: 28 },
      { type: "source", x: 20, y: 30 }
    ]);
    const southSrcs2 = objects(sim2).filter(o => o.type === "source" && o.room === "W1N0");
    const bothRelayed = runUntil(sim2, 30, () => {
      const p = plan(sim2, HOME);
      if (!p) return false;
      const relayed = p.ops.filter(
        (o: any) =>
          (o.kind === "haul" || o.kind === "roadHaul") &&
          typeof o.inputs?.toNodeId === "string" &&
          o.inputs.toNodeId.startsWith("relay:") &&
          southSrcs2.some(s => o.inputs?.supply?.at === `src:${s._id}`)
      );
      return relayed.length >= 2;
    });
    assert.deepEqual(sim2.errors, []);
    assert.isTrue(
      bothRelayed,
      `both south ctrl sources should route to relay(${site.x},${site.y}) at range ${linkRange}`
    );
  });

  it("places the next RCL8 relay on the uncovered west corridor instead of duplicating south or east relays", () => {
    const southRelay = { x: 24, y: 46 };
    const eastRelay = { x: 47, y: 12 };

    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(HOME, openBorderTerrain({ south: true, east: true, west: true }), [
      { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
      { type: "source", x: 14, y: 21 },
      { type: "container", x: 15, y: 21, energy: 0 },
      { type: "container", x: 24, y: 14, energy: 0 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: "Spawn2", x: 23, y: 22, energy: 300 },
      { type: "spawn", name: "Spawn3", x: 25, y: 21, energy: 300 },
      { type: "storage", x: 25, y: 27, energy: 40000 },
      { type: "link", ...CTRL_LINK, energy: 0 },
      { type: "link", ...SPAWN_LINK, energy: 0 },
      { type: "link", ...southRelay, energy: 0 },
      { type: "link", ...eastRelay, energy: 0 },
      ...towers(8),
      ...clearRingExts(60, 8)
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 38, y: 12, owned: false, level: 0 },
      { type: "source", x: 10, y: 12 },
      { type: "source", x: 12, y: 15 },
      { type: "source", x: 14, y: 18 },
      { type: "source", x: 16, y: 21 },
      { type: "source", x: 18, y: 24 },
      { type: "source", x: 20, y: 27 }
    ]);
    sim.addRoom("W1N0", openBorderTerrain({ north: true }), [
      { type: "controller", x: 25, y: 38, owned: false, level: 0 },
      { type: "source", x: 16, y: 16 },
      { type: "source", x: 34, y: 28 }
    ]);
    sim.addRoom("W2N1", openBorderTerrain({ east: true }), [
      { type: "controller", x: 12, y: 12, owned: false, level: 0 },
      { type: "source", x: 30, y: 25 }
    ]);

    const placed = runUntil(sim, 60, () =>
      objects(sim).some(o => o.room === HOME && o.type === "constructionSite" && o.structureType === "link")
    );
    assert.deepEqual(sim.errors, []);
    assert.isTrue(placed, "bot never placed a 5th link construction site");

    const site = objects(sim).find(
      o => o.room === HOME && o.type === "constructionSite" && o.structureType === "link"
    )!;
    assert.isAtMost(
      site.x,
      5,
      `expected next RCL8 relay on uncovered west corridor, got (${site.x},${site.y})`
    );
    assert.isAbove(
      rangeTo(site, southRelay),
      6,
      `new relay (${site.x},${site.y}) duplicates southRelay (${southRelay.x},${southRelay.y})`
    );
    assert.isAbove(
      rangeTo(site, eastRelay),
      6,
      `new relay (${site.x},${site.y}) duplicates eastRelay (${eastRelay.x},${eastRelay.y})`
    );
  });
});
