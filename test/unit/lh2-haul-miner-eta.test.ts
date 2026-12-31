/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { CREEP_LIFE } from "../../src/primitives";
import { pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number };

const MINER_SLOW: Body = { work: 3, carry: 0, move: 1 };
const MINER_FAST: Body = { work: 3, carry: 0, move: 3 };
const HAULER: Body = { work: 0, carry: 5, move: 5 };
const UPGRADER: Body = { work: 4, carry: 1, move: 1 };

const makeOp = (id: string, body: Body, extra: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority: 100,
  replaceLead: 50,
  inputs: {},
  score: { gives: [] },
  ...extra
});

const makeBodyParts = (b: Body): { type: string }[] => [
  ...Array.from({ length: b.work }, () => ({ type: "work" })),
  ...Array.from({ length: b.carry }, () => ({ type: "carry" })),
  ...Array.from({ length: b.move }, () => ({ type: "move" }))
];

const makeCreep = (
  job: string,
  body: Body,
  opts: { spawning?: boolean; ttl?: number; room?: string; x?: number; y?: number } = {}
): any => ({
  memory: { job },
  spawning: opts.spawning ?? false,
  ticksToLive: opts.spawning ? undefined : opts.ttl ?? CREEP_LIFE,
  room: { name: opts.room ?? "E1S24" },
  pos: { x: opts.x ?? 26, y: opts.y ?? 34, roomName: opts.room ?? "E1S24" },
  body: makeBodyParts(body),
  store: { energy: 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

function pickFor(opts: {
  walk?: number;
  minerBody?: Body;
  miner?: any;
  haulsHave?: number;
  bufferedEnergy?: number;
  roaded?: boolean;
  includeUpgrade?: boolean;
  primary?: boolean;
  energy?: number;
}): ReturnType<typeof pickSpawn> {
  const {
    walk = 108,
    minerBody = MINER_SLOW,
    haulsHave = 0,
    bufferedEnergy = 0,
    roaded = false,
    includeUpgrade = true,
    primary = false,
    energy = 550
  } = opts;
  const srcId = "src:far";
  const mineOp = makeOp(`mine:${srcId}`, minerBody, {
    priority: primary ? 500 : 480,
    inputs: { sourceNodeId: srcId, sourceRate: 5, crew: { walk, body: minerBody, spawnNodeId: "spawn:E1S24" } },
    score: { gives: [{ good: "energy", at: srcId, rate: 5 }] }
  });
  const haulOp = makeOp(`haul:${srcId}->spawn:E1S24`, HAULER, {
    target: 5,
    priority: primary ? 400 : 380,
    inputs: {
      supply: { at: srcId, rate: 5 },
      toNodeId: "spawn:E1S24",
      dist: walk + 1,
      crew: { walk, body: HAULER, spawnNodeId: "spawn:E1S24" }
    },
    score: { gives: [{ good: "energy", at: "spawn:E1S24", rate: 5 }] }
  });
  const upOp = makeOp("upgrade:ctrl:home", UPGRADER, {
    target: 2,
    priority: 100,
    inputs: { supply: { at: "ctrl:home", rate: 4 } },
    score: { gives: [{ good: "control", at: "ctrl:home", rate: 4 }] }
  });
  const ops = includeUpgrade ? [mineOp, haulOp, upOp] : [mineOp, haulOp];
  const creeps = [
    ...(opts.miner ? [opts.miner] : []),
    ...Array.from({ length: haulsHave }, () => makeCreep(haulOp.id, HAULER, { ttl: 1400 }))
  ];
  const graph: any = {
    tick: 500,
    roomName: "E1S24",
    rooms: { E1S24: { creeps, energyAvailable: energy, energyCapacityAvailable: 550 } },
    relayNodes: [],
    sourceNodes: [],
    raids: {},
    damagedRoads: [],
    openSites: [],
    nodes: {
      [srcId]: {
        id: srcId,
        kind: "source",
        room: "E2S23",
        x: 20,
        y: 20,
        bufferedEnergy,
        controllerNodeId: "ctrl:far"
      },
      "ctrl:far": { id: "ctrl:far", kind: "controller", room: "E2S23", owned: false, reservedUntil: 0 },
      "ctrl:home": { id: "ctrl:home", kind: "controller", room: "E1S24", owned: true }
    },
    spawnNode: {
      id: "spawn:E1S24",
      bufferedEnergy: 0,
      edges: { [srcId]: { dist: walk, steps: walk, roaded } },
      walks: { Spawn1: { [srcId]: walk } }
    },
    controllerNode: { id: "ctrl:home", bufferedEnergy: 0 }
  };
  return pickSpawn(graph, { ops, expectedMinedEt: 5 } as any);
}

describe("LH2: haulers wait until their far miner ETA matches hauler ETA", () => {
  it("does not hire the first hauler via keep-producers-alive while a slow far miner is spawning", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { spawning: true });
    const pick = pickFor({ miner });
    assert.notEqual(pick?.op?.id, "haul:src:far->spawn:E1S24");
  });

  it("does not hire extra haulers via expand while the slow far miner is still far from arrival", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { ttl: CREEP_LIFE - 100 });
    const pick = pickFor({ miner, haulsHave: 1, includeUpgrade: false });
    assert.isNull(pick?.op ?? null);
  });

  it("hires the hauler once the miner's remaining walk ETA drops to the hauler's spawn+walk ETA", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { ttl: CREEP_LIFE - 186, room: "E1S23", x: 25, y: 25 });
    const pick = pickFor({ miner });
    assert.equal(pick?.op?.id, "haul:src:far->spawn:E1S24");
    assert.equal(pick?.rule, "keep-producers-alive");
  });

  it("hires immediately when the source already has buffered energy", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { spawning: true });
    const pick = pickFor({ miner, bufferedEnergy: 50 });
    assert.equal(pick?.op?.id, "haul:src:far->spawn:E1S24");
    assert.equal(pick?.rule, "keep-producers-alive");
  });

  it("hires immediately when a fast 1:1 miner will arrive before the hauler", () => {
    const miner = makeCreep("mine:src:far", MINER_FAST, { spawning: true });
    const pick = pickFor({ miner, minerBody: MINER_FAST });
    assert.equal(pick?.op?.id, "haul:src:far->spawn:E1S24");
    assert.equal(pick?.rule, "keep-producers-alive");
  });

  it("hires immediately when the miner is already beside the source", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { ttl: CREEP_LIFE - 5, room: "E2S23", x: 21, y: 20 });
    const pick = pickFor({ miner });
    assert.equal(pick?.op?.id, "haul:src:far->spawn:E1S24");
    assert.equal(pick?.rule, "keep-producers-alive");
  });

  it("uses roaded miner pace when the edge to the source is paved", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { ttl: CREEP_LIFE - 80 });
    const pickUnpaved = pickFor({ miner, roaded: false, includeUpgrade: false });
    const pickRoaded = pickFor({ miner, roaded: true, includeUpgrade: false });
    assert.isNull(pickUnpaved?.op ?? null);
    assert.equal(pickRoaded?.op?.id, "haul:src:far->spawn:E1S24");
  });

  it("holds back haulers on a slow miner whose age exceeded totalWalk when still in the home room", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { ttl: CREEP_LIFE - 400, room: "E1S24", x: 26, y: 34 });
    const pick = pickFor({ miner, includeUpgrade: false });
    assert.isNull(pick?.op ?? null);
  });

  it("does not hold back haulers on home sources", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { spawning: true });
    const pick = pickFor({ miner, walk: 15 });
    const homeGraph: any = {
      tick: 500,
      roomName: "E1S24",
      rooms: { E1S24: { creeps: [miner], energyAvailable: 550, energyCapacityAvailable: 550 } },
      relayNodes: [],
      sourceNodes: [],
      raids: {},
      damagedRoads: [],
      openSites: [],
      nodes: {
        "src:far": { id: "src:far", kind: "source", room: "E1S24", x: 20, y: 20, bufferedEnergy: 0 },
        "ctrl:home": { id: "ctrl:home", kind: "controller", room: "E1S24", owned: true }
      },
      spawnNode: {
        id: "spawn:E1S24",
        bufferedEnergy: 0,
        edges: { "src:far": { dist: 15, steps: 15, roaded: false } },
        walks: { Spawn1: { "src:far": 15 } }
      },
      controllerNode: { id: "ctrl:home", bufferedEnergy: 0 }
    };
    const homePick = pickSpawn(homeGraph, {
      ops: [
        makeOp("mine:src:far", MINER_SLOW, {
          priority: 500,
          inputs: { sourceNodeId: "src:far", sourceRate: 5, crew: { walk: 15, body: MINER_SLOW, spawnNodeId: "spawn:E1S24" } },
          score: { gives: [{ good: "energy", at: "src:far", rate: 5 }] }
        }),
        makeOp("haul:src:far->spawn:E1S24", HAULER, {
          target: 2,
          priority: 400,
          inputs: { supply: { at: "src:far", rate: 5 }, toNodeId: "spawn:E1S24", dist: 16, crew: { walk: 15, body: HAULER, spawnNodeId: "spawn:E1S24" } },
          score: { gives: [{ good: "energy", at: "spawn:E1S24", rate: 5 }] }
        })
      ],
      expectedMinedEt: 5
    } as any);
    assert.isDefined(pick);
    assert.equal(homePick?.op?.id, "haul:src:far->spawn:E1S24");
  });

  it("does not hold back replacement haulers on steady-state remote sources with an established hauler", () => {
    const miner = makeCreep("mine:src:far", MINER_SLOW, { spawning: true });
    const oldHauler = makeCreep("haul:src:far->spawn:E1S24", HAULER, { ttl: CREEP_LIFE - 200 });
    const graph: any = {
      tick: 500,
      roomName: "E1S24",
      rooms: { E1S24: { creeps: [miner, oldHauler], energyAvailable: 550, energyCapacityAvailable: 550 } },
      relayNodes: [],
      sourceNodes: [],
      raids: {},
      damagedRoads: [],
      openSites: [],
      nodes: {
        "src:far": { id: "src:far", kind: "source", room: "E2S23", x: 20, y: 20, bufferedEnergy: 0, controllerNodeId: "ctrl:far" },
        "ctrl:far": { id: "ctrl:far", kind: "controller", room: "E2S23", owned: false, reservedUntil: 0 },
        "ctrl:home": { id: "ctrl:home", kind: "controller", room: "E1S24", owned: true }
      },
      spawnNode: {
        id: "spawn:E1S24",
        bufferedEnergy: 0,
        edges: { "src:far": { dist: 108, steps: 108, roaded: false } },
        walks: { Spawn1: { "src:far": 108 } }
      },
      controllerNode: { id: "ctrl:home", bufferedEnergy: 0 }
    };
    const pick = pickSpawn(graph, {
      ops: [
        makeOp("mine:src:far", MINER_SLOW, {
          priority: 500,
          inputs: { sourceNodeId: "src:far", sourceRate: 5, crew: { walk: 108, body: MINER_SLOW, spawnNodeId: "spawn:E1S24" } },
          score: { gives: [{ good: "energy", at: "src:far", rate: 5 }] }
        }),
        makeOp("haul:src:far->spawn:E1S24", HAULER, {
          target: 5,
          priority: 400,
          inputs: { supply: { at: "src:far", rate: 5 }, toNodeId: "spawn:E1S24", dist: 109, crew: { walk: 108, body: HAULER, spawnNodeId: "spawn:E1S24" } },
          score: { gives: [{ good: "energy", at: "spawn:E1S24", rate: 5 }] }
        })
      ],
      expectedMinedEt: 5
    } as any);
    assert.equal(pick?.op?.id, "haul:src:far->spawn:E1S24");
  });
});
