import { assert } from "chai";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp, makeOp } from "../../src/ops/kinds";
import type { Op } from "../../src/ops/contract";
import { Survey, bestSite, offeredSites, paybackTicks } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W7S25";
const SPAWN_ID = `spawn:${ROOM}`;
const CTRL_ID = "ctrl:ctrl";
const SPOT = { structureType: "container" as BuildableStructureConstant, x: 24, y: 12, score: 1, forNodeId: CTRL_ID };
const tile = (p: { x: number; y: number }): number => p.x * 50 + p.y;

describe("controller overflow container site", () => {
  const globalKeys = ["CONTROLLER_STRUCTURES", "EXTENSION_ENERGY_CAPACITY", "INVADERS_ENERGY_GOAL", "CREEP_LIFE_TIME"];
  let saved: Record<string, PropertyDescriptor | undefined> = {};
  let prevGame: unknown;

  beforeEach(() => {
    saved = {};
    for (const k of globalKeys) saved[k] = Object.getOwnPropertyDescriptor(global, k);
    (global as any).CONTROLLER_STRUCTURES = C.CONTROLLER_STRUCTURES;
    (global as any).EXTENSION_ENERGY_CAPACITY = C.EXTENSION_ENERGY_CAPACITY;
    (global as any).INVADERS_ENERGY_GOAL = C.INVADERS_ENERGY_GOAL;
    (global as any).CREEP_LIFE_TIME = C.CREEP_LIFE_TIME;
    prevGame = (global as any).Game;
    (global as any).Game = {
      rooms: {
        [ROOM]: {
          name: ROOM,
          lookForAt: () => []
        }
      },
      map: {
        getRoomTerrain: () => ({ get: () => 0 })
      }
    };
  });

  afterEach(() => {
    for (const k of globalKeys) {
      const desc = saved[k];
      if (desc) Object.defineProperty(global, k, desc);
      else delete (global as any)[k];
    }
    (global as any).Game = prevGame;
  });

  function mineOps(count: number, sourceRate = 10, walk = 10, work = Math.ceil(sourceRate / 2)): Op[] {
    const out: Op[] = [];
    for (let i = 0; i < count; i++) {
      const [hire, mine] = makeCrewedOp(
        "mine",
        ROOM,
        {
          spawnNodeId: SPAWN_ID,
          sourceNodeId: `src:s${i}`,
          body: { work, carry: 1, move: 1 },
          count: 1,
          walk,
          sourceRate
        },
        { priority: 1, replaceLead: 0 }
      );
      out.push(hire, mine);
    }
    return out;
  }

  function linkToCtrl(rate: number, linkRange = 13): Op {
    return makeOp(
      "link",
      ROOM,
      {
        supply: flow("energy", SPAWN_ID, rate),
        toNodeId: CTRL_ID,
        range: linkRange
      },
      { priority: 200, replaceLead: 0 }
    );
  }

  function overflowHaul(kind: "haul" | "roadHaul", rate: number, from = SPAWN_ID, carry = 16): Op[] {
    if (kind === "roadHaul") {
      const [hire, haul] = makeCrewedOp(
        "roadHaul",
        ROOM,
        {
          spawnNodeId: SPAWN_ID,
          supply: flow("energy", from, rate),
          toNodeId: CTRL_ID,
          dist: 15,
          tiles: 15,
          count: 1,
          body: { work: 0, carry, move: Math.ceil(carry / 2) },
          walk: 0
        },
        { priority: 200, replaceLead: 0 }
      );
      return [hire, haul];
    }
    const [hire, haul] = makeCrewedOp(
      "haul",
      ROOM,
      {
        spawnNodeId: SPAWN_ID,
        supply: flow("energy", from, rate),
        toNodeId: CTRL_ID,
        dist: 15,
        count: 1,
        body: { work: 0, carry, move: carry },
        walk: 0
      },
      { priority: 200, replaceLead: 0 }
    );
    return [hire, haul];
  }

  function makeSurvey(opts: {
    rcl?: number;
    hasLink?: boolean;
    ctrlStores?: { structureType: string; pos: { x: number; y: number } }[];
    containerPositions?: Set<number>;
    occupiedPositions?: Set<number>;
    roadPositions?: Set<number>;
    openSites?: { structureType: string; pos: { roomName: string; x: number; y: number } }[];
    extensions?: { structureType: string; x: number; y: number; score: number; forNodeId: string }[];
    spawnInflowEt?: number;
    built?: Record<string, number>;
    ops?: Op[];
    budget?: number;
  }): Survey {
    const rcl = opts.rcl ?? 7;
    const budget = opts.budget ?? 5600;
    const ctrl: any = {
      id: CTRL_ID,
      kind: "controller",
      room: ROOM,
      x: 25,
      y: 10,
      stores: opts.ctrlStores ?? [],
      ...(opts.hasLink === false ? {} : { link: { pos: { x: 25, y: 12 } } })
    };
    const spawn: any = {
      id: SPAWN_ID,
      kind: "spawn",
      room: ROOM,
      x: 25,
      y: 25,
      spawns: [{ id: "sp1", pos: { x: 25, y: 25 } }],
      stores: [{ structureType: "storage", pos: { x: 25, y: 23 } }],
      link: { pos: { x: 27, y: 25 } },
      inflowEt: opts.spawnInflowEt ?? 0,
      edges: {}
    };
    return {
      graph: {
        roomName: ROOM,
        rooms: { [ROOM]: { rcl, energyCapacityAvailable: budget, creeps: [] } },
        built: opts.built ?? { container: 2, link: 3, storage: 1, spawn: 2, extension: 50, terminal: 1, tower: 2 },
        raids: {},
        openSites: opts.openSites ?? [],
        nodes: { [CTRL_ID]: ctrl, [SPAWN_ID]: spawn },
        sourceNodes: [],
        controllerNode: ctrl,
        spawnNode: spawn,
        hasStorage: true,
        containerPositions: opts.containerPositions ?? new Set<number>(),
        occupiedPositions: opts.occupiedPositions ?? new Set<number>(),
        roadPositions: opts.roadPositions ?? new Set<number>(),
        miningRoomOf: {}
      },
      placement: {
        extensions: opts.extensions ?? [],
        sourceContainers: {},
        controllerContainer: SPOT,
        controllerLink: null,
        sourceLinks: {},
        spawnLink: null,
        storage: null,
        towers: [],
        spawns: []
      },
      ops: opts.ops ?? [],
      budget
    } as unknown as Survey;
  }

  const ctrlContainers = (survey: Survey) =>
    offeredSites(survey).filter(s => s.structureType === "container" && s.forNodeId === CTRL_ID);

  it("keeps offering the controller container when no controller link exists", () => {
    const offers = ctrlContainers(makeSurvey({ hasLink: false }));
    assert.lengthOf(offers, 1);
    assert.equal(offers[0].x, SPOT.x);
    assert.equal(offers[0].y, SPOT.y);
    assert.equal(offers[0].gainEt, 1);
  });

  it("does not offer a container for a standalone controller link with no link op feeding it", () => {
    const survey = makeSurvey({
      hasLink: true,
      ops: [...mineOps(6, 14), ...overflowHaul("roadHaul", 12)]
    });
    assert.deepEqual(ctrlContainers(survey), []);
  });

  it("does not offer a container for a wired controller link with no haul or roadHaul overflow", () => {
    const survey = makeSurvey({
      hasLink: true,
      ops: [...mineOps(6, 14), linkToCtrl(60, 13)]
    });
    assert.deepEqual(ctrlContainers(survey), []);
  });

  it("does not offer a container during a transient bank burn where sustained net inflow stays within link capacity", () => {
    const survey = makeSurvey({
      rcl: 5,
      budget: 1800,
      hasLink: true,
      built: { container: 2, link: 2, storage: 1, spawn: 1, extension: 30 },
      ops: [...mineOps(2, 10), linkToCtrl(40, 20), ...overflowHaul("roadHaul", 20)]
    });
    assert.deepEqual(ctrlContainers(survey), []);
  });

  it("subtracts harvest spawn upkeep so marginal mined income below link capacity does not trigger a container, while ignoring sink spawn ops", () => {
    const link = linkToCtrl(40, 20);
    const linkRate = link.score.gives[0].rate;
    const miners = mineOps(4, linkRate / 4 + 0.1);
    const haul = overflowHaul("roadHaul", 10);
    const [upHire, upOp] = makeCrewedOp(
      "upgrade",
      ROOM,
      {
        spawnNodeId: SPAWN_ID,
        supply: flow("energy", CTRL_ID, 60),
        controllerNodeId: CTRL_ID,
        dist: 0,
        eachCap: 60,
        count: 4,
        body: { work: 15, carry: 1, move: 8 },
        walk: 10
      },
      { priority: 100, replaceLead: 0 }
    );
    const marginal = makeSurvey({
      hasLink: true,
      ops: [...miners, link, ...haul, upHire, upOp]
    });
    assert.deepEqual(ctrlContainers(marginal), []);

    const surplus = makeSurvey({
      hasLink: true,
      ops: [...mineOps(6, 10), link, ...haul, upHire, upOp]
    });
    assert.lengthOf(ctrlContainers(surplus), 1);
  });

  it("offers the controller container when a wired link has sustained overflow via roadHaul or haul", () => {
    for (const kind of ["roadHaul", "haul"] as const) {
      const survey = makeSurvey({
        hasLink: true,
        ops: [...mineOps(6, 14), linkToCtrl(60, 13), ...overflowHaul(kind, 12)]
      });
      const offers = ctrlContainers(survey);
      assert.lengthOf(offers, 1, `expected offer for ${kind}`);
      assert.equal(offers[0].structureType, "container");
      assert.equal(offers[0].x, SPOT.x);
      assert.equal(offers[0].y, SPOT.y);
      assert.isAbove(offers[0].gainEt, 0);
      assert.isAtMost(offers[0].gainEt, 1);
    }
  });

  it("counts spawnNode.inflowEt as sustained inflow when donor energy pushes past the link cap", () => {
    const survey = makeSurvey({
      hasLink: true,
      spawnInflowEt: 60,
      ops: [...mineOps(2, 10), linkToCtrl(60, 13), ...overflowHaul("roadHaul", 12)]
    });
    assert.lengthOf(ctrlContainers(survey), 1);
  });

  it("does not offer a container when one already stands or the tile is occupied", () => {
    const baseOps = [...mineOps(6, 14), linkToCtrl(60, 13), ...overflowHaul("roadHaul", 12)];
    assert.deepEqual(ctrlContainers(makeSurvey({ hasLink: true, containerPositions: new Set([tile(SPOT)]), ops: baseOps })), []);
    assert.deepEqual(
      ctrlContainers(
        makeSurvey({
          hasLink: true,
          ctrlStores: [{ structureType: "container", pos: { x: 26, y: 12 } }],
          ops: baseOps
        })
      ),
      []
    );
    assert.deepEqual(ctrlContainers(makeSurvey({ hasLink: true, occupiedPositions: new Set([tile(SPOT)]), ops: baseOps })), []);
    assert.deepEqual(
      ctrlContainers(
        makeSurvey({
          hasLink: true,
          occupiedPositions: new Set([tile(SPOT)]),
          roadPositions: new Set([tile(SPOT)]),
          openSites: [{ structureType: "container", pos: { roomName: ROOM, x: SPOT.x, y: SPOT.y } }],
          ops: baseOps
        })
      ),
      []
    );

    const withRoad = makeSurvey({
      hasLink: true,
      occupiedPositions: new Set([tile(SPOT)]),
      roadPositions: new Set([tile(SPOT)]),
      ops: baseOps
    });
    (Game as any).rooms[ROOM].lookForAt = () => [{ structureType: "road" }];
    assert.lengthOf(ctrlContainers(withRoad), 1);

    const linkSpot = { structureType: "container" as BuildableStructureConstant, x: 25, y: 12, score: 1, forNodeId: CTRL_ID };
    const collided = makeSurvey({
      hasLink: true,
      occupiedPositions: new Set([tile(linkSpot)]),
      ops: baseOps
    });
    (collided.placement as any).controllerContainer = linkSpot;
    const fallback = ctrlContainers(collided);
    assert.lengthOf(fallback, 1);
    assert.notEqual(tile(fallback[0]), tile(linkSpot));
    assert.equal(Math.max(Math.abs(fallback[0].x - 25), Math.abs(fallback[0].y - 12)), 2);
    assert.isAtMost(Math.max(Math.abs(fallback[0].x - 25), Math.abs(fallback[0].y - 10)), 3);
  });

  it("scales overflow gainEt with overflow rate and ranks behind higher-gain structures", () => {
    const small = makeSurvey({
      hasLink: true,
      ops: [...mineOps(6, 14), linkToCtrl(60, 13), ...overflowHaul("roadHaul", 2, SPAWN_ID, 4)]
    });
    const large = makeSurvey({
      hasLink: true,
      ops: [...mineOps(6, 14), linkToCtrl(60, 13), ...overflowHaul("roadHaul", 14, SPAWN_ID, 20)]
    });
    const smallOffer = ctrlContainers(small)[0];
    const largeOffer = ctrlContainers(large)[0];
    assert.isDefined(smallOffer);
    assert.isDefined(largeOffer);
    assert.isBelow(smallOffer.gainEt, largeOffer.gainEt);
    assert.isAbove(paybackTicks(smallOffer), paybackTicks(largeOffer));
    assert.isAtLeast(paybackTicks(largeOffer), 5000);

    const competing = makeSurvey({
      hasLink: true,
      built: { container: 2, link: 3, storage: 1, spawn: 2, extension: 49, terminal: 1, tower: 2 },
      extensions: [{ structureType: "extension", x: 30, y: 30, score: 1, forNodeId: SPAWN_ID }],
      ops: [...mineOps(6, 14), linkToCtrl(60, 13), ...overflowHaul("roadHaul", 14, SPAWN_ID, 20)]
    });
    const winner = bestSite(competing);
    assert.equal(winner?.structureType, "extension");
  });
});
