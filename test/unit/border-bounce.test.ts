/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runFilling, runHauling, runHubKeeper, runTeller, runTending } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  BOTTOM,
  CARRY,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
  FIND_EXIT_LEFT,
  FIND_EXIT_RIGHT,
  FIND_EXIT_TOP,
  LEFT,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  RIGHT,
  STRUCTURE_CONTAINER,
  STRUCTURE_LINK,
  STRUCTURE_STORAGE,
  TOP
} = constants;

function exitTilesFor(roomName: string, dir: number): any[] {
  const out: any[] = [];
  if (dir === FIND_EXIT_TOP) for (let x = 1; x <= 48; x++) out.push(makePos(x, 0, roomName));
  if (dir === FIND_EXIT_BOTTOM) for (let x = 1; x <= 48; x++) out.push(makePos(x, 49, roomName));
  if (dir === FIND_EXIT_LEFT) for (let y = 1; y <= 48; y++) out.push(makePos(0, y, roomName));
  if (dir === FIND_EXIT_RIGHT) for (let y = 1; y <= 48; y++) out.push(makePos(49, y, roomName));
  return out;
}

function makePos(x: number, y: number, roomName: string): any {
  return {
    x,
    y,
    roomName,
    getRangeTo(other: any): number {
      const p = other.pos ?? other;
      return Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
    },
    isNearTo(other: any): boolean {
      const p = other.pos ?? other;
      return roomName === p.roomName && Math.max(Math.abs(x - p.x), Math.abs(y - p.y)) <= 1;
    },
    getDirectionTo(tx: any, ty?: number): number {
      const ox = typeof tx === "number" ? tx : tx.pos ? tx.pos.x : tx.x;
      const oy = typeof tx === "number" ? ty! : tx.pos ? tx.pos.y : tx.y;
      const dx = Math.sign(ox - x);
      const dy = Math.sign(oy - y);
      if (dx === 0 && dy < 0) return TOP;
      if (dx === 0 && dy > 0) return BOTTOM;
      if (dx < 0 && dy === 0) return LEFT;
      if (dx > 0 && dy === 0) return RIGHT;
      return TOP;
    }
  };
}

function makeStore(energy: number, capacity: number): any {
  return {
    [RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => Math.max(0, capacity - energy),
    getCapacity: () => capacity,
    getUsedCapacity: () => energy
  };
}

function makeCreep(opts: {
  room: string;
  x: number;
  y: number;
  energy?: number;
  capacity?: number;
  moveParts?: number;
  ttl?: number;
  memory?: Record<string, any>;
  intents: string[];
}): any {
  const cap = opts.capacity ?? 200;
  const energy = opts.energy ?? 0;
  const moveParts = opts.moveParts ?? 4;
  const pos = makePos(opts.x, opts.y, opts.room);
  return {
    id: "c1",
    name: "c1",
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl ?? 1000,
    room: {
      name: opts.room,
      find: (dir: number) => exitTilesFor(opts.room, dir),
      lookForAt: () => [],
      getTerrain: () => ({ get: () => 0 })
    },
    pos,
    store: makeStore(energy, cap),
    memory: { job: "haul:spawn:W1N1->spawn:W1N1", ...(opts.memory ?? {}) },
    getActiveBodyparts: (type: string) => (type === MOVE ? moveParts : type === CARRY ? Math.ceil(cap / 50) : 0),
    move(dir: number): number {
      opts.intents.push(`move:${dir}`);
      return OK;
    },
    moveTo(a: any, b?: any): number {
      const tx = typeof a === "number" ? a : a.pos ? a.pos.x : a.x;
      const ty = typeof a === "number" ? b : a.pos ? a.pos.y : a.y;
      const tr = typeof a === "number" ? opts.room : a.pos ? a.pos.roomName : a.roomName ?? opts.room;
      opts.intents.push(`moveTo:${tr}(${tx},${ty})`);
      if (tx === pos.x && ty === pos.y && tr === pos.roomName) return OK;
      return OK;
    },
    withdraw(): number {
      opts.intents.push("withdraw");
      return OK;
    },
    transfer(): number {
      opts.intents.push("transfer");
      return OK;
    },
    pickup(): number {
      opts.intents.push("pickup");
      return OK;
    },
    drop(): number {
      opts.intents.push("drop");
      return OK;
    }
  };
}

function makeHub(opts: {
  x?: number;
  y?: number;
  room?: string;
  linkEnergy?: number;
  linkCap?: number;
  storageEnergy?: number;
  stores?: any[];
  refills?: any[];
}): WorldNode {
  const room = opts.room ?? "W1N1";
  const x = opts.x ?? 25;
  const y = opts.y ?? 25;
  const linkEnergy = opts.linkEnergy ?? 0;
  const linkCap = opts.linkCap ?? 800;
  const storageEnergy = opts.storageEnergy ?? 100000;
  return {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: storageEnergy,
    link: {
      id: "hubLink",
      structureType: STRUCTURE_LINK,
      pos: makePos(x + 1, y, room),
      store: makeStore(linkEnergy, linkCap)
    } as any,
    stores: opts.stores ?? [
      {
        id: "hubStore",
        structureType: STRUCTURE_STORAGE,
        pos: makePos(x, y + 1, room),
        store: makeStore(storageEnergy, 1000000)
      } as any
    ],
    refills: opts.refills ?? []
  };
}

function makeCtrl(room: string, linkEnergy: number, extra: Partial<WorldNode> = {}): WorldNode {
  return {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    link: {
      id: "ctrlLink",
      structureType: STRUCTURE_LINK,
      pos: makePos(25, 11, room),
      store: makeStore(linkEnergy, 800)
    } as any,
    ...extra
  };
}

describe("border bounce prevention", () => {
  const g = global as any;
  let savedGame: any;
  let savedRoomPosition: any;
  let savedKeys: Record<string, any>;

  beforeEach(() => {
    savedGame = g.Game;
    savedRoomPosition = g.RoomPosition;
    savedKeys = {};
    for (const k of Object.keys(constants)) {
      savedKeys[k] = g[k];
      g[k] = constants[k];
    }
    g.RoomPosition = function (x: number, y: number, roomName: string) {
      return makePos(x, y, roomName);
    };
    const routes: Record<string, Record<string, { exit: number; room: string }[]>> = {
      W1N2: {
        W1N1: [{ exit: FIND_EXIT_BOTTOM, room: "W1N1" }],
        W1N3: [{ exit: FIND_EXIT_TOP, room: "W1N3" }]
      },
      W1N1: {
        W1N2: [{ exit: FIND_EXIT_TOP, room: "W1N2" }],
        W1N3: [
          { exit: FIND_EXIT_TOP, room: "W1N2" },
          { exit: FIND_EXIT_TOP, room: "W1N3" }
        ]
      }
    };
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {
        W1N1: { name: "W1N1", find: (dir: number) => exitTilesFor("W1N1", dir) },
        W1N2: { name: "W1N2", find: (dir: number) => exitTilesFor("W1N2", dir) }
      },
      map: {
        findRoute: (from: string, to: string) => routes[from]?.[to] ?? ERR_NO_PATH,
        describeExits: (r: string) =>
          r === "W1N2"
            ? { "1": "W1N3", "5": "W1N1" }
            : r === "W1N1"
            ? { "1": "W1N2" }
            : r === "W1N3"
            ? { "5": "W1N2" }
            : null,
        getRoomTerrain: () => ({ get: () => 0 })
      }
    };
  });

  afterEach(() => {
    g.Game = savedGame;
    g.RoomPosition = savedRoomPosition;
    for (const k of Object.keys(constants)) g[k] = savedKeys[k];
  });

  function assertMovesOffTile(intents: string[], room: string, x: number, y: number): void {
    const moved = intents.filter(i => i.startsWith("move:") || i.startsWith("moveTo:"));
    assert.isAbove(moved.length, 0, `expected a move intent from ${room}(${x},${y}), got ${JSON.stringify(intents)}`);
    assert.notInclude(
      moved,
      `moveTo:${room}(${x},${y})`,
      `moveTo onto the creep's own exit tile ${room}(${x},${y}) produces zero move intent`
    );
  }

  describe("runHubKeeper wrong-room exit crossing", () => {
    it("crosses straight out of W1N2(20,49) in demand mode when hub link is full", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 20, y: 25, linkEnergy: 800 });
      const ctrl = makeCtrl("W1N1", 0);
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N2", 20, 49);
      assert.include(intents, `move:${BOTTOM}`);
    });

    it("crosses straight out of W1N2(20,49) in drain mode when hub link is empty", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 20, y: 25, linkEnergy: 0 });
      const ctrl = makeCtrl("W1N1", 800);
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N2", 20, 49);
      assert.include(intents, `move:${BOTTOM}`);
    });

    it("crosses straight out of W1N2(20,49) when refills need energy", () => {
      const intents: string[] = [];
      const hub = makeHub({
        x: 20,
        y: 25,
        linkEnergy: 0,
        refills: [{ id: "sp1", structureType: "spawn", pos: makePos(20, 25, "W1N1"), store: makeStore(0, 300) }]
      });
      const ctrl = makeCtrl("W1N1", 800);
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N2", 20, 49);
      assert.include(intents, `move:${BOTTOM}`);
    });

    it("crosses via move(BOTTOM) instead of edge-sliding when another tile on the same edge beats current tile", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 48, y: 25, linkEnergy: 0 });
      const ctrl = makeCtrl("W1N1", 800);
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, intents });

      runHubKeeper(hub, ctrl, creep);

      assert.deepEqual(intents, [`move:${BOTTOM}`]);
    });
  });

  describe("moveToward wrong-edge exit preservation", () => {
    it("moves inward toward the TOP exit when standing on the BOTTOM exit heading north to W1N3", () => {
      const intents: string[] = [];
      const northHub = makeHub({ room: "W1N3", x: 20, y: 25 });
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, intents });

      runHubKeeper(northHub, undefined, creep);

      assert.notInclude(intents, `move:${BOTTOM}`);
      assert.isTrue(
        intents.some(i => i.startsWith("moveTo:W1N2(") && i.endsWith(",0)")),
        `expected moveTo north exit in W1N2, got ${JSON.stringify(intents)}`
      );
    });
  });

  describe("runHubKeeper border-standing idle branches", () => {
    it("moves toward hubNode when on W1N1(20,0) and hub link is full in demand mode", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 25, y: 25, linkEnergy: 800 });
      const ctrl = makeCtrl("W1N1", 0);
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
      assert.include(intents, "moveTo:W1N1(25,25)");
    });

    it("moves toward hubNode when on W1N1(20,0) and hub link is empty in drain mode", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 25, y: 25, linkEnergy: 0 });
      const ctrl = makeCtrl("W1N1", 800);
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
      assert.include(intents, "moveTo:W1N1(25,25)");
    });

    it("steps off W1N1(20,0) even when hubNode is within range 2 in demand mode full", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 20, y: 2, linkEnergy: 800 });
      const ctrl = makeCtrl("W1N1", 0);
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
    });

    it("steps off W1N1(20,0) even when hubNode is within range 2 in drain mode empty", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 20, y: 2, linkEnergy: 0 });
      const ctrl = makeCtrl("W1N1", 800);
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, intents });

      runHubKeeper(hub, ctrl, creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
    });

    it("does not emit idle move intents when already parked inside the room", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 25, y: 25, linkEnergy: 800 });
      const ctrl = makeCtrl("W1N1", 0);
      const creep = makeCreep({ room: "W1N1", x: 25, y: 24, intents });

      runHubKeeper(hub, ctrl, creep);

      assert.deepEqual(intents, []);
    });
  });

  describe("runFilling border-standing idle branches", () => {
    it("steps off W1N1(20,0) when retiring empty", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 25, y: 25 });
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, energy: 0, ttl: 2, intents });

      runFilling(hub, [], new Set(), creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
    });

    it("steps off W1N1(20,0) when full with no needy refills and no sacs", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 25, y: 25, refills: [] });
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, energy: 200, capacity: 200, intents });

      runFilling(hub, [], new Set(), creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
    });
  });

  describe("runHauling border-standing and exit-crossing branches", () => {
    it("crosses out of W1N2(20,49) toward W1N1 spawn when empty", () => {
      const intents: string[] = [];
      const from = makeHub({ room: "W1N1", x: 20, y: 25 });
      const to = makeHub({ room: "W1N2", x: 25, y: 25 });
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, energy: 0, intents });

      runHauling(from, to, creep);

      assertMovesOffTile(intents, "W1N2", 20, 49);
      assert.include(intents, `move:${BOTTOM}`);
    });

    it("steps off W1N1(20,0) when waiting with a full linkFed controller container within range 2 of spawn", () => {
      const intents: string[] = [];
      const from = makeHub({ room: "W1N1", x: 20, y: 2 });
      const to = makeCtrl("W1N1", 800, {
        linkFed: true,
        stores: [
          {
            id: "ctrlCont",
            structureType: STRUCTURE_CONTAINER,
            pos: makePos(25, 10, "W1N1"),
            store: makeStore(2000, 2000)
          } as any
        ]
      });
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, energy: 0, capacity: 200, intents });

      runHauling(from, to, creep);

      assertMovesOffTile(intents, "W1N1", 20, 0);
    });

    it("steps off W1N1(20,0) when retiring after completing a delivery", () => {
      const intents: string[] = [];
      const from = makeHub({ room: "W1N2", x: 25, y: 25 });
      const to = makeHub({
        room: "W1N1",
        x: 20,
        y: 1,
        refills: [],
        stores: [
          {
            id: "st1",
            structureType: STRUCTURE_STORAGE,
            pos: makePos(20, 1, "W1N1"),
            store: makeStore(0, 100000)
          } as any
        ]
      });
      const creep = makeCreep({
        room: "W1N1",
        x: 20,
        y: 0,
        energy: 100,
        capacity: 200,
        ttl: 5,
        memory: { d: true },
        intents
      });

      runHauling(from, to, creep, 20, 40);

      assert.include(intents, "transfer");
      assertMovesOffTile(intents, "W1N1", 20, 0);
    });
  });

  describe("runTending and runTeller", () => {
    it("moves a tender in another room toward the lab node instead of staying idle", () => {
      const intents: string[] = [];
      const node: any = {
        id: "lab:W1N1",
        room: "W1N1",
        x: 25,
        y: 25,
        terminal: { id: "term" },
        labs: [],
        posts: [],
        labPlan: { orders: [], reactions: [] }
      };
      const creep = makeCreep({ room: "W1N2", x: 20, y: 49, intents });

      runTending(node, creep, [creep]);

      assertMovesOffTile(intents, "W1N2", 20, 49);
      assert.include(intents, `move:${BOTTOM}`);
    });

    it("steps a tender off W1N1(20,0) when idle with no order", () => {
      const intents: string[] = [];
      const node: any = {
        id: "lab:W1N1",
        room: "W1N1",
        x: 25,
        y: 25,
        terminal: { id: "term" },
        labs: [],
        posts: [],
        labPlan: { orders: [], reactions: [] }
      };
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, intents });

      runTending(node, creep, [creep]);

      assertMovesOffTile(intents, "W1N1", 20, 0);
    });

    it("never issues a move intent for a stationary MOVE=0 teller", () => {
      const intents: string[] = [];
      const hub = makeHub({ x: 20, y: 2, linkEnergy: 800 });
      const ctrl = makeCtrl("W1N1", 0);
      const creep = makeCreep({ room: "W1N1", x: 20, y: 0, moveParts: 0, intents });

      runTeller(hub, ctrl, creep);

      assert.deepEqual(intents, []);
    });
  });
});
