/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { LINK_CAPACITY } from "../../src/primitives";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { objects, opsBot, plan, rangeTo } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };

function openBorderTerrain(exits: { north?: boolean; south?: boolean; east?: boolean; west?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return exits.north && x >= 5 && x <= 44 ? "." : "#";
      if (y === 49) return exits.south && x >= 5 && x <= 44 ? "." : "#";
      if (x === 0) return exits.west && y >= 5 && y <= 44 ? "." : "#";
      if (x === 49) return exits.east && y >= 5 && y <= 44 ? "." : "#";
      return ".";
    }).join("")
  );
}

function layoutFor(roomName: string, terrain: string[], sources: { x: number; y: number }[]): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (terrain[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: { id: "spawn", ...SPAWN, room: roomName, stores: [], spawns: [{ pos: SPAWN }] },
      controllerNode: { id: "ctrl", ...CTRL, room: roomName },
      sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room: roomName, ...s })),
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      containerPositions: new Set<number>(),
      openSites: []
    } as any);
  } finally {
    g.Game = saved;
  }
}

function getUserGcl(sim: any, userId = "bot"): number {
  const u = (sim.users && sim.users[userId]) || sim.user;
  return (u && u.gcl) || 0;
}

describe("ops RCL7-8 upstream routing, storage banking, and relay link caps", function () {
  this.timeout(240000);
  const bot = opsBot("ops-rcl78-routing");

  const fundsExtensions = (start: number): number => {
    const homeTerrain = openBorderTerrain({ north: true, south: true, east: true });
    const homeSources = [
      { x: 10, y: 10 },
      { x: 40, y: 10 },
      { x: 10, y: 40 },
      { x: 40, y: 40 }
    ];
    const lay = layoutFor("rcl7-routing", homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });

    const spawn2 = lay.spawns[0];
    const firstSite = lay.extensions[40];
    const src0Link = Object.values(lay.sourceLinks)[0];

    const body = (w: number, c: number, m: number): string[] => [
      ...Array(w).fill("work"),
      ...Array(c).fill("carry"),
      ...Array(m).fill("move")
    ];

    sim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      ...homeSources.map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: `${HOME}-spawn2`, x: spawn2.x, y: spawn2.y, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 500 },
      { type: "link", x: lay.controllerLink!.x, y: lay.controllerLink!.y, energy: 0 },
      { type: "link", x: src0Link.x, y: src0Link.y, energy: 0 },
      ...Object.values(lay.sourceContainers)
        .filter(c => c.x !== src0Link.x || c.y !== src0Link.y)
        .map(c => ({ type: "container", x: c.x, y: c.y, energy: 0 })),
      ...lay.extensions.slice(0, 40).map(e => ({ type: "extension", x: e.x, y: e.y, level: 7, energy: 100 })),
      ...homeSources.map((s, k) => ({
        type: "creep",
        name: `m${k}`,
        body: body(5, k === 0 ? 1 : 0, 3),
        x: s.x + (s.x < 25 ? 1 : -1),
        y: s.y
      })),
      ...homeSources.slice(1).map((s, k) => ({
        type: "creep",
        name: `h${k}`,
        body: body(0, 8, 8),
        x: s.x + (s.x < 25 ? 2 : -2),
        y: s.y
      })),
      { type: "creep", name: "f0", body: body(0, 8, 8), x: lay.storage!.x - 1, y: lay.storage!.y },
      { type: "creep", name: "f1", body: body(0, 8, 8), x: lay.storage!.x + 1, y: lay.storage!.y },
      {
        type: "constructionSite",
        structureType: "extension",
        x: firstSite.x,
        y: firstSite.y,
        progress: 500,
        progressTotal: 3000
      }
    ]);
    sim.addRoom("W1N2", openBorderTerrain({ south: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 12, y: 42 },
      { type: "source", x: 38, y: 42 },
      { type: "source", x: 12, y: 12 }
    ]);
    sim.addRoom("W1N0", openBorderTerrain({ north: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 15, y: 8 },
      { type: "source", x: 35, y: 8 }
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 8, y: 15 },
      { type: "source", x: 8, y: 35 }
    ]);

    let seed = start * 7919 + 1;
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    if (start > 0) {
      for (const o of objects(sim) as any[]) {
        if (o.type === "creep") o.ageTime = (o.ageTime || 1500) - Math.floor(rnd() * 600);
      }
    }
    const homeCtrl = objects(sim).find(o => o.room === HOME && o.type === "controller");
    for (let t = 0; t < 2000; t++) {
      sim.tick();
      if (homeCtrl) homeCtrl.progress = 0;
    }

    assert.deepEqual(sim.errors, []);
    const builtExts = objects(sim).filter(o => o.room === HOME && o.type === "extension").length;
    const p = plan(sim, HOME);
    const southChains = (p?.chains ?? []).filter((c: string) => c.includes("@W1N0:"));
    assert.isAbove(southChains.length, 0, "expected south remote W1N0 sources in plan");
    const spawnInflowEt = (p?.ops ?? [])
      .filter(
        (o: any) =>
          (o.kind === "haul" || o.kind === "roadHaul" || o.kind === "link") &&
          String(o.inputs?.supply?.at ?? "").startsWith("src:") &&
          String(o.inputs?.toNodeId ?? "").startsWith("spawn:")
      )
      .reduce((s: number, o: any) => s + (o.score?.gives?.[0]?.rate ?? 0), 0);
    const totalSpawnBillEt = (p?.ops ?? [])
      .filter((o: any) => o.kind === "spawn")
      .reduce((s: number, o: any) => s + (o.score?.energyEt ?? 0), 0);
    assert.isAbove(
      spawnInflowEt,
      totalSpawnBillEt,
      `spawnNode inflow (${spawnInflowEt.toFixed(1)} e/t) did not cover colony spawn bill (${totalSpawnBillEt.toFixed(1)} e/t)`
    );
    return builtExts;
  };

  it("MS-RCL78-1: over three starts, an RCL7 multi-remote colony funds spawnNode for extension construction instead of starving via greedy prefix", () => {
    const built = [0, 1, 2].map(fundsExtensions);
    const mean = built.reduce((s, n) => s + n, 0) / built.length;
    assert.isAtLeast(mean, 43, `RCL7 spawnNode starved: extensions per start ${built.join(", ")}, from 40`);
  });

  it("MS-RCL8-2: RCL8 colony routes surplus sources to spawnNode to bank into Storage at ~15 CP/t with low rot, and caps unbankable surplus when Storage is full", () => {
    const homeTerrain = openBorderTerrain({ north: true, south: true, east: true });
    const homeSources = [
      { x: 10, y: 10 },
      { x: 40, y: 10 },
      { x: 10, y: 40 },
      { x: 40, y: 40 }
    ];
    const lay = layoutFor("rcl8-routing", homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    const spawn2 = lay.spawns[0];
    const spawn3 = lay.spawns[1];
    const src0Link = Object.values(lay.sourceLinks)[0];

    const addWorld = (target: any, initialStorage: number) => {
      target.addRoom(HOME, homeTerrain, [
        { type: "controller", ...CTRL, owned: true, level: 8, progress: 0 },
        ...homeSources.map(s => ({ type: "source", ...s })),
        { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
        { type: "spawn", name: `${HOME}-spawn2`, x: spawn2.x, y: spawn2.y, energy: 300 },
        { type: "spawn", name: `${HOME}-spawn3`, x: spawn3.x, y: spawn3.y, energy: 300 },
        { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: initialStorage },
        { type: "link", x: lay.controllerLink!.x, y: lay.controllerLink!.y, energy: 0 },
        { type: "link", x: src0Link.x, y: src0Link.y, energy: 0 },
        ...lay.extensions.slice(0, 60).map(e => ({ type: "extension", x: e.x, y: e.y, level: 8, energy: 200 }))
      ]);
      target.addRoom("W1N2", openBorderTerrain({ south: true }), [
        { type: "controller", x: 25, y: 25, owned: false, level: 0 },
        { type: "source", x: 12, y: 42 },
        { type: "source", x: 38, y: 42 }
      ]);
      target.addRoom("W1N0", openBorderTerrain({ north: true }), [
        { type: "controller", x: 25, y: 25, owned: false, level: 0 },
        { type: "source", x: 15, y: 8 },
        { type: "source", x: 35, y: 8 }
      ]);
      target.addRoom("W0N1", openBorderTerrain({ west: true }), [
        { type: "controller", x: 25, y: 25, owned: false, level: 0 },
        { type: "source", x: 8, y: 15 },
        { type: "source", x: 8, y: 35 }
      ]);
    };

    addWorld(sim, 5000);
    const rooms = [HOME, "W1N2", "W1N0", "W0N1"];

    for (let t = 0; t < 600; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
    }

    sim.resetAudit();
    const gclStart = getUserGcl(sim);
    const storageBefore =
      objects(sim).find(o => o.room === HOME && o.type === "storage")?.store?.energy ?? 0;
    const window = 600;
    for (let t = 0; t < window; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
    }

    assert.deepEqual(sim.errors, []);
    const cpEt = (getUserGcl(sim) - gclStart) / window;
    const storageAfter =
      objects(sim).find(o => o.room === HOME && o.type === "storage")?.store?.energy ?? 0;
    const bankedEt = (storageAfter - storageBefore) / window;
    let totalDecay = 0;
    let totalHarvest = 0;
    for (const r of rooms) {
      const a = sim.getEnergyAudit(r);
      totalDecay += a.pileDecay || 0;
      totalHarvest += a.harvested || 0;
    }
    const rotEt = totalDecay / window;

    const p = plan(sim, HOME);
    const directCtrlFlowEt = (p?.ops ?? [])
      .filter(
        (o: any) =>
          (o.kind === "haul" || o.kind === "roadHaul" || o.kind === "link") &&
          !String(o.inputs?.supply?.at ?? "").startsWith("spawn:") &&
          String(o.inputs?.toNodeId ?? "").startsWith("ctrl:")
      )
      .reduce((s: number, o: any) => s + (o.score?.gives?.[0]?.rate ?? 0), 0);

    assert.isAtMost(
      directCtrlFlowEt,
      15.5,
      `RCL8 dumped ${directCtrlFlowEt.toFixed(1)} e/t directly onto ctrlNode above 15 CP/t cap`
    );
    assert.isAtLeast(cpEt, 12.0, `RCL8 controller under-upgraded (${cpEt.toFixed(2)} CP/t)`);
    assert.isAbove(
      bankedEt,
      20.0,
      `RCL8 failed to bank surplus into Storage (${storageBefore} -> ${storageAfter}, ${bankedEt.toFixed(1)} e/t)`
    );
    assert.isBelow(
      rotEt,
      Math.max(10.0, (totalHarvest / window) * 0.15),
      `RCL8 excessive ground rot (${rotEt.toFixed(2)} e/t)`
    );

    const fullSim = new FastSim({ botFile: bot.file, logConsole: false });
    addWorld(fullSim, 995000);
    for (let t = 0; t < 30; t++) {
      for (const [id, o] of Object.entries<any>(fullSim.roomObjects)) {
        if (o && o.type === "constructionSite") delete fullSim.roomObjects[id];
      }
      fullSim.tick();
    }
    const fullPlan = plan(fullSim, HOME);
    const minesWhenFull = (fullPlan?.ops ?? []).filter((o: any) => o.kind === "mine").length;
    assert.isAtMost(
      minesWhenFull,
      5,
      `RCL8 with nearly full Storage (<10k free) still admitted ${minesWhenFull}/10 unbankable sources`
    );
  });

  it("MS-LINK-3b: r=24 relay link caps redirected flow at <= 0.8 * (800/24) e/t and locks to a single destination", () => {
    const homeTerrain = openBorderTerrain({ east: true });
    const homeSources = [
      { x: 10, y: 12 },
      { x: 10, y: 20 },
      { x: 10, y: 28 },
      { x: 10, y: 36 },
      { x: 18, y: 36 },
      { x: 18, y: 28 }
    ];
    const lay = layoutFor("rcl7-relay-cap", homeTerrain, homeSources);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const spawn2 = lay.spawns[0];
    const ctrlLink = { x: 23, y: 12 };
    const relayPos = { x: 47, y: 10 };
    const linkRange = rangeTo(ctrlLink, relayPos);
    assert.equal(linkRange, 24);

    sim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      ...homeSources.map(s => ({ type: "source", ...s })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: `${HOME}-spawn2`, x: spawn2.x, y: spawn2.y, energy: 300 },
      { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 20000 },
      { type: "link", ...ctrlLink, energy: 0 },
      { type: "link", ...relayPos, energy: 0 },
      ...lay.extensions
        .filter(e => (e.x !== ctrlLink.x || e.y !== ctrlLink.y) && (e.x !== relayPos.x || e.y !== relayPos.y))
        .slice(0, 50)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 7, energy: 100 }))
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 8, y: 8 },
      { type: "source", x: 8, y: 14 },
      { type: "source", x: 8, y: 20 },
      { type: "source", x: 8, y: 26 }
    ]);

    for (let t = 0; t < 30; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
    }

    assert.deepEqual(sim.errors, []);
    const p = plan(sim, HOME);
    const maxCap = 0.8 * (LINK_CAPACITY / linkRange);
    const intoRelay = (p?.ops ?? []).filter(
      (o: any) =>
        (o.kind === "haul" || o.kind === "roadHaul") && String(o.inputs?.toNodeId ?? "").startsWith("relay:")
    );
    const intoRelayEt = intoRelay.reduce((s: number, o: any) => s + (o.score?.gives?.[0]?.rate ?? 0), 0);
    const relayWires = (p?.ops ?? []).filter(
      (o: any) => o.kind === "link" && String(o.inputs?.supply?.at ?? "").startsWith("relay:")
    );

    assert.isAbove(intoRelay.length, 0, "expected r=24 relay link to redirect fitting east remotes");
    assert.isAtMost(
      intoRelayEt,
      maxCap + 1e-6,
      `r=24 relay over-subscribed: ${intoRelayEt.toFixed(2)} e/t > ${maxCap.toFixed(2)} e/t (${intoRelay.length} legs)`
    );
    assert.lengthOf(relayWires, 1);
    assert.isAtMost(relayWires[0].inputs.supply.rate, maxCap + 1e-6);

    const lockSim = new FastSim({ botFile: bot.file, logConsole: false });
    const lockCtrl = { x: 25, y: 8 };
    const lockCtrlLink = { x: 25, y: 10 };
    const lockSpawn = { x: 25, y: 22 };
    const lockSpawnLink = { x: 25, y: 20 };
    const lockRelay = { x: 47, y: 15 };
    lockSim.addRoom(HOME, homeTerrain, [
      { type: "controller", ...lockCtrl, owned: true, level: 7, progress: 0 },
      { type: "source", x: 18, y: 22 },
      { type: "spawn", name: "Spawn1", ...lockSpawn, energy: 300 },
      { type: "spawn", name: `${HOME}-spawn2`, x: 23, y: 22, energy: 300 },
      { type: "link", ...lockCtrlLink, energy: 0 },
      { type: "link", ...lockSpawnLink, energy: 0 },
      { type: "link", ...lockRelay, energy: 0 },
      ...lay.extensions
        .filter(
          e =>
            !(e.x === lockSpawn.x && e.y === lockSpawn.y) &&
            !(e.x === 23 && e.y === 22) &&
            !(e.x === lockSpawnLink.x && e.y === lockSpawnLink.y) &&
            !(e.x === lockCtrlLink.x && e.y === lockCtrlLink.y) &&
            !(e.x === lockRelay.x && e.y === lockRelay.y) &&
            !(e.x === 18 && e.y === 22)
        )
        .slice(0, 50)
        .map(e => ({ type: "extension", x: e.x, y: e.y, level: 7, energy: 100 }))
    ]);
    lockSim.addRoom("W0N1", openBorderTerrain({ west: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 6, y: 15 },
      { type: "source", x: 6, y: 18 },
      { type: "source", x: 6, y: 21 }
    ]);

    for (let t = 0; t < 5; t++) {
      for (const [id, o] of Object.entries<any>(lockSim.roomObjects)) {
        if (o && o.type === "constructionSite") delete lockSim.roomObjects[id];
      }
      lockSim.tick();
    }

    assert.deepEqual(lockSim.errors, []);
    const lockPlan = plan(lockSim, HOME);
    const lockWires = (lockPlan?.ops ?? []).filter(
      (o: any) => o.kind === "link" && String(o.inputs?.supply?.at ?? "").startsWith("relay:")
    );
    assert.lengthOf(lockWires, 1, "expected exactly one relay link op");
    const lockedDestKind = String(lockWires[0].inputs.toNodeId).split(":")[0];
    const relayChainDests = (lockPlan?.chains ?? [])
      .filter((c: string) => c.startsWith("relay("))
      .map((c: string) => /-> (spawn|controller) /.exec(c)?.[1])
      .filter(Boolean);
    assert.isAbove(relayChainDests.length, 0);
    for (const d of relayChainDests) {
      assert.equal(
        d === "controller" ? "ctrl" : "spawn",
        lockedDestKind,
        `relay mixed destinations across legs: [${relayChainDests.join(", ")}] vs wire -> ${lockedDestKind}`
      );
    }
  });
});
