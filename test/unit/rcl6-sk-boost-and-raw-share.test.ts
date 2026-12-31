/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { hunterBody } from "../../src/sizing";

const GLOBALS: Record<string, any> = {
  ...C,
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  LAB_BOOST_MINERAL: 30,
  LAB_BOOST_ENERGY: 20
};

let buildRoomMineralState: any;
let runMineralSharing: any;
let huntBoostNeeds: any;

function loadModules() {
  if (!buildRoomMineralState) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const main = require("../../src/ops/main");
    buildRoomMineralState = main.buildRoomMineralState;
    runMineralSharing = main.runMineralSharing;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    huntBoostNeeds = require("../../src/ops/nodes").huntBoostNeeds;
  }
}

function makeStore(contents: Record<string, number>) {
  return {
    ...contents,
    getFreeCapacity: () => 50000,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : Object.values(contents).reduce((s, n) => s + n, 0))
  };
}

function makeRoomObj(
  name: string,
  opts: {
    budget: number;
    terminal?: Record<string, number>;
    storage?: Record<string, number>;
    labs?: { x: number; y: number; store?: Record<string, number> }[];
  }
) {
  const structures: any[] = [];
  const term = opts.terminal
    ? {
        id: `term-${name}`,
        structureType: "terminal",
        pos: { x: 34, y: 29, roomName: name },
        store: makeStore(opts.terminal),
        cooldown: 0,
        isActive: () => true,
        send: () => 0
      }
    : undefined;
  if (term) structures.push(term);
  const storage = opts.storage
    ? {
        id: `stor-${name}`,
        structureType: "storage",
        pos: { x: 25, y: 23, roomName: name },
        store: makeStore(opts.storage),
        isActive: () => true
      }
    : undefined;
  if (storage) structures.push(storage);
  const labs = (opts.labs ?? []).map((l, i) => ({
    id: `lab-${name}-${i}`,
    structureType: "lab",
    pos: { x: l.x, y: l.y, roomName: name },
    store: makeStore(l.store ?? {}),
    mineralType: Object.keys(l.store ?? {}).find(k => k !== "energy"),
    isActive: () => true
  }));
  structures.push(...labs);

  const terrain = { get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) };
  const room: any = {
    name,
    energyCapacityAvailable: opts.budget,
    storage,
    terminal: term,
    controller: { my: true, level: opts.budget >= 5600 ? 7 : 6, pos: { x: 25, y: 10, roomName: name } },
    find: (type: number) => {
      if (type === C.FIND_STRUCTURES || type === C.FIND_MY_STRUCTURES) return structures;
      return [];
    },
    getTerrain: () => terrain
  };
  return { room, term, storage, labs, terrain };
}

function makeHome(
  name: string,
  rcl: number,
  opts: {
    term: Record<string, number>;
    storage?: Record<string, number>;
    labs?: number;
    ops?: any[];
    sent?: { res: string; amount: number; to: string }[];
  }
) {
  const labCoords: [number, number][] = [
    [33, 27],
    [34, 27],
    [33, 29]
  ];
  const labSpecs = labCoords.slice(0, opts.labs ?? 0).map(([x, y]) => ({ x, y, store: {} }));
  const budget = rcl >= 7 ? 5600 : 2300;
  const built = makeRoomObj(name, {
    budget,
    terminal: opts.term,
    storage: opts.storage ?? { energy: 50000 },
    labs: labSpecs
  });
  if (built.term && opts.sent) {
    built.term.send = (res: string, amount: number, to: string) => {
      opts.sent!.push({ res, amount, to });
      return 0;
    };
  }
  const terminalNode = built.term
    ? { id: `terminal:${name}`, room: name, x: 34, y: 29, terminal: built.term }
    : undefined;
  const graph: any = {
    roomName: name,
    rooms: { [name]: { rcl, creeps: [] } },
    nodes: terminalNode ? { [terminalNode.id]: terminalNode } : {},
    terminalNode,
    spawnNode: {
      id: `spawn:${name}`,
      room: name,
      stores: built.storage ? [built.storage] : []
    },
    labNode: built.labs.length > 0 ? { id: `labs:${name}`, room: name, labs: built.labs } : undefined
  };
  return { home: { graph, plan: { ops: opts.ops ?? [] } } as any, room: built.room, terrain: built.terrain };
}

describe("RCL6-SK-BOOST Phase 1 & raw-reactant terminal sharing", () => {
  const saved: Record<string, any> = {};
  let terrains: Record<string, any> = {};

  beforeEach(() => {
    for (const k of [...Object.keys(GLOBALS), "Game", "Memory", "Creep", "RawMemory"]) saved[k] = (global as any)[k];
    Object.assign(global as any, GLOBALS);
    if (!(global as any).Creep) {
      (global as any).Creep = class {
        public moveTo() {
          return 0;
        }
        public move() {
          return 0;
        }
      };
    }
    if (!(global as any).RawMemory) (global as any).RawMemory = { get: () => "{}" };
    terrains = {};
    (global as any).Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        getRoomTerrain: (rn: string) => terrains[rn] ?? { get: () => 0 },
        getRoomLinearDistance: (a: string, b: string) => {
          const p = (r: string) => {
            const m = /^W(\d+)N(\d+)$/.exec(r)!;
            return [Number(m[1]), Number(m[2])];
          };
          const [ax, ay] = p(a);
          const [bx, by] = p(b);
          return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
        }
      },
      market: {
        calcTransactionCost: (amount: number, from: string, to: string) => {
          const d = (global as any).Game.map.getRoomLinearDistance(from, to);
          return Math.ceil(amount * (1 - Math.exp(-d / 30)));
        }
      }
    };
    (global as any).Memory = { opsRooms: {}, opsWorld: {} };
    loadModules();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (global as any)[k];
      else (global as any)[k] = v;
    }
  });

  function installHomes(...items: ReturnType<typeof makeHome>[]) {
    for (const it of items) {
      (global as any).Game.rooms[it.room.name] = it.room;
      terrains[it.room.name] = it.terrain;
    }
  }

  function addSkIntel(skRoom: string, sources = 3) {
    (global as any).Memory.opsRooms[skRoom] = {
      seen: 100,
      guards: Array.from({ length: sources }, (_, i) => ({ x: 10 + i * 5, y: 10 }))
    };
    for (let i = 0; i < sources; i++) {
      (global as any).Memory.opsWorld[`src-${skRoom}-${i}`] = {
        id: `src-${skRoom}-${i}`,
        kind: "source",
        room: skRoom,
        x: 10 + i * 5,
        y: 10,
        energyCapacity: 4000
      };
    }
  }

  it("requests UH from donor terminal for RCL6 room with 3 labs bordering an SK room, and prefers UH2O when stocked", () => {
    const sent: { res: string; amount: number; to: string }[] = [];
    const donor = makeHome("W0N0", 7, { term: { energy: 15000, UH: 1000 }, sent });
    const recv = makeHome("W1N0", 6, { term: { energy: 15000 }, labs: 3 });
    installHomes(donor, recv);
    addSkIntel("W2N0", 3);

    const needs = huntBoostNeeds("W1N0");
    assert.equal(needs.length, 1);
    assert.equal(needs[0].room, "W2N0");
    assert.deepEqual(needs[0].options.map(o => o.resource), ["XUH2O", "UH2O", "UH"]);
    const expectedUh = Math.max(300, hunterBody(2300, 3, 0, { attack: "UH" })!.attack! * 30 * 2);
    assert.equal(needs[0].options.find(o => o.resource === "UH")!.amount, expectedUh);

    const plans = runMineralSharing([donor.home, recv.home]);
    assert.equal(plans.length, 1);
    assert.equal(plans[0].fromRoom, "W0N0");
    assert.equal(plans[0].toRoom, "W1N0");
    assert.equal(plans[0].resource, "UH");
    assert.equal(plans[0].amount, expectedUh);
    assert.equal(sent.length, 1);

    const sent2: { res: string; amount: number; to: string }[] = [];
    const donor2 = makeHome("W0N0", 7, { term: { energy: 15000, UH: 1000, UH2O: 1000 }, sent: sent2 });
    installHomes(donor2, recv);
    const plans2 = runMineralSharing([donor2.home, recv.home]);
    assert.equal(plans2.length, 1);
    assert.equal(plans2[0].resource, "UH2O");
  });

  it("returns empty huntBoostNeeds for RCL7 (plain hunter feasible) and RCL6 with < 3 labs or no terminal", () => {
    const r7 = makeHome("W1N0", 7, { term: { energy: 15000 }, labs: 3 });
    const r6NoLabs = makeHome("W1N1", 6, { term: { energy: 15000 }, labs: 2 });
    installHomes(r7, r6NoLabs);
    addSkIntel("W2N0", 3);
    addSkIntel("W2N1", 3);

    assert.deepEqual(huntBoostNeeds("W1N0"), []);
    assert.deepEqual(huntBoostNeeds("W1N1"), []);
  });

  it("pulls missing raw K when Room B holds H + 3 labs + haul op and Room A holds K (no market)", () => {
    const sent: { res: string; amount: number; to: string }[] = [];
    const roomA = makeHome("W0N0", 6, { term: { energy: 15000, K: 10000 }, sent });
    const roomB = makeHome("W1N0", 6, {
      term: { energy: 15000, H: 10000 },
      labs: 3,
      ops: [{ kind: "haul", target: 1, body: { work: 0, carry: 10, move: 10 }, inputs: {} }]
    });
    installHomes(roomA, roomB);

    const plans = runMineralSharing([roomA.home, roomB.home]);
    assert.equal(plans.length, 1);
    assert.equal(plans[0].fromRoom, "W0N0");
    assert.equal(plans[0].toRoom, "W1N0");
    assert.equal(plans[0].resource, "K");
    assert.isAtLeast(plans[0].amount, 300);
  });

  it("pulls missing raw U for RCL6 SK room holding H when no donor has finished UH", () => {
    const sent: { res: string; amount: number; to: string }[] = [];
    const roomA = makeHome("W0N0", 6, { term: { energy: 15000, U: 10000 }, sent });
    const roomB = makeHome("W1N0", 6, { term: { energy: 15000, H: 10000 }, labs: 3 });
    installHomes(roomA, roomB);
    addSkIntel("W2N0", 3);

    const plans = runMineralSharing([roomA.home, roomB.home]);
    assert.equal(plans.length, 1);
    assert.equal(plans[0].resource, "U");
    assert.isAtLeast(plans[0].amount, 300);
  });

  it("does not request raw reactants or ping-pong when partner is missing or both rooms already hold both", () => {
    const emptyLab = makeHome("W1N0", 6, {
      term: { energy: 15000 },
      labs: 3,
      ops: [{ kind: "haul", target: 1, body: { work: 0, carry: 10, move: 10 }, inputs: {} }]
    });
    installHomes(emptyLab);
    const st = buildRoomMineralState(emptyLab.home);
    assert.isOk(st);
    assert.isUndefined(st!.needs!.K);
    assert.isUndefined(st!.needs!.H);

    const bothA = makeHome("W0N0", 6, {
      term: { energy: 15000, K: 10000, H: 300 },
      labs: 3,
      ops: [{ kind: "haul", target: 1, body: { work: 0, carry: 10, move: 10 }, inputs: {} }]
    });
    const bothB = makeHome("W1N0", 6, {
      term: { energy: 15000, H: 10000, K: 300 },
      labs: 3,
      ops: [{ kind: "haul", target: 1, body: { work: 0, carry: 10, move: 10 }, inputs: {} }]
    });
    installHomes(bothA, bothB);
    assert.deepEqual(runMineralSharing([bothA.home, bothB.home]), []);
  });
});
