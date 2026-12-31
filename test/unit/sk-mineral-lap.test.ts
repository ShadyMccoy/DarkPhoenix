/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { readFileSync } from "fs";
import path from "path";
import { buildNodeGraph } from "../../src/ops/nodes";
import { KEEPER_SOURCE_ENERGY } from "../../src/primitives";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };
let nextTick = 3000;

function makeStore(contents: Record<string, number>) {
  return {
    ...contents,
    getFreeCapacity: () => 50000,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : Object.values(contents).reduce((s, n) => s + n, 0))
  };
}

function makeTerrain(raw?: string) {
  if (raw) {
    return {
      get: (x: number, y: number): number => {
        const ch = raw[y * 50 + x];
        return ch === "1" ? 1 : ch === "2" ? 2 : 0;
      }
    };
  }
  return {
    get: (x: number, y: number): number => {
      if (y === 0 || y === 49) return 1;
      if (x === 0 || x === 49) return y >= 15 && y <= 35 ? 0 : 1;
      return 0;
    }
  };
}

function runDen(
  homeName: string,
  skName: string,
  sources: { id: string; x: number; y: number; lx: number; ly: number }[],
  mineral: { x: number; y: number; lx: number; ly: number; amount: number },
  skRawTerrain?: string
) {
  const pos = (room: string, x: number, y: number) => ({ x, y, roomName: room });
  const sp = {
    id: `sp_${homeName}`,
    name: `Spawn_${homeName}`,
    owner: { username: "me" },
    structureType: "spawn",
    pos: pos(homeName, 25, 25),
    store: makeStore({ energy: 300 }),
    my: true,
    isActive: () => true
  };
  const home = {
    name: homeName,
    controller: { id: `c_${homeName}`, pos: pos(homeName, 25, 10), my: true, level: 7, progress: 0, progressTotal: 1 },
    energyAvailable: 5600,
    energyCapacityAvailable: 5600,
    find: (t: number) => {
      if (t === constants.FIND_STRUCTURES || t === constants.FIND_MY_STRUCTURES || t === constants.FIND_MY_SPAWNS) {
        return [sp];
      }
      if (t === constants.FIND_SOURCES) {
        return [{ id: `sh_${homeName}`, pos: pos(homeName, 15, 25), energy: 3000, energyCapacity: 3000 }];
      }
      return [];
    },
    lookForAt: () => []
  };
  const skStructures: any[] = [
    ...sources.map(s => ({ id: `l_${s.id}`, structureType: "keeperLair", pos: pos(skName, s.lx, s.ly), ticksToSpawn: 50 })),
    { id: `lmin_${skName}`, structureType: "keeperLair", pos: pos(skName, mineral.lx, mineral.ly), ticksToSpawn: 50 },
    { id: `ext_${skName}`, structureType: "extractor", pos: pos(skName, mineral.x, mineral.y), cooldown: 0, isActive: () => true }
  ];
  const skSources = sources.map(s => ({
    id: s.id,
    pos: pos(skName, s.x, s.y),
    energy: KEEPER_SOURCE_ENERGY,
    energyCapacity: KEEPER_SOURCE_ENERGY
  }));
  const skMinerals = [
    { id: `m_${skName}`, pos: pos(skName, mineral.x, mineral.y), mineralType: "X", mineralAmount: mineral.amount, density: 3 }
  ];
  const sk = {
    name: skName,
    controller: undefined,
    energyAvailable: 0,
    energyCapacityAvailable: 0,
    find: (t: number) => {
      if (t === constants.FIND_STRUCTURES) return skStructures;
      if (t === constants.FIND_SOURCES) return skSources;
      if (t === constants.FIND_MINERALS) return skMinerals;
      return [];
    },
    lookForAt: () => []
  };
  const opsWorld: Record<string, any> = {
    [`src:sh_${homeName}`]: {
      id: `src:sh_${homeName}`,
      kind: "source",
      room: homeName,
      x: 15,
      y: 25,
      spots: 3,
      energyCapacity: 3000,
      controllerNodeId: `ctrl:c_${homeName}`
    },
    [`ctrl:c_${homeName}`]: {
      id: `ctrl:c_${homeName}`,
      kind: "controller",
      room: homeName,
      x: 25,
      y: 10,
      spots: 3,
      owned: true
    }
  };
  for (const s of sources) {
    opsWorld[`src:${s.id}`] = {
      id: `src:${s.id}`,
      kind: "source",
      room: skName,
      x: s.x,
      y: s.y,
      spots: 3,
      energyCapacity: KEEPER_SOURCE_ENERGY
    };
  }
  const opsRooms: Record<string, any> = {
    [homeName]: { seen: nextTick },
    [skName]: {
      seen: nextTick,
      guards: [
        ...sources.map(s => ({ x: s.lx, y: s.ly })),
        { x: mineral.lx, y: mineral.ly },
        ...sources.map(s => ({ x: s.x, y: s.y })),
        { x: mineral.x, y: mineral.y }
      ],
      mineral: { x: mineral.x, y: mineral.y, type: "X", density: 3 }
    }
  };
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setG = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  for (const [k, v] of Object.entries(constants)) setG(k, v);
  setG("Game", {
    time: ++nextTick,
    rooms: { [homeName]: home, [skName]: sk },
    spawns: { [sp.name]: sp },
    gcl: { level: 1, progress: 0, progressTotal: 1 },
    creeps: {},
    cpu: { getUsed: () => 0, limit: 100, tickLimit: 500, bucket: 10000 },
    map: {
      getRoomTerrain: (n: string) => (n === skName ? makeTerrain(skRawTerrain) : makeTerrain()),
      describeExits: (n: string) => (n === homeName ? { "3": skName } : { "7": homeName }),
      getRoomLinearDistance: (a: string, b: string) => (a === b ? 0 : 1),
      getRoomStatus: () => ({ status: "normal", timestamp: null }),
      findRoute: (a: string, b: string) => (a === b ? [] : [{ exit: 3, room: b }])
    }
  });
  setG("Memory", { opsRooms, opsWorld, opsPlans: {}, creeps: {} });
  setG("PathFinder", {
    CostMatrix: class {
      public d = new Uint8Array(2500);
      public set(x: number, y: number, v: number) {
        this.d[y * 50 + x] = v;
      }
      public get(x: number, y: number) {
        return this.d[y * 50 + x];
      }
    },
    search: () => ({ path: [], incomplete: true })
  });
  try {
    return buildNodeGraph(home as any, { atOnce: true }).dens?.[skName];
  } finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
  }
}

function loadLive(room: string) {
  const file = path.resolve(__dirname, "../fixtures/real-rooms", `shard0-${room}.json`);
  const data = JSON.parse(readFileSync(file, "utf8"));
  const srcs = data.objects.filter((o: any) => o.type === "source");
  const lairs = data.objects.filter((o: any) => o.type === "keeperLair");
  const min = data.objects.find((o: any) => o.type === "mineral");
  const nearLair = (x: number, y: number) =>
    lairs.find((l: any) => Math.max(Math.abs(l.x - x), Math.abs(l.y - y)) <= 5);
  return {
    terrain: data.terrain as string,
    sources: srcs.map((s: any, i: number) => {
      const l = nearLair(s.x, s.y);
      return { id: `${room}_s${i}`, x: s.x, y: s.y, lx: l.x, ly: l.y };
    }),
    mineral: (() => {
      const l = nearLair(min.x, min.y);
      return { x: min.x, y: min.y, lx: l.x, ly: l.y, amount: 70000 };
    })()
  };
}

describe("terrain-measured den.mineralLap", () => {
  it("keeps den.lap 3-lair and measures exact 4-lair mineralLap on NEAR, W6S25, and W6S26", () => {
    const nearDen = runDen(
      "W21S25",
      "W20S25",
      [
        { id: "n1", x: 10, y: 9, lx: 13, ly: 6 },
        { id: "n2", x: 9, y: 25, lx: 12, ly: 28 },
        { id: "n3", x: 12, y: 41, lx: 15, ly: 44 }
      ],
      { x: 20, y: 17, lx: 23, ly: 14, amount: 70000 }
    )!;
    const w25 = loadLive("W6S25");
    const w25Den = runDen("W23S25", "W22S25", w25.sources, w25.mineral, w25.terrain)!;
    const w26 = loadLive("W6S26");
    const w26Den = runDen("W25S26", "W24S26", w26.sources, w26.mineral, w26.terrain)!;

    console.log(
      `  mineralLap: NEAR ${nearDen.lap}->${nearDen.mineralLap} (+${nearDen.mineralLap! - nearDen.lap}), ` +
        `W6S25 ${w25Den.lap}->${w25Den.mineralLap} (+${w25Den.mineralLap! - w25Den.lap}), ` +
        `W6S26 ${w26Den.lap}->${w26Den.mineralLap} (+${w26Den.mineralLap! - w26Den.lap})`
    );

    assert.isDefined(nearDen.mineralLap);
    assert.isAtLeast(nearDen.mineralLap!, nearDen.lap);
    assert.isBelow(nearDen.mineralLap! - nearDen.lap, 30);

    assert.isDefined(w25Den.mineralLap);
    assert.isAbove(w25Den.mineralLap!, w25Den.lap);
    assert.isAbove(w25Den.mineralLap! - w25Den.lap, 20);

    assert.isDefined(w26Den.mineralLap);
    assert.isAtLeast(w26Den.mineralLap!, w26Den.lap);
  });

  it("returns mineralLap 0 for 0-source mineral-only rooms and undefined when depleted", () => {
    const mOnly = runDen("W27S25", "W26S25", [], { x: 20, y: 17, lx: 23, ly: 14, amount: 70000 })!;
    assert.equal(mOnly.mineralLap, 0);

    const empty = runDen(
      "W29S25",
      "W28S25",
      [
        { id: "e1", x: 10, y: 9, lx: 13, ly: 6 },
        { id: "e2", x: 9, y: 25, lx: 12, ly: 28 },
        { id: "e3", x: 12, y: 41, lx: 15, ly: 44 }
      ],
      { x: 20, y: 17, lx: 23, ly: 14, amount: 0 }
    )!;
    assert.isUndefined(empty.mineralLap);
  });
});
