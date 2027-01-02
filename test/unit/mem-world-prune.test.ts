/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { limitRooms } from "../../src/ops/paths";

const constants = require("@screeps/common/lib/constants");

function mkTerrain(): () => { get: (x: number, y: number) => number } {
  return () => ({
    get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
  });
}

function mkBaseGame(time: number, rooms: Record<string, any> = {}, creeps: Record<string, any> = {}): any {
  return {
    time,
    rooms,
    creeps,
    spawns: {},
    gcl: { level: 4, progress: 0, progressTotal: 1000 },
    shard: { name: "shard0" },
    cpu: { bucket: 10000, limit: 50, getUsed: () => 0 },
    market: { orders: {}, credits: 0, getAllOrders: () => [], getHistory: () => [] },
    map: {
      describeExits: () => ({}),
      getRoomStatus: () => ({ status: "normal" }),
      getRoomTerrain: mkTerrain()
    }
  };
}

describe("MEM-WORLD-PRUNE", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const savedKeys = [...Object.keys(constants), "Game", "Memory"];

  before(() => {
    for (const k of savedKeys) saved[k] = g[k];
    Object.assign(g, constants);
  });

  after(() => {
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  beforeEach(() => {
    limitRooms([], {});
  });

  it("drops redundant opsWorld .id and same-room .controllerNodeId while keeping overrides", () => {
    const { pruneWorldMemory } = require("../../src/ops/nodes");
    g.Memory = {
      opsWorld: {
        "ctrl:c1": { id: "ctrl:c1", kind: "controller", room: "W1N1", x: 25, y: 25, spots: 3, owned: false },
        "src:s1": {
          id: "src:s1",
          kind: "source",
          room: "W1N1",
          x: 10,
          y: 10,
          spots: 3,
          controllerNodeId: "ctrl:c1",
          energyCapacity: 3000
        },
        "src:s2": {
          id: "src:s2",
          kind: "source",
          room: "W1N1",
          x: 20,
          y: 20,
          spots: 3,
          controllerNodeId: "ctrl:other",
          energyCapacity: 3000
        },
        "ctrl:weird": { id: "ctrl:actual", kind: "controller", room: "W2N1", x: 25, y: 25, spots: 3 }
      },
      opsRooms: {
        W1N1: { seen: 1000 },
        W2N1: { seen: 1000 }
      }
    };
    g.Game = mkBaseGame(1000);

    pruneWorldMemory(1000);

    assert.notProperty(g.Memory.opsWorld["ctrl:c1"], "id");
    assert.notProperty(g.Memory.opsWorld["src:s1"], "id");
    assert.notProperty(g.Memory.opsWorld["src:s1"], "controllerNodeId");
    assert.equal(g.Memory.opsWorld["src:s2"].controllerNodeId, "ctrl:other");
    assert.equal(g.Memory.opsWorld["ctrl:weird"].id, "ctrl:actual");
  });

  it("hydrates compacted opsWorld entries in buildNodeGraph and roomRank across a global reset", () => {
    const { pruneWorldMemory } = require("../../src/ops/nodes");
    const pos = (x: number, y: number, roomName: string) => ({
      x,
      y,
      roomName,
      inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
      getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy))
    });
    const spawnObj = {
      id: "sp1",
      name: "S1",
      owner: { username: "me" },
      structureType: "spawn",
      pos: pos(25, 25, "W1N1"),
      store: { energy: 300, getUsedCapacity: () => 300, getFreeCapacity: () => 0 },
      isActive: () => true,
      spawnCreep: () => -6,
      spawning: null
    };
    const home = {
      name: "W1N1",
      controller: {
        id: "c_home",
        my: true,
        owner: { username: "me" },
        level: 4,
        progress: 0,
        progressTotal: 1000,
        pos: pos(25, 30, "W1N1")
      },
      energyAvailable: 300,
      energyCapacityAvailable: 300,
      find: (type: number) => {
        if (type === constants.FIND_SOURCES) return [{ id: "s_home", pos: pos(20, 25, "W1N1"), energyCapacity: 3000 }];
        if (type === constants.FIND_MY_SPAWNS || type === constants.FIND_MY_STRUCTURES) return [spawnObj];
        if (type === constants.FIND_STRUCTURES) return [spawnObj];
        return [];
      },
      lookForAt: () => []
    };
    g.Memory = {
      opsWorld: {
        "ctrl:c_rem": { id: "ctrl:c_rem", kind: "controller", room: "W2N1", x: 25, y: 25, spots: 3, owned: false },
        "src:s_rem": {
          id: "src:s_rem",
          kind: "source",
          room: "W2N1",
          x: 15,
          y: 25,
          spots: 3,
          controllerNodeId: "ctrl:c_rem",
          energyCapacity: 3000
        }
      },
      opsRooms: { W2N1: { seen: 1000 } }
    };
    g.Game = mkBaseGame(1000, { W1N1: home });
    g.Game.spawns = { S1: spawnObj };
    pruneWorldMemory(1000);

    const savedMemory = JSON.parse(JSON.stringify(g.Memory));
    for (const key of Object.keys(require.cache)) {
      if (key.includes("/src/ops/nodes") || key.includes("/src/ops/roomRank")) delete require.cache[key];
    }
    g.Memory = savedMemory;
    g.Game = mkBaseGame(1001, { W1N1: home });
    g.Game.map.describeExits = (name: string) =>
      name === "W1N1"
        ? { [constants.FIND_EXIT_RIGHT]: "W2N1" }
        : name === "W2N1"
        ? { [constants.FIND_EXIT_LEFT]: "W1N1" }
        : {};
    g.Game.spawns = { S1: spawnObj };

    const { buildNodeGraph, worldNodes } = require("../../src/ops/nodes");
    const { tickRoomRanks } = require("../../src/ops/roomRank");
    buildNodeGraph(home);
    const nodes = worldNodes();

    assert.equal(nodes["ctrl:c_rem"].id, "ctrl:c_rem");
    assert.equal(nodes["src:s_rem"].id, "src:s_rem");
    assert.equal(nodes["src:s_rem"].controllerNodeId, "ctrl:c_rem");
    assert.notProperty(g.Memory.opsWorld["src:s_home"], "id");
    assert.notProperty(g.Memory.opsWorld["src:s_home"], "controllerNodeId");

    const ranked = tickRoomRanks(50, 2);
    assert.equal(ranked, 2);
    assert.isAbove(g.Memory.roomRanks.W2N1.mean, 0);
  });

  it("clears expired reservedUntil immediately and takenUntil only after grace window", () => {
    const { pruneWorldMemory } = require("../../src/ops/nodes");
    const now = 20000;
    g.Memory = {
      opsWorld: {
        "ctrl:own": { kind: "controller", room: "W1N1", x: 10, y: 10, spots: 3, reservedUntil: 19999 },
        "ctrl:recent": {
          kind: "controller",
          room: "W2N1",
          x: 10,
          y: 10,
          spots: 3,
          taken: true,
          invaders: true,
          takenUntil: now - 100
        },
        "ctrl:oldInv": {
          kind: "controller",
          room: "W3N1",
          x: 10,
          y: 10,
          spots: 3,
          taken: true,
          invaders: true,
          takenUntil: now - 6000
        },
        "ctrl:oldPlayer": {
          kind: "controller",
          room: "W4N1",
          x: 10,
          y: 10,
          spots: 3,
          taken: true,
          takenUntil: now - 6000
        },
        "ctrl:closed": {
          kind: "controller",
          room: "W5N1",
          x: 10,
          y: 10,
          spots: 3,
          taken: true,
          invaders: true,
          takenUntil: now - 6000
        }
      },
      opsRooms: {
        W1N1: { seen: now },
        W2N1: { seen: now - 2000 },
        W3N1: { seen: now - 7000 },
        W4N1: { seen: now - 7000 },
        W5N1: { seen: now - 7000, closedUntil: now + 5000 }
      }
    };
    g.Game = mkBaseGame(now);

    pruneWorldMemory(now);

    assert.notProperty(g.Memory.opsWorld["ctrl:own"], "reservedUntil");
    assert.equal(g.Memory.opsWorld["ctrl:recent"].takenUntil, now - 100);
    assert.notProperty(g.Memory.opsWorld["ctrl:oldInv"], "takenUntil");
    assert.notProperty(g.Memory.opsWorld["ctrl:oldInv"], "invaders");
    assert.notProperty(g.Memory.opsWorld["ctrl:oldInv"], "taken");
    assert.notProperty(g.Memory.opsWorld["ctrl:oldPlayer"], "takenUntil");
    assert.isTrue(g.Memory.opsWorld["ctrl:oldPlayer"].taken);
    assert.equal(g.Memory.opsWorld["ctrl:closed"].takenUntil, now - 6000);
  });

  it("clears expired raid, closedUntil, dead scout, expired tried, expired portals, stale foeAt, and empty stubs", () => {
    const { FOE_AT_TTL, pruneWorldMemory } = require("../../src/ops/nodes");
    const now = FOE_AT_TTL + 50000;
    g.Memory = {
      opsWorld: {},
      opsRooms: {
        W1N1: {
          seen: now - 100,
          raid: { until: now - 1, hits: 100, shots: 0, heal: 0, npc: true },
          closedUntil: now - 500,
          scout: "deadScout",
          tried: now - 2500,
          portals: [
            { x: 1, y: 1, to: { x: 1, y: 1, room: "W9N9" }, closes: now - 10 },
            { x: 2, y: 2, to: { x: 2, y: 2, room: "W8N8" }, closes: now + 1000 }
          ],
          foeAt: now - FOE_AT_TTL
        },
        W2N1: {
          seen: now - 100,
          raid: { until: now + 100, hits: 100, shots: 0, heal: 0, npc: true },
          closedUntil: now - 1000,
          scout: "liveScout",
          tried: now - 100,
          foeAt: now - 1000
        },
        W3N1: {
          seen: now - 2000,
          closedUntil: now - 1000
        },
        W4N1: {
          seen: now - 7000,
          closedUntil: now - 6000
        },
        W5N1: {
          scout: "gone",
          tried: now - 3000
        },
        "shard1:W6N1": {
          scout: "gone",
          tried: now - 3000
        },
        W7N1: {
          wentOn: true
        }
      }
    };
    g.Game = mkBaseGame(now, {}, { liveScout: { memory: { look: "W2N1" } } });

    pruneWorldMemory(now);

    assert.notProperty(g.Memory.opsRooms.W1N1, "raid");
    assert.notProperty(g.Memory.opsRooms.W1N1, "closedUntil");
    assert.notProperty(g.Memory.opsRooms.W1N1, "scout");
    assert.notProperty(g.Memory.opsRooms.W1N1, "tried");
    assert.deepEqual(g.Memory.opsRooms.W1N1.portals, [
      { x: 2, y: 2, to: { x: 2, y: 2, room: "W8N8" }, closes: now + 1000 }
    ]);
    assert.notProperty(g.Memory.opsRooms.W1N1, "foeAt");

    assert.isDefined(g.Memory.opsRooms.W2N1.raid);
    assert.equal(g.Memory.opsRooms.W2N1.scout, "liveScout");
    assert.equal(g.Memory.opsRooms.W2N1.foeAt, now - 1000);
    assert.notProperty(g.Memory.opsRooms.W2N1, "closedUntil");

    assert.equal(g.Memory.opsRooms.W3N1.closedUntil, now - 1000);
    assert.notProperty(g.Memory.opsRooms.W4N1, "closedUntil");

    assert.notProperty(g.Memory.opsRooms, "W5N1");
    assert.notProperty(g.Memory.opsRooms["shard1:W6N1"], "scout");
    assert.equal(g.Memory.opsRooms["shard1:W6N1"].tried, now - 3000);
    assert.isTrue(g.Memory.opsRooms.W7N1.wentOn);
  });

  it("evicts cold unprotected rooms and keeps protected rooms across opsRooms, opsWorld, and roomRanks", () => {
    const { COLD_ROOM_TTL, pruneWorldMemory } = require("../../src/ops/nodes");
    const now = COLD_ROOM_TTL + 50000;
    const oldSeen = now - COLD_ROOM_TTL - 1;
    g.Memory = {
      opsRooms: {
        W1N1: { seen: oldSeen },
        W2N1: { seen: oldSeen, guards: [{ x: 10, y: 10 }] },
        W3N1: { seen: oldSeen, gates: [{ x: 5, y: 5, to: { shard: "shard1", room: "W3N1" } }] },
        W4N1: { seen: oldSeen },
        W5N1: { seen: oldSeen },
        W6N1: { seen: oldSeen, core: { x: 25, y: 25, hits: 100000 } }
      },
      opsWorld: {
        "ctrl:c1": { kind: "controller", room: "W1N1", x: 25, y: 25, spots: 3 },
        "src:s1": { kind: "source", room: "W1N1", x: 10, y: 10, spots: 3 },
        "src:s2": { kind: "source", room: "W2N1", x: 10, y: 10, spots: 3 },
        "ctrl:c4": { kind: "controller", room: "W4N1", x: 25, y: 25, spots: 3, taken: true },
        "ctrl:c5": { kind: "controller", room: "W5N1", x: 25, y: 25, spots: 3 }
      },
      roomRanks: {
        W1N1: { alone: 50, added: 50, mean: 50, at: oldSeen, ownerSig: "" },
        W4N1: { alone: 40, added: 40, mean: 40, at: oldSeen, ownerSig: "" },
        W5N1: { alone: 60, added: 60, mean: 60, at: oldSeen, ownerSig: "" },
        ORPHAN: { alone: 30, added: 30, mean: 30, at: oldSeen, ownerSig: "" }
      }
    };
    const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
    resetEphemeralMemory();
    getOpsPlans().HOME = {
      ops: [{ kind: "claim", inputs: { room: "W5N1", controllerNodeId: "ctrl:c5" } }]
    };
    g.Game = mkBaseGame(now);

    pruneWorldMemory(now);

    assert.notProperty(g.Memory.opsRooms, "W1N1");
    assert.notProperty(g.Memory.opsWorld, "ctrl:c1");
    assert.notProperty(g.Memory.opsWorld, "src:s1");
    assert.notProperty(g.Memory.roomRanks, "W1N1");
    assert.notProperty(g.Memory.roomRanks, "ORPHAN");

    assert.property(g.Memory.opsRooms, "W2N1");
    assert.property(g.Memory.opsRooms, "W3N1");
    assert.property(g.Memory.opsRooms, "W4N1");
    assert.property(g.Memory.opsRooms, "W5N1");
    assert.property(g.Memory.opsRooms, "W6N1");
    assert.property(g.Memory.opsWorld, "src:s2");
    assert.property(g.Memory.opsWorld, "ctrl:c4");
    assert.property(g.Memory.opsWorld, "ctrl:c5");
    assert.property(g.Memory.roomRanks, "W4N1");
    assert.property(g.Memory.roomRanks, "W5N1");
  });

  it("prunes opsFoes past OPS_FOES_TTL and keeps recent foes", () => {
    const { OPS_FOES_TTL, pruneWorldMemory } = require("../../src/ops/nodes");
    const now = OPS_FOES_TTL + 10000;
    g.Memory = {
      opsFoes: {
        oldFoe: now - OPS_FOES_TTL,
        recentFoe: now - OPS_FOES_TTL + 1
      }
    };
    g.Game = mkBaseGame(now);

    pruneWorldMemory(now);

    assert.notProperty(g.Memory.opsFoes, "oldFoe");
    assert.equal(g.Memory.opsFoes.recentFoe, now - OPS_FOES_TTL + 1);
  });

  it("rounds roomRanks floats and hashes long ownerSig while preserving short ownerSig compatibility", () => {
    const { compactOwnerSig, ownerSigMatches, pruneWorldMemory } = require("../../src/ops/nodes");
    const longSig = "W10N10,W10N11,W10N12,W11N10,W11N11,W11N12,W12N10";
    const shortSig = "W10N10,W10N11";
    g.Memory = {
      opsWorld: {
        "ctrl:a": { kind: "controller", room: "W1N1", x: 25, y: 25, spots: 3 },
        "ctrl:b": { kind: "controller", room: "W2N1", x: 25, y: 25, spots: 3 }
      },
      opsRooms: { W1N1: { seen: 1000 }, W2N1: { seen: 1000 } },
      roomRanks: {
        W1N1: {
          alone: 103.456789123456,
          added: 72.123456789012,
          mean: 87.790122956234,
          at: 1000,
          ownerSig: longSig
        },
        W2N1: {
          alone: 45.1,
          added: 45.1,
          mean: 45.1,
          at: 1000,
          ownerSig: shortSig
        }
      }
    };
    g.Game = mkBaseGame(1000);

    pruneWorldMemory(1000);

    const a = g.Memory.roomRanks.W1N1;
    assert.equal(a.alone, 103.46);
    assert.equal(a.added, 72.12);
    assert.equal(a.mean, 87.79);
    assert.equal(a.ownerSig, compactOwnerSig(longSig));
    assert.isBelow(a.ownerSig.length, longSig.length);
    assert.isTrue(ownerSigMatches(a.ownerSig, longSig));
    assert.isTrue(ownerSigMatches(longSig, longSig));
    assert.isFalse(ownerSigMatches(a.ownerSig, `${longSig}!`));

    assert.equal(g.Memory.roomRanks.W2N1.ownerSig, shortSig);
  });

  it("achieves major JSON byte savings on a realistic multi-room snapshot and is idempotent", () => {
    const { COLD_ROOM_TTL, FOE_AT_TTL, OPS_FOES_TTL, pruneWorldMemory } = require("../../src/ops/nodes");
    const now = 900000;
    const opsWorld: Record<string, any> = {};
    const opsRooms: Record<string, any> = {};
    const roomRanks: Record<string, any> = {};
    const opsFoes: Record<string, number> = {};
    const longSig = "W10N10,W10N11,W10N12,W11N10,W11N11,W11N12,W12N10,W12N11,W12N12,W13N10";

    for (let i = 0; i < 200; i++) {
      const room = `W${10 + (i % 20)}N${10 + Math.floor(i / 20)}`;
      const ctrlId = `ctrl:5bbcaf${i.toString(16).padStart(18, "0")}`;
      const srcId = `src:5bbcaf${(i + 1000).toString(16).padStart(18, "0")}`;
      const isCold = i >= 160;
      opsWorld[ctrlId] = {
        id: ctrlId,
        kind: "controller",
        room,
        x: 25,
        y: 25,
        spots: 4,
        owned: false,
        taken: i % 10 === 0,
        ...(i % 10 === 0 ? { invaders: true, takenUntil: now - 20000 } : {})
      };
      opsWorld[srcId] = {
        id: srcId,
        kind: "source",
        room,
        x: 15,
        y: 20,
        spots: 3,
        controllerNodeId: ctrlId,
        energyCapacity: 3000
      };
      opsRooms[room] = {
        seen: isCold ? now - COLD_ROOM_TTL - 1000 : now - 1000,
        ...(i % 5 === 0 ? { scout: `deadScout${i}`, tried: now - 5000 } : {}),
        ...(i % 7 === 0 ? { raid: { until: now - 50, hits: 5000, shots: 100, heal: 50, npc: true } } : {}),
        ...(i % 9 === 0 ? { closedUntil: now - 6000 } : {}),
        ...(i % 11 === 0 ? { foeAt: now - FOE_AT_TTL - 5000 } : {})
      };
      roomRanks[room] = {
        alone: 80 + (i % 37) + 0.1234567890123,
        added: 50 + (i % 29) + 0.9876543210987,
        mean: 65 + ((i % 37) + (i % 29)) / 2 + 0.5555555555555,
        at: now - 500,
        ownerSig: longSig
      };
    }
    for (let i = 0; i < 20; i++) {
      opsFoes[`enemy_${i}`] = i < 12 ? now - OPS_FOES_TTL - 1000 : now - 5000;
    }

    g.Memory = { opsWorld, opsRooms, roomRanks, opsFoes };
    g.Game = mkBaseGame(now);

    const beforeTotal = JSON.stringify(g.Memory).length;
    const beforeWorld = JSON.stringify(g.Memory.opsWorld).length;
    const beforeRanks = JSON.stringify(g.Memory.roomRanks).length;
    const beforeRooms = JSON.stringify(g.Memory.opsRooms).length;

    pruneWorldMemory(now);

    const afterJson = JSON.stringify(g.Memory);
    const afterTotal = afterJson.length;
    const afterWorld = JSON.stringify(g.Memory.opsWorld).length;
    const afterRanks = JSON.stringify(g.Memory.roomRanks).length;
    const afterRooms = JSON.stringify(g.Memory.opsRooms).length;

    pruneWorldMemory(now);
    assert.equal(JSON.stringify(g.Memory), afterJson);

    assert.isBelow(afterWorld, beforeWorld * 0.65, `opsWorld ${beforeWorld} -> ${afterWorld}`);
    assert.isBelow(afterRanks, beforeRanks * 0.55, `roomRanks ${beforeRanks} -> ${afterRanks}`);
    assert.isBelow(afterRooms, beforeRooms * 0.75, `opsRooms ${beforeRooms} -> ${afterRooms}`);
    assert.isBelow(afterTotal, beforeTotal * 0.65, `total ${beforeTotal} -> ${afterTotal}`);
  });
});
