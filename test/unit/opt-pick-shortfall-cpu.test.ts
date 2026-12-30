/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { bodyShare, pickSpawn, raidedRoom, savesEnergy, spawnShortfall } from "../../src/ops/planner";

function makeCreep(
  name: string,
  job: string | undefined,
  parts: Partial<Record<string, number>> = { work: 2, carry: 1, move: 2 },
  opts: { spawning?: boolean; ttl?: number; delivering?: boolean; adopted?: boolean } = {}
): any {
  return {
    name,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1000,
    memory: {
      job,
      ...(opts.delivering ? { d: 1 } : {}),
      ...(opts.adopted ? { adopted: true } : {})
    },
    getActiveBodyparts: (type: string) => parts[type] ?? 0
  };
}

function makeOp(kind: string, id: string, overrides: Record<string, any> = {}): any {
  return {
    kind,
    id,
    priority: overrides.priority ?? 500,
    target: overrides.target ?? 1,
    replaceLead: overrides.replaceLead ?? 50,
    retiring: overrides.retiring ?? false,
    heartbeat: overrides.heartbeat ?? false,
    body: { work: 0, carry: 0, move: 0, ...overrides.body },
    inputs: overrides.inputs ?? {},
    score: overrides.score ?? { ok: true, outputEt: 10, cpEt: 0, value: 1, gives: [], consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0 } }
  };
}

function makeGraph(opts: {
  energyAvailable?: number;
  energyCapacityAvailable?: number;
  creeps?: any[];
  raids?: Record<string, boolean>;
  nodes?: Record<string, any>;
  relayNodes?: any[];
  damagedRoads?: any[];
  spawns?: any[];
  terminal?: any;
  storageEnergy?: number;
}): any {
  const spawnNode: any = {
    id: "spawn:W0N0",
    room: "W0N0",
    bufferedEnergy: 0,
    inflowEt: 0,
    spawns: opts.spawns ?? [{ name: "Spawn1", spawning: null }],
    stores: opts.storageEnergy !== undefined ? [{ structureType: "storage", store: { energy: opts.storageEnergy } }] : []
  };
  return {
    roomName: "W0N0",
    tick: 100,
    rooms: {
      W0N0: {
        energyAvailable: opts.energyAvailable ?? 300,
        energyCapacityAvailable: opts.energyCapacityAvailable ?? 550,
        rcl: 3,
        creeps: opts.creeps ?? []
      }
    },
    nodes: {
      "spawn:W0N0": spawnNode,
      "src:home": { id: "src:home", room: "W0N0", kind: "source" },
      "src:rem": { id: "src:rem", room: "W1N0", kind: "source" },
      "ctrl:home": { id: "ctrl:home", room: "W0N0", kind: "controller", owned: true, bufferedEnergy: 0 },
      ...opts.nodes
    },
    spawnNode,
    controllerNode: { id: "ctrl:home", room: "W0N0", bufferedEnergy: 0, controller: { ticksToDowngrade: 10000 } },
    terminalNode: opts.terminal ? { id: "term:home", room: "W0N0", terminal: opts.terminal } : null,
    relayNodes: opts.relayNodes ?? [],
    damagedRoads: opts.damagedRoads ?? [],
    raids: opts.raids ?? {}
  };
}

describe("opt-pick-shortfall-cpu: pickSpawn, spawnShortfall, savesEnergy, bodyShare, raidedRoom", () => {
  it("reflects mid-tick mutations to creep job, energyAvailable, retiring, and raids immediately", () => {
    const mineHome = makeOp("mine", "mine:src:home", {
      priority: 500,
      body: { work: 2, carry: 1, move: 1 },
      inputs: { sourceNodeId: "src:home", sourceRate: 10 }
    });
    const mineRemote = makeOp("mine", "mine:src:rem", {
      priority: 490,
      body: { work: 5, carry: 0, move: 3 },
      inputs: { sourceNodeId: "src:rem", sourceRate: 10 }
    });
    const haulHome = makeOp("haul", "haul:src:home->spawn:W0N0", {
      priority: 400,
      body: { work: 0, carry: 4, move: 2 },
      inputs: { supply: { at: "src:home" }, toNodeId: "spawn:W0N0", dist: 10 }
    });
    const miner = makeCreep("m1", undefined, { work: 2, carry: 1, move: 1 });
    const hauler = makeCreep("h1", "haul:src:home->spawn:W0N0", { work: 0, carry: 4, move: 2 });
    const g = makeGraph({
      energyAvailable: 250,
      energyCapacityAvailable: 800,
      creeps: [miner, hauler]
    });
    const plan: any = { ops: [mineHome, haulHome, mineRemote], expectedMinedEt: 10 };

    const p1 = pickSpawn(g, plan);
    assert.equal(p1?.op?.id, "mine:src:home");
    assert.isFalse(p1?.ready);
    assert.equal(spawnShortfall(g, plan), 50);

    g.rooms.W0N0.energyAvailable = 300;
    const p2 = pickSpawn(g, plan);
    assert.equal(p2?.op?.id, "mine:src:home");
    assert.isTrue(p2?.ready);
    assert.equal(spawnShortfall(g, plan), 0);

    miner.memory.job = "mine:src:home";
    const p3 = pickSpawn(g, plan);
    assert.equal(p3?.op?.id, "mine:src:rem");
    assert.isFalse(p3?.ready);
    assert.equal(spawnShortfall(g, plan), 350);

    g.raids.W1N0 = true;
    assert.isNull(pickSpawn(g, plan));
    assert.equal(spawnShortfall(g, plan), 0);

    g.raids.W1N0 = false;
    assert.equal(pickSpawn(g, plan)?.op?.id, "mine:src:rem");

    mineRemote.retiring = true;
    assert.isNull(pickSpawn(g, plan));
    assert.equal(spawnShortfall(g, plan), 0);
  });

  it("splits spawnShortfall across multiple loading haulers and ignores spawning/delivering creeps", () => {
    const mine = makeOp("mine", "mine:src:home", {
      priority: 500,
      body: { work: 5, carry: 1, move: 1 },
      inputs: { sourceNodeId: "src:home", sourceRate: 10 }
    });
    const haulA = makeOp("haul", "haul:a->spawn:W0N0", {
      priority: 400,
      body: { work: 0, carry: 2, move: 1 },
      inputs: { supply: { at: "src:home" }, toNodeId: "spawn:W0N0", dist: 10 }
    });
    const haulB = makeOp("roadHaul", "roadHaul:b->spawn:W0N0", {
      priority: 390,
      body: { work: 0, carry: 2, move: 1 },
      inputs: { supply: { at: "src:home" }, toNodeId: "spawn:W0N0", dist: 10 }
    });
    const g = makeGraph({
      energyAvailable: 201,
      energyCapacityAvailable: 800,
      creeps: [
        makeCreep("h1", "haul:a->spawn:W0N0", { carry: 2, move: 1 }),
        makeCreep("h2", "roadHaul:b->spawn:W0N0", { carry: 2, move: 1 }),
        makeCreep("h3", "haul:a->spawn:W0N0", { carry: 2, move: 1 }, { spawning: true }),
        makeCreep("h4", "roadHaul:b->spawn:W0N0", { carry: 2, move: 1 }, { delivering: true })
      ]
    });
    const plan: any = { ops: [mine, haulA, haulB], expectedMinedEt: 10 };
    assert.equal(spawnShortfall(g, plan), 200);
  });

  it("short-circuits at full capacity only when every active bodied op is affordable", () => {
    const bigGuard = makeOp("guard", "guard:W0N0", {
      priority: 500,
      body: { work: 0, carry: 0, move: 4, attack: 5 },
      inputs: {}
    });
    const haul = makeOp("haul", "haul:src:home->spawn:W0N0", {
      priority: 400,
      body: { work: 0, carry: 2, move: 1 },
      inputs: { supply: { at: "src:home" }, toNodeId: "spawn:W0N0", dist: 10 }
    });
    const oreMiner = makeOp("mineMineral", "mineMineral:m", {
      priority: 100,
      body: { work: 6, carry: 0, move: 2 },
      inputs: {}
    });
    const g = makeGraph({
      energyAvailable: 550,
      energyCapacityAvailable: 550,
      raids: { W0N0: true },
      creeps: [makeCreep("h1", "haul:src:home->spawn:W0N0", { carry: 2, move: 1 })]
    });
    const plan: any = { ops: [bigGuard, haul, oreMiner], expectedMinedEt: 10 };

    assert.equal(spawnShortfall(g, plan), 50);
    assert.isTrue(savesEnergy(g, plan));

    g.rooms.W0N0.energyAvailable = 700;
    g.rooms.W0N0.energyCapacityAvailable = 700;
    assert.equal(spawnShortfall(g, plan), 0);
    assert.isFalse(savesEnergy(g, plan));
  });

  it("computes bodyShare accurately with early zero exit and mines without carry", () => {
    const minerSmall = makeOp("mine", "mine:s", { body: { work: 2, carry: 1, move: 1 } });
    const minerBig = makeOp("mine", "mine:b", { body: { work: 5, carry: 1, move: 1 } });
    const claimer = makeOp("reserve", "reserve:c", { body: { work: 0, carry: 0, move: 2, claim: 2 } });

    assert.equal(bodyShare(makeCreep("c1", undefined, { work: 2, carry: 0, move: 1 }), minerSmall), 1);
    assert.equal(bodyShare(makeCreep("c2", undefined, { work: 5, carry: 0, move: 1 }), minerBig), 0);
    assert.equal(bodyShare(makeCreep("c3", undefined, { work: 5, carry: 1, move: 1 }), minerBig), 1);
    assert.equal(bodyShare(makeCreep("c4", undefined, { work: 2, carry: 1, move: 1 }), minerBig), 0.4);
    assert.equal(bodyShare(makeCreep("c5", undefined, { claim: 1, move: 1 }), claimer), 0.5);
    assert.equal(bodyShare(makeCreep("c6", undefined, { claim: 0, move: 1 }), claimer), 0);
  });

  it("detects raidedRoom across all input slots and excludes home and exempted kinds", () => {
    const g = makeGraph({ raids: { W0N0: true, W1N0: true } });
    assert.equal(
      raidedRoom(g, makeOp("mine", "mine:r", { inputs: { sourceNodeId: "src:rem" } })),
      "W1N0"
    );
    assert.equal(
      raidedRoom(g, makeOp("haul", "haul:r", { inputs: { supply: { at: "src:rem" }, toNodeId: "spawn:W0N0" } })),
      "W1N0"
    );
    assert.equal(
      raidedRoom(g, makeOp("build", "build:r", { inputs: { site: { room: "W1N0" } } })),
      "W1N0"
    );
    assert.isUndefined(raidedRoom(g, makeOp("mine", "mine:h", { inputs: { sourceNodeId: "src:home" } })));
    assert.isUndefined(raidedRoom(g, makeOp("guard", "guard:r", { inputs: { sourceNodeId: "src:rem" } })));
    assert.isUndefined(raidedRoom(g, makeOp("scout", "scout:r", { inputs: { sourceNodeId: "src:rem" } })));
  });
});
