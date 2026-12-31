/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  CLAIMER_COST,
  LEAVES_WITHIN,
  Land,
  SHED_HYSTERESIS,
  rankOwnerSig,
  shedWeakRoom
} from "../../src/ops/colonies";
import { buildNodeGraph } from "../../src/ops/nodes";
import { tickRoomRanks } from "../../src/ops/roomRank";

const makeLand = (room: string, owned: boolean, extra: Partial<Land> = {}): Land => ({
  room,
  controllerNodeId: `ctrl:${room}`,
  sources: extra.sources ?? 2,
  owned,
  ...extra
});

describe("UNCLAIM-WEAK (shedWeakRoom)", () => {
  const homes = [
    { room: "W1N1", budget: CLAIMER_COST },
    { room: "W2N1", budget: CLAIMER_COST }
  ];
  const sameWalk = (_home: string, _land: Land): number | null => 50;

  it("swaps the weakest standing owned room at GCL limit using the remaining able home", () => {
    const ownedStanding = [
      makeLand("W1N1", true, { rank: 100 }),
      makeLand("W2N1", true, { rank: 36 }),
      makeLand("W3N1", true, { rank: 55 })
    ];
    const open = [
      makeLand("W1N2", false, { rank: 120 }),
      makeLand("W1N3", false, { rank: 80 })
    ];
    const res = shedWeakRoom(homes, ownedStanding, open, 0, sameWalk);
    assert.deepEqual(res, { home: "W1N1", room: "W2N1", controllerNodeId: "ctrl:W2N1", target: open[0] });
  });

  it("returns null when slots is not zero", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })];
    const open = [makeLand("W1N2", false, { rank: 120 })];
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, 1, sameWalk));
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, -1, sameWalk));
  });

  it("never unclaims the last standing owned room", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 30 })];
    const open = [makeLand("W1N2", false, { rank: 120 })];
    assert.isNull(shedWeakRoom([{ room: "W1N1", budget: CLAIMER_COST }], ownedStanding, open, 0, sameWalk));
  });

  it("respects claimEnabled false, underway claims, spawnless colonies, and active raids", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })];
    const open = [makeLand("W1N2", false, { rank: 120 })];
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, 0, sameWalk, { claimEnabled: false }));
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, 0, sameWalk, { underway: true }));
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, 0, sameWalk, { hasSpawnless: true }));
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, 0, sameWalk, { raided: new Set(["W2N1"]) }));
    assert.deepEqual(shedWeakRoom(homes, ownedStanding, open, 0, sameWalk, { raided: new Set(["W1N1"]) }), {
      home: "W1N1",
      room: "W2N1",
      controllerNodeId: "ctrl:W2N1",
      target: open[0]
    });
  });

  it("refuses swap when owned or reachable open rooms mix ranked and unranked entries", () => {
    const openRanked = [makeLand("W1N2", false, { rank: 120 })];
    assert.isNull(
      shedWeakRoom(
        homes,
        [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true)],
        openRanked,
        0,
        sameWalk
      )
    );
    assert.isNull(
      shedWeakRoom(
        homes,
        [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 0 })],
        openRanked,
        0,
        sameWalk
      )
    );
    assert.isNull(
      shedWeakRoom(
        homes,
        [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })],
        [makeLand("W1N2", false, { rank: 120 }), makeLand("W1N3", false)],
        0,
        sameWalk
      )
    );
    assert.isNull(
      shedWeakRoom(
        homes,
        [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })],
        [makeLand("W1N2", false)],
        0,
        sameWalk
      )
    );
  });

  it("ignores unranked open rooms that no able home can reach", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })];
    const open = [makeLand("W1N2", false, { rank: 120 }), makeLand("W9N9", false)];
    const walk = (_home: string, land: Land): number | null => (land.room === "W9N9" ? null : 50);
    assert.deepEqual(shedWeakRoom(homes, ownedStanding, open, 0, walk), {
      home: "W1N1",
      room: "W2N1",
      controllerNodeId: "ctrl:W2N1",
      target: open[0]
    });
  });

  it("enforces SHED_HYSTERESIS and rejects dangerous open rooms", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 40 })];
    const exactBoundary = [makeLand("W1N2", false, { rank: 40 * SHED_HYSTERESIS })];
    assert.isNull(shedWeakRoom(homes, ownedStanding, exactBoundary, 0, () => 0));

    const closeWithWalk = [makeLand("W1N2", false, { rank: 50 })];
    assert.isNull(shedWeakRoom(homes, ownedStanding, closeWithWalk, 0, () => 100));

    const clearMargin = [makeLand("W1N2", false, { rank: 60 })];
    assert.deepEqual(shedWeakRoom(homes, ownedStanding, clearMargin, 0, () => 100), {
      home: "W1N1",
      room: "W2N1",
      controllerNodeId: "ctrl:W2N1",
      target: clearMargin[0]
    });

    const raidedOpen = [makeLand("W1N2", false, { rank: 120, danger: 1 })];
    assert.isNull(shedWeakRoom(homes, ownedStanding, raidedOpen, 0, () => 50));
  });

  it("never unclaims the only able home capable of claiming the replacement", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })];
    const open = [makeLand("W1N2", false, { rank: 120 })];

    const onlyWeakAffordable = [
      { room: "W1N1", budget: CLAIMER_COST - 50 },
      { room: "W2N1", budget: CLAIMER_COST }
    ];
    assert.isNull(shedWeakRoom(onlyWeakAffordable, ownedStanding, open, 0, sameWalk));

    const onlyWeakReachable = (home: string, _land: Land): number | null => (home === "W2N1" ? 50 : null);
    assert.isNull(shedWeakRoom(homes, ownedStanding, open, 0, onlyWeakReachable));

    const onlyStrongAffordable = [
      { room: "W1N1", budget: CLAIMER_COST },
      { room: "W2N1", budget: 300 }
    ];
    assert.deepEqual(shedWeakRoom(onlyStrongAffordable, ownedStanding, open, 0, sameWalk), {
      home: "W1N1",
      room: "W2N1",
      controllerNodeId: "ctrl:W2N1",
      target: open[0]
    });
  });

  it("returns undefined while waiting on an unmeasured walk", () => {
    const ownedStanding = [makeLand("W1N1", true, { rank: 100 }), makeLand("W2N1", true, { rank: 36 })];
    const open = [makeLand("W1N2", false, { rank: 120 })];
    assert.isUndefined(shedWeakRoom(homes, ownedStanding, open, 0, () => undefined));
  });

  it("builds consistent owner signatures within range 3", () => {
    const owners: Record<string, "us" | "them" | undefined> = {
      W1N1: "us",
      W2N1: "us",
      W0N1: "them",
      W5N1: "us",
      W1N2: undefined
    };
    assert.equal(rankOwnerSig("W1N1", owners), "W0N1!,W2N1");
    assert.equal(rankOwnerSig("W5N1", owners), "W2N1");
    assert.equal(rankOwnerSig("W2N1", owners), "W0N1!,W1N1,W5N1");
  });
});

const globals: Record<string, any> = {
  FIND_SOURCES: 105,
  FIND_MY_SPAWNS: 112,
  FIND_MY_STRUCTURES: 108,
  FIND_STRUCTURES: 107,
  FIND_DROPPED_RESOURCES: 106,
  FIND_MY_CONSTRUCTION_SITES: 114,
  FIND_HOSTILE_CREEPS: 103,
  FIND_MINERALS: 109,
  FIND_MY_CREEPS: 102,
  FIND_TOMBSTONES: 121,
  FIND_EXIT_LEFT: 7,
  FIND_EXIT_RIGHT: 3,
  FIND_EXIT_TOP: 1,
  FIND_EXIT_BOTTOM: 5,
  ERR_NO_PATH: -2,
  ERR_INVALID_ARGS: -10,
  RESOURCE_ENERGY: "energy",
  STRUCTURE_SPAWN: "spawn",
  STRUCTURE_EXTENSION: "extension",
  STRUCTURE_CONTAINER: "container",
  STRUCTURE_STORAGE: "storage",
  STRUCTURE_LINK: "link",
  STRUCTURE_ROAD: "road",
  STRUCTURE_RAMPART: "rampart",
  STRUCTURE_LAB: "lab",
  STRUCTURE_TERMINAL: "terminal",
  STRUCTURE_TOWER: "tower",
  STRUCTURE_KEEPER_LAIR: "keeperLair",
  STRUCTURE_PORTAL: "portal",
  STRUCTURE_INVADER_CORE: "invaderCore",
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  CREEP_LIFE_TIME: 1500,
  CREEP_CLAIM_LIFE_TIME: 600,
  TOWER_CAPACITY: 1000,
  ATTACK: "attack",
  RANGED_ATTACK: "ranged_attack",
  HEAL: "heal",
  RANGED_ATTACK_POWER: 10,
  HEAL_POWER: 12,
  TOUGH: "tough"
};

function mkRoom(
  name: string,
  opts: {
    owned: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl: { id: string; x: number; y: number; my?: boolean; owner?: string };
    sources: { id: string; x: number; y: number }[];
    hostiles?: any[];
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const mkStore = (energy: number, free: number) => ({
    energy,
    [globals.RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => free
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0)
      }
    : undefined;
  const ctrlObj = {
    id: opts.ctrl.id,
    my: opts.ctrl.my ?? opts.owned,
    owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
    level: opts.owned ? 4 : 0,
    progress: 0,
    progressTotal: 1000,
    pos: pos(opts.ctrl.x, opts.ctrl.y)
  };
  const srcObjs = opts.sources.map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const allStructures = spawnObj ? [spawnObj] : [];
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 800,
    energyCapacityAvailable: opts.budget ?? 800,
    getEventLog: () => [],
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
      if (type === globals.FIND_MY_STRUCTURES) return allStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return srcObjs;
      if (type === globals.FIND_HOSTILE_CREEPS) return opts.hostiles ?? [];
      return [];
    }
  };
}

describe("UNCLAIM-WEAK (nodes.ts & roomRank.ts integration)", () => {
  const saved: Record<string, any> = {};

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    saved.Game = (global as any).Game;
    saved.Memory = (global as any).Memory;
    (global as any).Memory = { opsWorld: {}, opsRooms: {} };
  });

  afterEach(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = saved[k];
    }
  });

  const makeGame = (rooms: Record<string, any>, gclLevel: number, creeps: Record<string, any> = {}, time = 100) => {
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(globals.FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    const exits: Record<string, Record<string, string>> = {
      W1N1: { [globals.FIND_EXIT_LEFT]: "W2N1", [globals.FIND_EXIT_TOP]: "W1N2", [globals.FIND_EXIT_RIGHT]: "W0N1" },
      W2N1: { [globals.FIND_EXIT_RIGHT]: "W1N1" },
      W1N2: { [globals.FIND_EXIT_BOTTOM]: "W1N1" },
      W0N1: { [globals.FIND_EXIT_LEFT]: "W1N1" }
    };
    return {
      time,
      gcl: { level: gclLevel },
      rooms,
      spawns,
      creeps,
      cpu: { bucket: 10000, limit: 50, getUsed: () => 0 },
      map: {
        describeExits: (name: string) => exits[name] ?? {},
        findRoute: () => [],
        getRoomStatus: () => ({ status: "normal" }),
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (x < 0 || y < 0 || x > 49 || y > 49 ? 1 : 0)
        })
      }
    };
  };

  const baseRooms = () => ({
    W1N1: mkRoom("W1N1", {
      owned: true,
      budget: 800,
      spawn: { x: 25, y: 25, name: "S1" },
      ctrl: { id: "c_w1n1", x: 25, y: 15 },
      sources: [
        { id: "s1a", x: 15, y: 25 },
        { id: "s1b", x: 35, y: 25 }
      ]
    }),
    W2N1: mkRoom("W2N1", {
      owned: true,
      budget: 800,
      spawn: { x: 25, y: 25, name: "S2" },
      ctrl: { id: "c_w2n1", x: 25, y: 15 },
      sources: [{ id: "s2a", x: 15, y: 25 }]
    }),
    W1N2: mkRoom("W1N2", {
      owned: false,
      ctrl: { id: "c_w1n2", x: 25, y: 35 },
      sources: [
        { id: "s3a", x: 15, y: 25 },
        { id: "s3b", x: 35, y: 25 }
      ]
    })
  });

  const seedRanks = (rooms: Record<string, any>) => {
    const owners: Record<string, "us" | "them" | undefined> = {};
    for (const [n, r] of Object.entries(rooms)) {
      owners[n] = r.controller.my ? "us" : r.controller.owner ? "them" : undefined;
    }
    (global as any).Memory.roomRanks = {
      W1N1: { alone: 100, added: 100, mean: 100, at: 100, ownerSig: rankOwnerSig("W1N1", owners) },
      W2N1: { alone: 36, added: 36, mean: 36, at: 100, ownerSig: rankOwnerSig("W2N1", owners) },
      W1N2: { alone: 120, added: 120, mean: 120, at: 100, ownerSig: rankOwnerSig("W1N2", owners) }
    };
  };

  it("emits graph.shed on the strong home to unclaim the weakest standing room at GCL limit", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    (global as any).Game = makeGame(rooms, 2, {}, 200);
    const g = buildNodeGraph(rooms.W1N1 as any);
    assert.deepEqual(g.shed, {
      room: "W2N1",
      controllerNodeId: "ctrl:c_w2n1",
      targetRoom: "W1N2",
      targetControllerNodeId: "ctrl:c_w1n2"
    });
    assert.deepEqual(g.colony, { room: "W1N2", controllerNodeId: "ctrl:c_w1n2", owned: false, site: undefined });
  });

  it("prefers shedding an unblocked spawnless room over a weak standing room", () => {
    const rooms: Record<string, any> = {
      ...baseRooms(),
      W0N1: mkRoom("W0N1", {
        owned: true,
        ctrl: { id: "c_w0n1", x: 25, y: 25 },
        sources: [{ id: "s0a", x: 20, y: 20 }]
      })
    };
    const owners: Record<string, "us" | "them" | undefined> = {
      W1N1: "us",
      W2N1: "us",
      W0N1: "us",
      W1N2: undefined
    };
    (global as any).Memory.roomRanks = {
      W1N1: { alone: 100, added: 100, mean: 100, at: 100, ownerSig: rankOwnerSig("W1N1", owners) },
      W2N1: { alone: 36, added: 36, mean: 36, at: 100, ownerSig: rankOwnerSig("W2N1", owners) },
      W0N1: { alone: 20, added: 20, mean: 20, at: 100, ownerSig: rankOwnerSig("W0N1", owners) },
      W1N2: { alone: 120, added: 120, mean: 120, at: 100, ownerSig: rankOwnerSig("W1N2", owners) }
    };
    (global as any).Game = makeGame(rooms, 3, {}, 201);
    const g = buildNodeGraph(rooms.W1N1 as any);
    assert.deepEqual(g.shed, {
      room: "W0N1",
      controllerNodeId: "ctrl:c_w0n1",
      targetRoom: "W1N2",
      targetControllerNodeId: "ctrl:c_w1n2"
    });
    assert.deepEqual(g.colony, { room: "W1N2", controllerNodeId: "ctrl:c_w1n2", owned: false, site: undefined });
  });

  for (const isSeen of [true, false]) {
    it(`unclaims by the ranks tickRoomRanks keeps beside a room Invaders reserved, in sight: ${isSeen}`, () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const constants = require("@screeps/common/lib/constants") as Record<string, any>;
      const savedConst = Object.fromEntries(Object.keys(constants).map(k => [k, (global as any)[k]]));
      Object.assign(global, constants);
      try {
        const rooms: Record<string, any> = {
          ...baseRooms(),
          W0N1: mkRoom("W0N1", {
            owned: false,
            ctrl: { id: "c_w0n1", x: 25, y: 25 },
            sources: [{ id: "s0a", x: 20, y: 20 }]
          })
        };
        rooms.W0N1.controller.reservation = { username: "Invader", ticksToEnd: 4000 };
        const start = isSeen ? 400 : 410;
        (global as any).Game = makeGame(rooms, 3, {}, start);
        buildNodeGraph(rooms.W1N1 as any);
        if (!isSeen) delete rooms.W0N1;
        tickRoomRanks(1000, 10);
        const ranks = (global as any).Memory.roomRanks;
        ranks.W1N1.mean = 100;
        ranks.W2N1.mean = 36;
        ranks.W1N2.mean = 120;
        (global as any).Game = makeGame(rooms, 2, {}, start + 1);
        assert.deepEqual(buildNodeGraph(rooms.W1N1 as any).shed, {
          room: "W2N1",
          controllerNodeId: "ctrl:c_w2n1",
          targetRoom: "W1N2",
          targetControllerNodeId: "ctrl:c_w1n2"
        });
      } finally {
        for (const [k, v] of Object.entries(savedConst)) {
          if (v === undefined) delete (global as any)[k];
          else (global as any)[k] = v;
        }
      }
    });
  }

  it("forgets a room lost out of sight, and unclaims the weakest that still stands", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    const { opsWorld } = (global as any).Memory;
    opsWorld["ctrl:lost"] = { id: "ctrl:lost", kind: "controller", room: "E7S17", x: 40, y: 29, spots: 4, owned: true };
    (global as any).Game = makeGame(rooms, 2, {}, 205);
    assert.deepEqual(buildNodeGraph(rooms.W1N1 as any).shed, {
      room: "W2N1",
      controllerNodeId: "ctrl:c_w2n1",
      targetRoom: "W1N2",
      targetControllerNodeId: "ctrl:c_w1n2"
    });
    assert.isNotOk(opsWorld["ctrl:lost"].owned);
  });

  it("disables weak owned shedding when Memory.claimRooms is false", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    (global as any).Memory.claimRooms = false;
    (global as any).Game = makeGame(rooms, 2, {}, 202);
    assert.isUndefined(buildNodeGraph(rooms.W1N1 as any).shed);
  });

  it("waits when ownerSig mismatches on an owned standing room or reachable open room", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    (global as any).Memory.roomRanks.W2N1.ownerSig = "stale";
    (global as any).Game = makeGame(rooms, 2, {}, 203);
    assert.isUndefined(buildNodeGraph(rooms.W1N1 as any).shed);

    seedRanks(rooms);
    (global as any).Memory.roomRanks.W1N2.ownerSig = "stale";
    (global as any).Game = makeGame(rooms, 2, {}, 204);
    assert.isUndefined(buildNodeGraph(rooms.W1N1 as any).shed);
  });

  it("waits when an unowned colony claim is underway or the weakest room has a player raid", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    const claimer = {
      name: "clm1",
      spawning: false,
      room: rooms.W1N1,
      memory: { job: "claim:ctrl:c_w1n2", opRoom: "W1N1" }
    };
    (global as any).Game = makeGame(rooms, 2, { clm1: claimer }, 205);
    assert.isUndefined(buildNodeGraph(rooms.W1N1 as any).shed);

    const raidedRooms = baseRooms();
    raidedRooms.W2N1 = mkRoom("W2N1", {
      owned: true,
      budget: 800,
      spawn: { x: 25, y: 25, name: "S2" },
      ctrl: { id: "c_w2n1", x: 25, y: 15 },
      sources: [{ id: "s2a", x: 15, y: 25 }],
      hostiles: [
        {
          id: "foe1",
          owner: { username: "enemy" },
          pos: { x: 20, y: 20, roomName: "W2N1" },
          getActiveBodyparts: (p: string) => (p === "attack" ? 5 : 0)
        }
      ]
    });
    seedRanks(raidedRooms);
    (global as any).Memory.opsFoes = { enemy: 200 };
    (global as any).Game = makeGame(raidedRooms, 2, {}, 206);
    assert.isUndefined(buildNodeGraph(raidedRooms.W1N1 as any).shed);
  });

  const staysOf = (rooms: Record<string, any>): Record<string, number | undefined> => ({
    W1N1: buildNodeGraph(rooms.W1N1 as any).leavesIn,
    W2N1: buildNodeGraph(rooms.W2N1 as any).leavesIn
  });

  it("LEAVING-ROOM: only the room picked for unclaiming is leaving", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    (global as any).Game = makeGame(rooms, 2, {}, 220);
    assert.deepEqual(staysOf(rooms), { W1N1: undefined, W2N1: LEAVES_WITHIN });
  });

  it("LEAVING-ROOM: the next to go is leaving already while another claim is underway", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    const claimer = {
      name: "clm1",
      spawning: false,
      room: rooms.W1N1,
      memory: { job: "claim:ctrl:c_w1n2", opRoom: "W1N1" }
    };
    (global as any).Game = makeGame(rooms, 2, { clm1: claimer }, 221);
    assert.isUndefined(buildNodeGraph(rooms.W1N1 as any).shed);
    assert.deepEqual(staysOf(rooms), { W1N1: undefined, W2N1: LEAVES_WITHIN });
  });

  it("LEAVING-ROOM: the weakest room stays when no open room beats it, or a slot is free", () => {
    const rooms = baseRooms();
    seedRanks(rooms);
    (global as any).Memory.roomRanks.W1N2.mean = 37;
    (global as any).Game = makeGame(rooms, 2, {}, 222);
    assert.deepEqual(staysOf(rooms), { W1N1: undefined, W2N1: undefined });

    seedRanks(rooms);
    (global as any).Game = makeGame(rooms, 3, {}, 223);
    assert.deepEqual(staysOf(rooms), { W1N1: undefined, W2N1: undefined });
  });

  it("waits in buildNodeGraph when the weakest standing room is the only able home", () => {
    const rooms = baseRooms();
    rooms.W1N1.energyCapacityAvailable = 300;
    seedRanks(rooms);
    (global as any).Game = makeGame(rooms, 2, {}, 207);
    assert.isUndefined(buildNodeGraph(rooms.W1N1 as any).shed);
  });

  it("tickRoomRanks ranks owned standing rooms with fresh ownerSig matching rankOwnerSig", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const constants = require("@screeps/common/lib/constants") as Record<string, any>;
    const savedConst: Record<string, any> = {};
    for (const [k, v] of Object.entries(constants)) {
      savedConst[k] = (global as any)[k];
      (global as any)[k] = v;
    }
    try {
      const rooms = baseRooms();
      (global as any).Game = makeGame(rooms, 2, {}, 300);
      buildNodeGraph(rooms.W1N1 as any);
      const ranked = tickRoomRanks(50, 5);
      assert.equal(ranked, 3);
      const ranks = (global as any).Memory.roomRanks;
      const owners: Record<string, "us" | "them" | undefined> = { W1N1: "us", W2N1: "us", W1N2: undefined };
      for (const name of ["W1N1", "W2N1", "W1N2"]) {
        assert.isAbove(ranks[name].mean, 0);
        assert.closeTo(ranks[name].mean, (ranks[name].alone + ranks[name].added) / 2, 1e-9);
        assert.equal(ranks[name].ownerSig, rankOwnerSig(name, owners));
      }
      assert.isAbove(ranks.W1N1.mean, ranks.W2N1.mean);
    } finally {
      for (const [k, v] of Object.entries(savedConst)) {
        if (v === undefined) delete (global as any)[k];
        else (global as any)[k] = v;
      }
    }
  });
});
