/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";
import { nextExitsToward } from "../../src/ops/defs/move";
import { limitRooms } from "../../src/ops/paths";

const constants = require("@screeps/common/lib/constants");

type RoomGraph = Record<string, Partial<Record<number, string>>>;

function makeExits(neighbors: RoomGraph) {
  return (room: string): Record<string, string> => {
    const raw = neighbors[room] ?? {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v) out[k] = v;
    }
    return out;
  };
}

function graphFindRoute(graph: RoomGraph) {
  return (
    fromRoom: string,
    toRoom: string,
    opts?: { routeCallback?: (roomName: string, fromRoomName: string) => number }
  ): { exit: ExitConstant; room: string }[] | typeof ERR_NO_PATH => {
    if (fromRoom === toRoom) return [];
    const cb = opts?.routeCallback ?? (() => 1);
    const seen = new Set<string>([fromRoom]);
    const queue: { room: string; path: { exit: ExitConstant; room: string }[] }[] = [{ room: fromRoom, path: [] }];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const exits = graph[cur.room] ?? {};
      for (const [dirKey, next] of Object.entries(exits)) {
        if (!next || seen.has(next)) continue;
        if (cb(next, cur.room) === Infinity) continue;
        const step = { exit: Number(dirKey) as ExitConstant, room: next };
        const path = [...cur.path, step];
        if (next === toRoom) return path;
        seen.add(next);
        queue.push({ room: next, path });
      }
    }
    return constants.ERR_NO_PATH;
  };
}

function mkRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl?: { id: string; x: number; y: number; my?: boolean; owner?: string };
    sources?: { id: string; x: number; y: number }[];
    structures?: any[];
  } = {}
): any {
  const pos = (x: number, y: number) => ({
    x,
    y,
    roomName: name,
    inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
    getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy))
  });
  const mkStore = (energy: number, free: number) => ({
    energy,
    energyCapacity: energy + free,
    [constants.RESOURCE_ENERGY]: energy,
    getUsedCapacity: (r?: string) => (r === undefined || r === "energy" ? energy : 0),
    getFreeCapacity: () => free
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0),
        my: true,
        isActive: () => true
      }
    : undefined;
  const ctrlObj = opts.ctrl
    ? {
        id: opts.ctrl.id,
        my: opts.ctrl.my ?? opts.owned ?? false,
        owner: opts.ctrl.owner ? { username: opts.ctrl.owner } : opts.owned ? { username: "me" } : undefined,
        level: opts.owned ? ((opts.budget ?? 800) >= 650 ? 4 : 2) : 0,
        progress: 0,
        progressTotal: 1000,
        pos: pos(opts.ctrl.x, opts.ctrl.y)
      }
    : undefined;
  const srcObjs = (opts.sources ?? []).map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const allStructures = [
    ...(spawnObj ? [spawnObj] : []),
    ...(opts.structures ?? []).map(s => ({ ...s, pos: s.pos ?? pos(s.x ?? 25, s.y ?? 25) }))
  ];
  const findMap: Record<number, any[]> = {
    [constants.FIND_SOURCES]: srcObjs,
    [constants.FIND_MY_SPAWNS]: spawnObj ? [spawnObj] : [],
    [constants.FIND_MY_STRUCTURES]: spawnObj ? [spawnObj] : [],
    [constants.FIND_STRUCTURES]: allStructures,
    [constants.FIND_DROPPED_RESOURCES]: [],
    [constants.FIND_MY_CONSTRUCTION_SITES]: [],
    [constants.FIND_HOSTILE_CREEPS]: [],
    [constants.FIND_MINERALS]: [],
    [constants.FIND_MY_CREEPS]: [],
    [constants.FIND_TOMBSTONES]: []
  };
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 800,
    energyCapacityAvailable: opts.budget ?? 800,
    storage: undefined,
    terminal: undefined,
    getEventLog: () => [],
    lookForAt: () => [],
    find: (type: number) => findMap[type] ?? []
  };
}

class FakePos {
  public constructor(
    public readonly x: number,
    public readonly y: number,
    public readonly roomName: string
  ) {}
}

describe("Re-scout closed rooms & claimer actual-walk selection", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const savedKeys = [...Object.keys(constants), "Game", "Memory", "RoomPosition"];

  before(() => {
    for (const k of savedKeys) saved[k] = g[k];
    Object.assign(g, constants);
    g.RoomPosition = FakePos;
    limitRooms([], {}, []);
  });

  after(() => {
    limitRooms([], {}, []);
    for (const k of savedKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  afterEach(() => {
    limitRooms([], {}, []);
  });

  function installWorld(opts: {
    time: number;
    gclLevel?: number;
    rooms: Record<string, any>;
    neighbors: RoomGraph;
    memory: Record<string, any>;
    swampRooms?: Set<string>;
    customTerrain?: Record<string, (x: number, y: number) => number>;
    roomStatus?: (room: string) => { status: string; timestamp?: number | null };
  }): void {
    const spawns: Record<string, any> = {};
    for (const r of Object.values(opts.rooms)) {
      for (const s of r.find(constants.FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    const terrainFor = (room: string) => ({
      get: (x: number, y: number): number => {
        const custom = opts.customTerrain?.[room];
        if (custom) return custom(x, y);
        const exits = opts.neighbors[room] ?? {};
        if (x === 0) return exits[constants.FIND_EXIT_LEFT] && y >= 20 && y <= 30 ? 0 : 1;
        if (x === 49) return exits[constants.FIND_EXIT_RIGHT] && y >= 20 && y <= 30 ? 0 : 1;
        if (y === 0) return exits[constants.FIND_EXIT_TOP] && x >= 20 && x <= 30 ? 0 : 1;
        if (y === 49) return exits[constants.FIND_EXIT_BOTTOM] && x >= 20 && x <= 30 ? 0 : 1;
        return opts.swampRooms?.has(room) ? 2 : 0;
      }
    });
    g.Memory = opts.memory;
    g.Game = {
      time: opts.time,
      rooms: opts.rooms,
      creeps: {},
      spawns,
      gcl: { level: opts.gclLevel ?? 2, progress: 0, progressTotal: 1000 },
      shard: { name: "shard0" },
      market: { orders: {}, credits: 0, getAllOrders: () => [], getHistory: () => [] },
      map: {
        describeExits: makeExits(opts.neighbors),
        findRoute: graphFindRoute(opts.neighbors),
        getRoomStatus: opts.roomStatus ?? (() => ({ status: "normal" })),
        getRoomTerrain: terrainFor,
        getRoomLinearDistance: () => 4
      }
    };
  }

  describe("1. Re-scout closed rooms", () => {
    it("caps long stronghold EFFECT_COLLAPSE_TIMER (> 20,000) so cleared strongholds are re-scouted after 20,000t", () => {
      const HOME = "W31N31";
      const SH = "W32N31";
      const neighbors: RoomGraph = {
        [HOME]: { [constants.FIND_EXIT_LEFT]: SH },
        [SH]: { [constants.FIND_EXIT_RIGHT]: HOME }
      };
      const memory: Record<string, any> = {};
      const home = mkRoom(HOME, {
        owned: true,
        spawn: { x: 25, y: 25, name: "Sp31" },
        ctrl: { id: "c_31", x: 25, y: 10 },
        sources: [{ id: "s_31", x: 15, y: 25 }]
      });
      const shRoom = mkRoom(SH, {
        ctrl: { id: "c_sh31", x: 25, y: 10, owner: "Invader" },
        sources: [{ id: "s_sh31", x: 25, y: 25 }],
        structures: [
          {
            structureType: constants.STRUCTURE_INVADER_CORE,
            level: 3,
            hits: 100000,
            effects: [{ effect: constants.EFFECT_COLLAPSE_TIMER, ticksRemaining: 75000 }]
          }
        ]
      });

      installWorld({ time: 1000, rooms: { [HOME]: home, [SH]: shRoom }, neighbors, memory });
      buildNodeGraph(home);
      assert.equal(memory.opsRooms?.[SH]?.closedUntil, 21000);

      installWorld({ time: 20999, rooms: { [HOME]: home }, neighbors, memory });
      assert.notInclude(buildNodeGraph(home).unseen, SH);

      installWorld({ time: 21000, rooms: { [HOME]: home }, neighbors, memory });
      assert.include(buildNodeGraph(home).unseen, SH);
    });

    it("clamps legacy 1e9 closedUntil entries already in Memory.opsRooms so they reopen after 20,000t", () => {
      const HOME = "W31N33";
      const OLD = "W32N33";
      const neighbors: RoomGraph = {
        [HOME]: { [constants.FIND_EXIT_LEFT]: OLD },
        [OLD]: { [constants.FIND_EXIT_RIGHT]: HOME }
      };
      const home = mkRoom(HOME, {
        owned: true,
        spawn: { x: 25, y: 25, name: "Sp33" },
        ctrl: { id: "c_33", x: 25, y: 10 },
        sources: [{ id: "s_33", x: 15, y: 25 }]
      });
      const memory: Record<string, any> = {
        opsRooms: {
          [OLD]: { seen: 1000, closedUntil: 1000001000 }
        },
        opsWorld: {}
      };

      installWorld({ time: 15000, rooms: { [HOME]: home }, neighbors, memory });
      assert.notInclude(buildNodeGraph(home).unseen, OLD);

      installWorld({ time: 21000, rooms: { [HOME]: home }, neighbors, memory });
      assert.include(buildNodeGraph(home).unseen, OLD);
    });

    it("refreshes scoutReach when a closed/novice map room opens to normal without any limitKey change", () => {
      const HOME = "W31N35";
      const NOVICE = "W32N35";
      const neighbors: RoomGraph = {
        [HOME]: { [constants.FIND_EXIT_LEFT]: NOVICE },
        [NOVICE]: { [constants.FIND_EXIT_RIGHT]: HOME }
      };
      const home = mkRoom(HOME, {
        owned: true,
        spawn: { x: 25, y: 25, name: "Sp35" },
        ctrl: { id: "c_35", x: 25, y: 10 },
        sources: [{ id: "s_35", x: 15, y: 25 }]
      });
      const memory: Record<string, any> = { opsRooms: {}, opsWorld: {} };
      let noviceOpen = false;
      const roomStatus = (room: string) => ({ status: room === NOVICE && !noviceOpen ? "novice" : "normal" });

      installWorld({ time: 1000, rooms: { [HOME]: home }, neighbors, memory, roomStatus });
      assert.notInclude(buildNodeGraph(home).unseen, NOVICE);

      noviceOpen = true;
      installWorld({ time: 6000, rooms: { [HOME]: home }, neighbors, memory, roomStatus });
      assert.include(buildNodeGraph(home).unseen, NOVICE);
    });
  });

  describe("2. Claimer path: only pick rooms the claimer will really walk to in time", () => {
    it("does not pick a target across keeper rooms when moveToward's actual non-keeper detour exceeds 600t", () => {
      // W4N41 (home) --[W3N41, W2N41 keepers, ~146t along y=25]--> W1N41 (target),
      // while open detour W4N41 -> W4N42 -> W3N42 -> W2N42 -> W1N42 -> W1N41 has 4 swamp rooms (718t > 600t).
      const HOME = "W4N41";
      const SK1 = "W3N41";
      const SK2 = "W2N41";
      const TARGET = "W1N41";
      const D1 = "W4N42";
      const D2 = "W3N42";
      const D3 = "W2N42";
      const D4 = "W1N42";
      const neighbors: RoomGraph = {
        [HOME]: { [constants.FIND_EXIT_RIGHT]: SK1, [constants.FIND_EXIT_TOP]: D1 },
        [SK1]: { [constants.FIND_EXIT_LEFT]: HOME, [constants.FIND_EXIT_RIGHT]: SK2 },
        [SK2]: { [constants.FIND_EXIT_LEFT]: SK1, [constants.FIND_EXIT_RIGHT]: TARGET },
        [TARGET]: { [constants.FIND_EXIT_LEFT]: SK2, [constants.FIND_EXIT_TOP]: D4 },
        [D1]: { [constants.FIND_EXIT_BOTTOM]: HOME, [constants.FIND_EXIT_RIGHT]: D2 },
        [D2]: { [constants.FIND_EXIT_LEFT]: D1, [constants.FIND_EXIT_RIGHT]: D3 },
        [D3]: { [constants.FIND_EXIT_LEFT]: D2, [constants.FIND_EXIT_RIGHT]: D4 },
        [D4]: { [constants.FIND_EXIT_LEFT]: D3, [constants.FIND_EXIT_BOTTOM]: TARGET }
      };
      const home = mkRoom(HOME, {
        owned: true,
        budget: 800,
        spawn: { x: 25, y: 25, name: "Sp41" },
        ctrl: { id: "c_h41", x: 25, y: 10 },
        sources: [{ id: "s_h41", x: 15, y: 25 }]
      });
      const memory: Record<string, any> = {
        opsRooms: {
          [HOME]: { seen: 1000 },
          [SK1]: { seen: 1000, guards: [{ x: 25, y: 40 }] },
          [SK2]: { seen: 1000, guards: [{ x: 25, y: 40 }] },
          [TARGET]: { seen: 1000 },
          [D1]: { seen: 1000 },
          [D2]: { seen: 1000 },
          [D3]: { seen: 1000 },
          [D4]: { seen: 1000 }
        },
        opsWorld: {
          "ctrl:c_t41": { kind: "controller", room: TARGET, x: 25, y: 25, spots: 8, owned: false, taken: false },
          "src:s_t41a": { kind: "source", room: TARGET, x: 15, y: 25, spots: 6, energyCapacity: 3000 },
          "src:s_t41b": { kind: "source", room: TARGET, x: 35, y: 25, spots: 6, energyCapacity: 3000 }
        }
      };

      installWorld({
        time: 1000,
        gclLevel: 2,
        rooms: { [HOME]: home },
        neighbors,
        memory,
        swampRooms: new Set([D1, D2, D3, D4])
      });
      const graph = buildNodeGraph(home);
      assert.deepEqual(nextExitsToward(HOME, TARGET, false), [constants.FIND_EXIT_TOP]);
      assert.isUndefined(graph.colony);
    });

    it("prices and wires the real non-keeper detour (< 600t) rather than the keeper shortcut when choosing sponsors", () => {
      // DETOUR_HOME (W4N43) has a 2-hop keeper shortcut (97t) and a 4-hop plain detour (137t < 600t) to TARGET (W2N43).
      // DIRECT_HOME (W0N43) has a 2-hop open plain route (97t) to TARGET (W2N43).
      // DIRECT_HOME must win sponsorship; and when DETOUR_HOME is alone, its wired edge must reflect the 137t detour.
      const DETOUR_HOME = "W4N43";
      const SK = "W3N43";
      const TARGET = "W2N43";
      const OPEN_MID = "W1N43";
      const DIRECT_HOME = "W0N43";
      const N1 = "W4N44";
      const N2 = "W3N44";
      const N3 = "W2N44";
      const neighbors: RoomGraph = {
        [DETOUR_HOME]: { [constants.FIND_EXIT_RIGHT]: SK, [constants.FIND_EXIT_TOP]: N1 },
        [SK]: { [constants.FIND_EXIT_LEFT]: DETOUR_HOME, [constants.FIND_EXIT_RIGHT]: TARGET },
        [TARGET]: {
          [constants.FIND_EXIT_LEFT]: SK,
          [constants.FIND_EXIT_TOP]: N3,
          [constants.FIND_EXIT_RIGHT]: OPEN_MID
        },
        [OPEN_MID]: { [constants.FIND_EXIT_LEFT]: TARGET, [constants.FIND_EXIT_RIGHT]: DIRECT_HOME },
        [DIRECT_HOME]: { [constants.FIND_EXIT_LEFT]: OPEN_MID },
        [N1]: { [constants.FIND_EXIT_BOTTOM]: DETOUR_HOME, [constants.FIND_EXIT_RIGHT]: N2 },
        [N2]: { [constants.FIND_EXIT_LEFT]: N1, [constants.FIND_EXIT_RIGHT]: N3 },
        [N3]: { [constants.FIND_EXIT_LEFT]: N2, [constants.FIND_EXIT_BOTTOM]: TARGET }
      };
      const detourHome = mkRoom(DETOUR_HOME, {
        owned: true,
        budget: 800,
        spawn: { x: 25, y: 25, name: "SpDetour" },
        ctrl: { id: "c_dh43", x: 25, y: 10 },
        sources: [{ id: "s_dh43", x: 15, y: 25 }]
      });
      const directHome = mkRoom(DIRECT_HOME, {
        owned: true,
        budget: 800,
        spawn: { x: 25, y: 25, name: "SpDirect" },
        ctrl: { id: "c_oh43", x: 25, y: 10 },
        sources: [{ id: "s_oh43", x: 15, y: 25 }]
      });
      const baseMemory = () => ({
        opsRooms: {
          [DETOUR_HOME]: { seen: 1000 },
          [SK]: { seen: 1000, guards: [{ x: 25, y: 40 }] },
          [TARGET]: { seen: 1000 },
          [OPEN_MID]: { seen: 1000 },
          [DIRECT_HOME]: { seen: 1000 },
          [N1]: { seen: 1000 },
          [N2]: { seen: 1000 },
          [N3]: { seen: 1000 }
        },
        opsWorld: {
          "ctrl:c_t43": { kind: "controller", room: TARGET, x: 25, y: 25, spots: 8, owned: false, taken: false },
          "src:s_t43a": { kind: "source", room: TARGET, x: 15, y: 25, spots: 6, energyCapacity: 3000 },
          "src:s_t43b": { kind: "source", room: TARGET, x: 35, y: 25, spots: 6, energyCapacity: 3000 }
        }
      });

      installWorld({
        time: 2000,
        gclLevel: 3,
        rooms: { [DETOUR_HOME]: detourHome, [DIRECT_HOME]: directHome },
        neighbors,
        memory: baseMemory()
      });
      const detourG = buildNodeGraph(detourHome);
      const directG = buildNodeGraph(directHome);
      assert.isUndefined(detourG.colony, "detour home must not beat direct home via a fake keeper shortcut");
      assert.equal(directG.colony?.room, TARGET);

      installWorld({
        time: 2001,
        gclLevel: 2,
        rooms: { [DETOUR_HOME]: detourHome },
        neighbors,
        memory: baseMemory()
      });
      const soloG = buildNodeGraph(detourHome);
      assert.equal(soloG.colony?.room, TARGET);
      const wiredDist = soloG.spawnNode?.edges["ctrl:c_t43"]?.dist ?? 0;
      assert.equal(wiredDist, 137, "wired dist must reflect the 137t 4-hop detour around SK, not 97t 2-hop SK shortcut");
      assert.isBelow(wiredDist, constants.CREEP_CLAIM_LIFE_TIME);
    });

    it("does not pick a target when moveToward's min-hop route goes through >600t swamps or a split-wall room even if a longer plain bypass exists", () => {
      // W3N45 -> W2N45 -> W1N45 -> W0N45 is 3 hops (chosen by nextExitsToward),
      // while W3N45 -> W3N46 -> W2N46 -> W1N46 -> W0N46 -> W0N45 is 5 hops on plains.
      const HOME = "W3N45";
      const M1 = "W2N45";
      const M2 = "W1N45";
      const TARGET = "W0N45";
      const P1 = "W3N46";
      const P2 = "W2N46";
      const P3 = "W1N46";
      const P4 = "W0N46";
      const neighbors: RoomGraph = {
        [HOME]: { [constants.FIND_EXIT_RIGHT]: M1, [constants.FIND_EXIT_TOP]: P1 },
        [M1]: { [constants.FIND_EXIT_LEFT]: HOME, [constants.FIND_EXIT_RIGHT]: M2 },
        [M2]: { [constants.FIND_EXIT_LEFT]: M1, [constants.FIND_EXIT_RIGHT]: TARGET },
        [TARGET]: { [constants.FIND_EXIT_LEFT]: M2, [constants.FIND_EXIT_TOP]: P4 },
        [P1]: { [constants.FIND_EXIT_BOTTOM]: HOME, [constants.FIND_EXIT_RIGHT]: P2 },
        [P2]: { [constants.FIND_EXIT_LEFT]: P1, [constants.FIND_EXIT_RIGHT]: P3 },
        [P3]: { [constants.FIND_EXIT_LEFT]: P2, [constants.FIND_EXIT_RIGHT]: P4 },
        [P4]: { [constants.FIND_EXIT_LEFT]: P3, [constants.FIND_EXIT_BOTTOM]: TARGET }
      };
      const home = mkRoom(HOME, {
        owned: true,
        budget: 800,
        spawn: { x: 4, y: 25, name: "Sp45" },
        ctrl: { id: "c_h45", x: 25, y: 10 },
        sources: [{ id: "s_h45", x: 15, y: 25 }]
      });
      const mkMem = () => ({
        opsRooms: {
          [HOME]: { seen: 3000 },
          [M1]: { seen: 3000 },
          [M2]: { seen: 3000 },
          [TARGET]: { seen: 3000 },
          [P1]: { seen: 3000 },
          [P2]: { seen: 3000 },
          [P3]: { seen: 3000 },
          [P4]: { seen: 3000 }
        },
        opsWorld: {
          "ctrl:c_t45": { kind: "controller", room: TARGET, x: 45, y: 25, spots: 8, owned: false, taken: false },
          "src:s_t45": { kind: "source", room: TARGET, x: 25, y: 25, spots: 6, energyCapacity: 3000 }
        }
      });

      // 1) Swamp trap on the 3-hop min-hop route (M1 + M2 + TARGET swamps > 600t)
      installWorld({
        time: 3000,
        gclLevel: 2,
        rooms: { [HOME]: home },
        neighbors,
        memory: mkMem(),
        swampRooms: new Set([M1, M2, TARGET])
      });
      assert.isUndefined(buildNodeGraph(home).colony, "must reject when actual 3-hop swamp route exceeds 600t");

      // 2) Split-room rock wall dividing M2 vertically at x=25 so M1->M2 cannot reach M2->TARGET
      installWorld({
        time: 3001,
        gclLevel: 2,
        rooms: { [HOME]: home },
        neighbors,
        memory: mkMem(),
        customTerrain: {
          [M2]: (x: number, y: number) => {
            if (y === 0 || y === 49) return 1;
            if (x === 0 || x === 49) return y >= 20 && y <= 30 ? 0 : 1;
            return x === 25 ? 1 : 0;
          }
        }
      });
      assert.isUndefined(buildNodeGraph(home).colony, "must reject when min-hop room M2 is split by an internal wall");
    });

    it("requires range 1 to the controller, blocks raided routes (wayRaided), and skips non-normal map status rooms", () => {
      const scenario = (row: number, midExtra: Record<string, any> = {}) => {
        const HOME = `W2N${row}`;
        const MID = `W1N${row}`;
        const TARGET = `W0N${row}`;
        const neighbors: RoomGraph = {
          [HOME]: { [constants.FIND_EXIT_RIGHT]: MID },
          [MID]: { [constants.FIND_EXIT_LEFT]: HOME, [constants.FIND_EXIT_RIGHT]: TARGET },
          [TARGET]: { [constants.FIND_EXIT_LEFT]: MID }
        };
        const home = mkRoom(HOME, {
          owned: true,
          budget: 800,
          spawn: { x: 25, y: 25, name: `Sp${row}` },
          ctrl: { id: `c_h${row}`, x: 25, y: 10 },
          sources: [{ id: `s_h${row}`, x: 15, y: 25 }]
        });
        const memory = {
          opsRooms: {
            [HOME]: { seen: 4000 },
            [MID]: { seen: 4000, ...midExtra },
            [TARGET]: { seen: 4000 }
          },
          opsWorld: {
            [`ctrl:c_t${row}`]: { kind: "controller", room: TARGET, x: 25, y: 25, spots: 1, owned: false, taken: false },
            [`src:s_t${row}`]: { kind: "source", room: TARGET, x: 15, y: 25, spots: 6, energyCapacity: 3000 }
          }
        };
        return { HOME, MID, TARGET, neighbors, home, memory };
      };

      const s48 = scenario(48);
      installWorld({
        time: 4000,
        gclLevel: 2,
        rooms: { [s48.HOME]: s48.home },
        neighbors: s48.neighbors,
        memory: s48.memory,
        customTerrain: {
          [s48.TARGET]: (x: number, y: number) => {
            if (y === 0 || y === 49 || x === 49) return 1;
            if (x === 0) return y >= 20 && y <= 30 ? 0 : 1;
            const d = Math.max(Math.abs(x - 25), Math.abs(y - 25));
            return d === 2 ? 1 : 0;
          }
        }
      });
      assert.isUndefined(buildNodeGraph(s48.home).colony, "must not pick controller unreachable at range 1");

      const s49 = scenario(49, { raid: { until: 4500, hits: 600, shots: 20, heal: 12, npc: true } });
      installWorld({
        time: 4001,
        gclLevel: 2,
        rooms: { [s49.HOME]: s49.home },
        neighbors: s49.neighbors,
        memory: s49.memory
      });
      assert.isUndefined(buildNodeGraph(s49.home).colony, "must not pick target while wayRaided holds the claimer back");

      const s50 = scenario(50);
      installWorld({
        time: 4002,
        gclLevel: 2,
        rooms: { [s50.HOME]: s50.home },
        neighbors: s50.neighbors,
        memory: s50.memory,
        roomStatus: room => ({ status: room === s50.MID ? "respawn" : "normal" })
      });
      assert.isUndefined(buildNodeGraph(s50.home).colony, "must not pick target behind a respawn/novice room");

      const s51 = scenario(51);
      const perimeterWalls: any[] = [];
      for (let x = 22; x <= 28; x++) {
        for (let y = 22; y <= 28; y++) {
          if (Math.max(Math.abs(x - 25), Math.abs(y - 25)) === 3) {
            perimeterWalls.push({
              id: `pw_${x}_${y}`,
              structureType: constants.STRUCTURE_WALL,
              pos: new (global as any).RoomPosition(x, y, s51.TARGET),
              hits: 100000
            });
          }
        }
      }
      const target51 = mkRoom(s51.TARGET, {
        owned: false,
        ctrl: { id: "c_t51", x: 25, y: 25 },
        sources: [{ id: "s_t51", x: 15, y: 25 }],
        structures: perimeterWalls
      });
      installWorld({
        time: 4003,
        gclLevel: 2,
        rooms: { [s51.HOME]: s51.home, [s51.TARGET]: target51 },
        neighbors: s51.neighbors,
        memory: s51.memory
      });
      assert.isUndefined(
        buildNodeGraph(s51.home).colony,
        "must not pick controller sealed behind an outer perimeter constructedWall box while visible"
      );
      installWorld({
        time: 4004,
        gclLevel: 2,
        rooms: { [s51.HOME]: s51.home },
        neighbors: s51.neighbors,
        memory: (global as any).Memory
      });
      assert.isUndefined(
        buildNodeGraph(s51.home).colony,
        "must stay barred from outer-perimeter-walled controller after target leaves Game.rooms visibility"
      );
    });
  });
});
