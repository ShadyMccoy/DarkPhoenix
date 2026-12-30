/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { opsBodyCost } from "../../src/ops/ops";
import { assignCreeps, crowdedJob, pickSpawn, savesEnergy, spawnShortfall } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

function makeCreep(
  name: string,
  parts: Partial<Record<"work" | "carry" | "move" | "claim", number>>,
  opts: {
    room?: string;
    x?: number;
    y?: number;
    ttl?: number;
    job?: string;
    energy?: number;
    ore?: number;
    d?: boolean;
    spawning?: boolean;
    onPartRead?: () => void;
  } = {}
): any {
  const roomName = opts.room ?? "W0N1";
  const body: any[] = [];
  for (const [type, count] of Object.entries(parts)) {
    for (let i = 0; i < (count ?? 0); i++) body.push({ type, hits: 100 });
  }
  const energy = opts.energy ?? 0;
  const ore = opts.ore ?? 0;
  const cap = (parts.carry ?? 0) * 50;
  return {
    name,
    body,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1000,
    room: { name: roomName },
    pos: { x: opts.x ?? 25, y: opts.y ?? 25, roomName },
    memory: {
      job: opts.job,
      opRoom: roomName,
      d: opts.d
    },
    store: {
      [RESOURCE_ENERGY]: energy,
      getUsedCapacity: (r?: string) => (r === RESOURCE_ENERGY ? energy : energy + ore),
      getFreeCapacity: () => Math.max(0, cap - energy - ore)
    },
    getActiveBodyparts: (type: string) => {
      opts.onPartRead?.();
      return body.filter(p => p.type === type).length;
    }
  };
}

function makeRoomGraph(roomName: string, creeps: any[], overrides: Record<string, any> = {}): any {
  const spawnNode = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 31,
    y: 20,
    edges: {},
    bufferedEnergy: 5000,
    spawns: [{ id: `sp:${roomName}`, pos: { x: 31, y: 20, roomName }, spawning: null }],
    stores: []
  };
  const ctrlNode = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    edges: {},
    bufferedEnergy: 0,
    controller: { ticksToDowngrade: 15000 }
  };
  const termNode = {
    id: `terminal:${roomName}`,
    kind: "terminal",
    room: roomName,
    x: 30,
    y: 22,
    edges: {},
    bufferedEnergy: 0,
    terminal: { store: { [RESOURCE_ENERGY]: 0 } }
  };
  const srcNode = {
    id: `src:${roomName}:a`,
    kind: "source",
    room: roomName,
    x: 15,
    y: 25,
    spots: 3,
    edges: { [spawnNode.id]: { dist: 16, steps: 16 } },
    bufferedEnergy: 1000
  };
  return {
    tick: 1000,
    roomName,
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [termNode.id]: termNode,
      [srcNode.id]: srcNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode: termNode,
    sourceNodes: [srcNode],
    relayNodes: [],
    openSites: [],
    damagedRoads: [],
    raids: {},
    miningRoomOf: {},
    rooms: {
      [roomName]: {
        rcl: 7,
        rclProgress: 0,
        rclProgressTotal: 100000,
        energyAvailable: 300,
        energyCapacityAvailable: 2000,
        creeps
      }
    },
    ...overrides
  };
}

function haulOp(room: string, fromId: string, toId: string, priority = 70, dist = 2, target = 1): any {
  return {
    id: `haul:${fromId}->${toId}`,
    kind: "haul",
    room,
    target,
    priority,
    replaceLead: 20,
    body: { work: 0, carry: 4, move: 4 },
    inputs: {
      spawnNodeId: `spawn:${room}`,
      supply: { good: "energy", at: fromId, rate: 10 },
      toNodeId: toId,
      body: { work: 0, carry: 4, move: 4 },
      count: target,
      walk: 2,
      dist
    },
    score: { ok: true, gives: [{ good: "energy", at: toId, rate: 10 }] }
  };
}

describe("assignCreeps cross-room TTL reachability guard", () => {
  it("does not assign a dying cross-room orphan (ttl=44 in W2N1) to an understaffed or crowded haul in W0N1", () => {
    const dying = makeCreep("build_20326_Spawn_W2N1", { work: 10, carry: 10, move: 20 }, {
      room: "W2N1",
      x: 15,
      y: 17,
      ttl: 44,
      job: "build:W0N1:gone"
    });
    const staff = makeCreep("h_keep", { carry: 4, move: 4 }, {
      room: "W0N1",
      ttl: 1000,
      job: "haul:src:W0N1:a->spawn:W0N1"
    });
    const termLoad = haulOp("W0N1", "spawn:W0N1", "terminal:W0N1", 70, 2, 1);
    const srcHaul = haulOp("W0N1", "src:W0N1:a", "spawn:W0N1", 400, 16, 1);

    const idleUnder: Creep[] = [];
    const movesUnder = assignCreeps(
      makeRoomGraph("W0N1", [dying]),
      { tick: 1000, room: "W0N1", ops: [termLoad], chains: [] } as any,
      idleUnder
    );
    assert.isUndefined(movesUnder.get(dying), "must not send dying W2N1 orphan to W0N1 term-load haul");
    assert.include(idleUnder, dying);

    const dyingHauler = makeCreep("h_dying", { carry: 4, move: 4 }, {
      room: "W2N1",
      x: 15,
      y: 17,
      ttl: 44,
      job: "haul:gone->spawn:W0N1"
    });
    const idleCrowded: Creep[] = [];
    const movesCrowded = assignCreeps(
      makeRoomGraph("W0N1", [staff, dyingHauler]),
      { tick: 1000, room: "W0N1", ops: [srcHaul], chains: [] } as any,
      idleCrowded
    );
    assert.isUndefined(movesCrowded.get(dyingHauler), "must not send dying W2N1 hauler to crowded W0N1 haul");
    assert.include(idleCrowded, dyingHauler);
  });

  it("rejects dying cross-room creeps on build, upgrade, onward haul, pioneer work, and crowdedJob", () => {
    const dying = makeCreep("b_dying", { work: 4, carry: 4, move: 8 }, {
      room: "W2N1",
      x: 15,
      y: 17,
      ttl: 44,
      job: "build:W0N1:gone"
    });
    const dyingHauler = makeCreep("h_dying", { carry: 4, move: 4 }, {
      room: "W2N1",
      x: 15,
      y: 17,
      ttl: 44,
      job: "haul:src:W0N1:a->old:W0N1"
    });
    const [, buildOp] = makeCrewedOp(
      "build",
      "W0N1",
      {
        site: { id: "W0N1:20,20:extension", room: "W0N1", x: 20, y: 20, structureType: STRUCTURE_EXTENSION } as any,
        supply: { good: "energy", at: "spawn:W0N1", rate: 10 } as any,
        dist: 10,
        spawnNodeId: "spawn:W0N1",
        body: { work: 2, carry: 4, move: 6 },
        count: 1,
        walk: 10
      },
      { priority: 220, replaceLead: 50 }
    );
    const [, upgradeOp] = makeCrewedOp(
      "upgrade",
      "W0N1",
      {
        controllerNodeId: "ctrl:W0N1",
        supply: { good: "energy", at: "ctrl:W0N1", rate: 10 } as any,
        dist: 2,
        spawnNodeId: "spawn:W0N1",
        body: { work: 4, carry: 1, move: 4 },
        count: 1,
        walk: 10
      },
      { priority: 100, replaceLead: 50 }
    );
    const srcHaul = haulOp("W0N1", "src:W0N1:a", "spawn:W0N1", 400, 16, 2);

    const idle: Creep[] = [];
    const graph = makeRoomGraph("W0N1", [dying, dyingHauler]);
    const plan = { tick: 1000, room: "W0N1", ops: [buildOp, upgradeOp, srcHaul], chains: [] } as any;
    const moves = assignCreeps(graph, plan, idle);
    assert.isUndefined(moves.get(dying), "must not assign dying cross-room creep to build/upgrade");
    assert.isUndefined(moves.get(dyingHauler), "must not reassign dying cross-room hauler onward");
    assert.include(idle, dying);
    assert.include(idle, dyingHauler);
    assert.isUndefined(crowdedJob(graph, plan, dying), "crowdedJob must not assign dying cross-room creep");

    const pioneerIdle: Creep[] = [];
    const pioneerMoves = assignCreeps(
      makeRoomGraph("W0N1", [dying]),
      { tick: 1000, room: "W0N1", ops: [], chains: [] } as any,
      pioneerIdle
    );
    assert.isUndefined(pioneerMoves.get(dying), "must not assign dying cross-room creep to pioneer work");
    assert.include(pioneerIdle, dying);
  });

  it("allows a healthy-TTL cross-room creep and keeps same-room low-TTL assignment intact", () => {
    const healthy = makeCreep("b_healthy", { work: 10, carry: 10, move: 20 }, {
      room: "W2N1",
      x: 15,
      y: 17,
      ttl: 600,
      job: "build:W0N1:gone"
    });
    const localOld = makeCreep("b_local_old", { work: 4, carry: 4, move: 8 }, {
      room: "W0N1",
      x: 20,
      y: 20,
      ttl: 10,
      job: "build:W0N1:gone"
    });
    const termLoad = haulOp("W0N1", "spawn:W0N1", "terminal:W0N1", 70, 2, 1);
    const [, buildOp] = makeCrewedOp(
      "build",
      "W0N1",
      {
        site: { id: "W0N1:20,20:extension", room: "W0N1", x: 20, y: 20, structureType: STRUCTURE_EXTENSION } as any,
        supply: { good: "energy", at: "spawn:W0N1", rate: 10 } as any,
        dist: 10,
        spawnNodeId: "spawn:W0N1",
        body: { work: 2, carry: 4, move: 6 },
        count: 1,
        walk: 10
      },
      { priority: 220, replaceLead: 50 }
    );

    const movesHealthy = assignCreeps(
      makeRoomGraph("W0N1", [healthy]),
      { tick: 1000, room: "W0N1", ops: [termLoad], chains: [] } as any
    );
    assert.equal(movesHealthy.get(healthy), termLoad.id);

    const localGraph = makeRoomGraph("W0N1", [localOld]);
    const localPlan = { tick: 1000, room: "W0N1", ops: [termLoad, buildOp], chains: [] } as any;
    const movesLocal = assignCreeps(localGraph, localPlan);
    assert.equal(movesLocal.get(localOld), buildOp.id);
    assert.equal(crowdedJob(localGraph, localPlan, localOld), buildOp.id);
  });

  it("accounts for carried load and lets a cross-room creep take a job stationed in its own room", () => {
    const emptyFast = makeCreep("s_empty", { work: 2, carry: 4, move: 3 }, {
      room: "W1N1",
      x: 31,
      y: 20,
      ttl: 60,
      energy: 0,
      job: "build:W0N1:gone"
    });
    const loadedSlow = makeCreep("s_loaded", { work: 2, carry: 4, move: 3 }, {
      room: "W1N1",
      x: 31,
      y: 20,
      ttl: 60,
      energy: 200,
      job: "build:W0N1:gone"
    });
    const [, buildHome] = makeCrewedOp(
      "build",
      "W0N1",
      {
        site: { id: "W0N1:31,20:extension", room: "W0N1", x: 31, y: 20, structureType: STRUCTURE_EXTENSION } as any,
        supply: { good: "energy", at: "spawn:W0N1", rate: 10 } as any,
        dist: 10,
        spawnNodeId: "spawn:W0N1",
        body: { work: 2, carry: 4, move: 6 },
        count: 2,
        walk: 10
      },
      { priority: 220, replaceLead: 50 }
    );
    const moves = assignCreeps(
      makeRoomGraph("W0N1", [emptyFast, loadedSlow]),
      { tick: 1000, room: "W0N1", ops: [buildHome], chains: [] } as any
    );
    assert.equal(moves.get(emptyFast), buildHome.id);
    assert.isUndefined(moves.get(loadedSlow));

    const localRemote = makeCreep("r_local", { work: 4, carry: 4, move: 8 }, {
      room: "W2N1",
      x: 20,
      y: 20,
      ttl: 15,
      job: "build:W0N1:gone"
    });
    const [, buildInW2] = makeCrewedOp(
      "build",
      "W0N1",
      {
        site: { id: "W2N1:21,20:extension", room: "W2N1", x: 21, y: 20, structureType: STRUCTURE_EXTENSION } as any,
        supply: { good: "energy", at: "spawn:W0N1", rate: 10 } as any,
        dist: 10,
        spawnNodeId: "spawn:W0N1",
        body: { work: 2, carry: 4, move: 6 },
        count: 1,
        walk: 10
      },
      { priority: 220, replaceLead: 50 }
    );
    const movesLocalRemote = assignCreeps(
      makeRoomGraph("W0N1", [localRemote]),
      { tick: 1000, room: "W0N1", ops: [buildInW2], chains: [] } as any
    );
    assert.equal(movesLocalRemote.get(localRemote), buildInW2.id);
  });
});

describe("spawnShortfall, savesEnergy, and pickSpawn memoization", () => {
  const savedGame = (global as any).Game;
  afterEach(() => {
    (global as any).Game = savedGame;
  });

  function setupSpawnCase(energyAvailable = 300, loadingCount = 1, includeMineral = true) {
    let reads = 0;
    const onPartRead = () => {
      reads++;
    };
    const creeps: any[] = [];
    for (let i = 0; i < loadingCount; i++) {
      creeps.push(
        makeCreep(`h_load_${i}`, { carry: 4, move: 4 }, {
          room: "W0N1",
          ttl: 1000,
          job: "haul:src:W0N1:a->spawn:W0N1",
          d: false,
          onPartRead
        })
      );
    }
    const mineHaul = haulOp("W0N1", "src:W0N1:a", "spawn:W0N1", 400, 16, Math.max(1, loadingCount));
    const [, mineOp] = makeCrewedOp(
      "mine",
      "W0N1",
      {
        sourceNodeId: "src:W0N1:a",
        sourceRate: 10,
        spawnNodeId: "spawn:W0N1",
        body: { work: 5, carry: 0, move: 3 },
        count: 1,
        walk: 16
      },
      { priority: 500, replaceLead: 30 }
    );
    const ops: any[] = [mineOp, mineHaul];
    if (includeMineral) {
      ops.push({
        id: "mineMineral:min:W0N1",
        kind: "mineMineral",
        room: "W0N1",
        target: 1,
        priority: 50,
        replaceLead: 20,
        body: { work: 5, carry: 0, move: 3 },
        inputs: { mineralNodeId: "min:W0N1", body: { work: 5, carry: 0, move: 3 }, count: 1, walk: 10 },
        score: { ok: true, gives: [] }
      });
    }
    const graph = makeRoomGraph("W0N1", creeps);
    graph.rooms.W0N1.energyAvailable = energyAvailable;
    const plan = { tick: 1000, room: "W0N1", ops, expectedMinedEt: 10, chains: [] } as any;
    return { graph, plan, creeps, mineOp, mineHaul, getReads: () => reads, resetReads: () => (reads = 0) };
  }

  it("skips pickSpawn in spawnShortfall when no haulers are loading for the spawn", () => {
    (global as any).Game = { time: 1000 };
    const { graph, plan, getReads } = setupSpawnCase(300, 0, false);
    assert.equal(spawnShortfall(graph, plan), 0);
    assert.equal(getReads(), 0, "spawnShortfall with no loading haulers must not evaluate pickSpawn");
  });

  it("memoizes pickSpawn across spawnShortfall, savesEnergy, and empty-hired pickSpawn calls", () => {
    (global as any).Game = { time: 1000 };
    const { graph, plan, mineOp, getReads, resetReads } = setupSpawnCase(300, 2, true);
    const expected = Math.ceil((opsBodyCost(mineOp.body) - 300) / 2);

    assert.equal(spawnShortfall(graph, plan), expected);
    const afterFirst = getReads();
    assert.isAbove(afterFirst, 0);

    resetReads();
    assert.isTrue(savesEnergy(graph, plan));
    const p1 = pickSpawn(graph, plan);
    const p2 = pickSpawn(graph, plan, new Map());
    assert.equal(getReads(), 0, "savesEnergy and pickSpawn must hit the memoized result");
    assert.strictEqual(p1, p2);
    assert.equal(p1?.op?.id, mineOp.id);
    assert.isFalse(p1?.ready);
  });

  it("invalidates the memo across Game.time, energyAvailable, hired, creep job, bufferedEnergy, spawn busy, creeps array, and openSites", () => {
    (global as any).Game = { time: 2000 };
    const { graph, plan, creeps, mineOp, getReads, resetReads } = setupSpawnCase(300, 1, false);
    const first = pickSpawn(graph, plan);
    assert.isFalse(first?.ready);

    resetReads();
    (global as any).Game.time = 2001;
    const afterTick = pickSpawn(graph, plan);
    assert.isAbove(getReads(), 0, "Game.time change must invalidate memo");
    assert.notStrictEqual(afterTick, first);

    graph.rooms.W0N1.energyAvailable = opsBodyCost(mineOp.body);
    const afterEnergy = pickSpawn(graph, plan);
    assert.isTrue(afterEnergy?.ready, "energyAvailable change must invalidate memo");

    const hired = new Map<string, number>([[mineOp.id, 1]]);
    const afterHired = pickSpawn(graph, plan, hired);
    assert.isNull(afterHired, "non-empty hired map must bypass memo");

    const cachedFull = pickSpawn(graph, plan);
    assert.isTrue(cachedFull?.ready);
    creeps.push(makeCreep("m_live", { work: 5, move: 3 }, { room: "W0N1", ttl: 1000, job: mineOp.id }));
    assert.isNull(pickSpawn(graph, plan), "creeps mutation must invalidate memo");

    creeps.pop();
    const afterRemove = pickSpawn(graph, plan);
    assert.equal(afterRemove?.op?.id, mineOp.id);

    const miner = makeCreep("m_temp", { work: 5, move: 3 }, { room: "W0N1", ttl: 1000, job: mineOp.id });
    creeps.push(miner);
    assert.isNull(pickSpawn(graph, plan));
    miner.memory.job = "upgrade:ctrl:W0N1";
    assert.equal(pickSpawn(graph, plan)?.op?.id, mineOp.id, "creep memory.job mutation must invalidate memo");

    const [, buildOp] = makeCrewedOp(
      "build",
      "W0N1",
      {
        site: { id: "W0N1:20,20:extension", room: "W0N1", x: 20, y: 20, structureType: STRUCTURE_EXTENSION } as any,
        supply: { good: "energy", at: "spawn:W0N1", rate: 10 } as any,
        dist: 10,
        spawnNodeId: "spawn:W0N1",
        body: { work: 2, carry: 4, move: 6 },
        count: 1,
        walk: 10
      },
      { priority: 220, replaceLead: 30 }
    );
    const [, upOp] = makeCrewedOp(
      "upgrade",
      "W0N1",
      {
        controllerNodeId: "ctrl:W0N1",
        supply: { good: "energy", at: "spawn:W0N1", rate: 10 } as any,
        dist: 2,
        spawnNodeId: "spawn:W0N1",
        body: { work: 4, carry: 1, move: 4 },
        count: 1,
        walk: 10
      },
      { priority: 100, replaceLead: 30 }
    );
    const bufGraph = makeRoomGraph("W0N1", [
      makeCreep("b1", { work: 2, carry: 4, move: 6 }, { room: "W0N1", ttl: 1000, job: buildOp.id })
    ]);
    bufGraph.rooms.W0N1.energyAvailable = 1000;
    bufGraph.spawnNode.bufferedEnergy = 5000;
    const bufPlan = { tick: 2001, room: "W0N1", ops: [buildOp, upOp], expectedMinedEt: 10, chains: [] } as any;
    assert.equal(pickSpawn(bufGraph, bufPlan)?.op?.id, upOp.id);
    bufGraph.spawnNode.bufferedEnergy = 0;
    assert.isNull(pickSpawn(bufGraph, bufPlan), "spawnNode.bufferedEnergy mutation must invalidate memo");

    const gapGraph = makeRoomGraph("W0N1", [
      makeCreep("u_old", { work: 4, carry: 1, move: 4 }, { room: "W0N1", ttl: 35, job: upOp.id })
    ]);
    gapGraph.rooms.W0N1.energyAvailable = 2000;
    gapGraph.spawnNode.spawns = [
      { id: "sp1", pos: { x: 31, y: 20, roomName: "W0N1" }, spawning: null },
      { id: "sp2", pos: { x: 32, y: 20, roomName: "W0N1" }, spawning: null }
    ];
    const reactOp: any = {
      id: "react:lab:W0N1",
      kind: "react",
      room: "W0N1",
      target: 1,
      priority: 50,
      replaceLead: 20,
      body: { work: 0, carry: 2, move: 2 },
      inputs: { body: { work: 0, carry: 2, move: 2 }, count: 1, walk: 2 },
      score: { ok: true, gives: [] }
    };
    const gapPlan = { tick: 2001, room: "W0N1", ops: [upOp, reactOp], expectedMinedEt: 10, chains: [] } as any;
    assert.equal(pickSpawn(gapGraph, gapPlan)?.op?.id, reactOp.id);
    gapGraph.spawnNode.spawns[1].spawning = { name: "busy" };
    assert.isNull(pickSpawn(gapGraph, gapPlan)?.op, "spawn.spawning mutation must invalidate memo");

    const siteGraph = makeRoomGraph("W0N1", [
      makeCreep("b_small", { work: 2, carry: 1, move: 2 }, { room: "W0N1", ttl: 1000, job: buildOp.id })
    ]);
    siteGraph.rooms.W0N1.energyAvailable = 2000;
    const site: any = {
      pos: { roomName: "W0N1", x: 20, y: 20 },
      structureType: STRUCTURE_EXTENSION,
      progress: 0,
      progressTotal: 3000
    };
    siteGraph.openSites = [site];
    const sitePlan = { tick: 2001, room: "W0N1", ops: [buildOp], expectedMinedEt: 10, chains: [] } as any;
    assert.equal(pickSpawn(siteGraph, sitePlan)?.op?.id, buildOp.id);
    site.progress = 2800;
    assert.isNull(pickSpawn(siteGraph, sitePlan), "openSites progress mutation must invalidate memo");
  });
});
