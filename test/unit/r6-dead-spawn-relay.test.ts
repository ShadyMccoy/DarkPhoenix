/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { scoreHaul, scoreSpawn } from "../../src/ops/ops";
import { Survey, bestSite, offeredSites, paybackTicks } from "../../src/ops/sites";
import { SOURCE_RATE } from "../../src/primitives";
import { haulerFleetFor } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  CONTROLLER_STRUCTURES,
  ERR_INVALID_ARGS,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
  FIND_EXIT_LEFT,
  FIND_EXIT_RIGHT,
  FIND_EXIT_TOP,
  SOURCE_ENERGY_CAPACITY
} = require("@screeps/common/lib/constants");

function plainTerrain() {
  return { get: () => 0 };
}

function exitTilesFor(dir: number): RoomPosition[] {
  const out: RoomPosition[] = [];
  if (dir === FIND_EXIT_TOP) for (let x = 1; x <= 48; x++) out.push({ x, y: 0 } as RoomPosition);
  if (dir === FIND_EXIT_BOTTOM) for (let x = 1; x <= 48; x++) out.push({ x, y: 49 } as RoomPosition);
  if (dir === FIND_EXIT_LEFT) for (let y = 1; y <= 48; y++) out.push({ x: 0, y } as RoomPosition);
  if (dir === FIND_EXIT_RIGHT) for (let y = 1; y <= 48; y++) out.push({ x: 49, y } as RoomPosition);
  return out;
}

function makeHaul(
  fromId: string,
  toId: string,
  rate: number,
  dist: number,
  budget: number,
  priority = 200
) {
  const fleet = haulerFleetFor(rate, dist + 1, budget, false, false)!;
  const sp = scoreSpawn(fleet.body, 0);
  const sc = scoreHaul(fleet.body, dist + 1, sp.arrivalTtl ?? 0, rate);
  return makeCrewedOp(
    "haul",
    "W1N1",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", fromId, rate),
      toNodeId: toId,
      dist: dist + 1,
      count: Math.max(fleet.count, Math.ceil(rate / sc.outputEt)),
      body: fleet.body,
      walk: 0
    },
    { priority, replaceLead: 0 }
  );
}

function makeUpgrade(rateEt: number) {
  return makeCrewedOp(
    "upgrade",
    "W1N1",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", "ctrl", rateEt),
      body: { work: 15, carry: 1, move: 1 },
      count: Math.max(1, Math.ceil(rateEt / 15)),
      walk: 0,
      dist: 0,
      eachCap: 15
    },
    { priority: 100, replaceLead: 0 }
  );
}

function makeSurvey(opts: {
  rcl: number;
  budget: number;
  ctrlLink: boolean;
  spawnLink: boolean;
  homeSrcLinked?: boolean;
  upgradeEt?: number;
  bridgeRate?: number;
  remoteCtrlLegs?: { id: string; room: string; rate: number; dist: number }[];
  remoteSpawnLegs?: { id: string; room: string; rate: number; dist: number }[];
}): Survey {
  const spawn: any = {
    id: "spawn",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    stores: [{ structureType: "storage" }],
    link: opts.spawnLink ? { pos: { x: 27, y: 25 } } : undefined,
    edges: { ctrl: { to: "ctrl", dist: 12, steps: 12 } }
  };
  const ctrl: any = {
    id: "ctrl",
    kind: "controller",
    room: "W1N1",
    x: 24,
    y: 12,
    link: opts.ctrlLink ? { pos: { x: 23, y: 14 } } : undefined,
    edges: { spawn: { to: "spawn", dist: 12, steps: 12 } }
  };
  const homeSrc: any = {
    id: "src:home",
    kind: "source",
    room: "W1N1",
    x: 14,
    y: 21,
    sourceCapEt: SOURCE_RATE,
    link: opts.homeSrcLinked ? { pos: { x: 16, y: 21 } } : undefined,
    edges: { spawn: { to: "spawn", dist: 11, steps: 11 } }
  };

  const nodes: Record<string, any> = { spawn, ctrl, "src:home": homeSrc };
  const sourceNodes: any[] = [homeSrc];
  const ops: any[] = [...makeUpgrade(opts.upgradeEt ?? 45)];

  if ((opts.bridgeRate ?? 0) > 0) {
    ops.push(...makeHaul("spawn", "ctrl", opts.bridgeRate!, 12, opts.budget, 200));
  }

  for (const leg of opts.remoteCtrlLegs ?? []) {
    const remote: any = { id: leg.id, kind: "source", room: leg.room, x: 25, y: 25 };
    nodes[leg.id] = remote;
    sourceNodes.push(remote);
    ops.push(...makeHaul(leg.id, "ctrl", leg.rate, leg.dist, opts.budget, 300));
  }
  for (const leg of opts.remoteSpawnLegs ?? []) {
    const remote: any = { id: leg.id, kind: "source", room: leg.room, x: 25, y: 25 };
    nodes[leg.id] = remote;
    sourceNodes.push(remote);
    ops.push(...makeHaul(leg.id, "spawn", leg.rate, leg.dist, opts.budget, 300));
  }

  const builtLinks = (opts.ctrlLink ? 1 : 0) + (opts.spawnLink ? 1 : 0) + (opts.homeSrcLinked ? 1 : 0);

  return {
    graph: {
      roomName: "W1N1",
      rooms: { W1N1: { rcl: opts.rcl, energyCapacityAvailable: opts.budget } },
      built: { link: builtLinks, storage: 1 },
      openSites: [],
      nodes,
      sourceNodes,
      controllerNode: ctrl,
      spawnNode: spawn,
      relayNodes: [],
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      hasStorage: true,
      containerPositions: new Set<number>(),
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      roadPositions: new Set<number>()
    },
    placement: {
      extensions: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: opts.ctrlLink ? null : { structureType: "link", x: 23, y: 14, forNodeId: "ctrl", score: 1 },
      sourceLinks: {},
      spawnLink: opts.spawnLink ? null : { structureType: "link", x: 27, y: 25, forNodeId: "spawn", score: 1 },
      storage: null,
      spawns: [],
      towers: []
    },
    ops,
    budget: opts.budget
  } as unknown as Survey;
}

describe("R6-DEAD-SPAWN-RELAY-FIX: relayLegs spawn guard and RCL5/6 spawnLink deferral", () => {
  let prevRooms: any;
  let prevMap: any;

  beforeEach(() => {
    (global as any).CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
    (global as any).ERR_INVALID_ARGS = ERR_INVALID_ARGS;
    (global as any).ERR_NO_PATH = ERR_NO_PATH;
    (global as any).FIND_EXIT_TOP = FIND_EXIT_TOP;
    (global as any).FIND_EXIT_BOTTOM = FIND_EXIT_BOTTOM;
    (global as any).FIND_EXIT_LEFT = FIND_EXIT_LEFT;
    (global as any).FIND_EXIT_RIGHT = FIND_EXIT_RIGHT;
    (global as any).SOURCE_ENERGY_CAPACITY = SOURCE_ENERGY_CAPACITY;
    prevRooms = Game.rooms;
    prevMap = Game.map;
    const exits: Record<string, number> = {
      W1N2: FIND_EXIT_TOP,
      W1N0: FIND_EXIT_BOTTOM,
      W2N1: FIND_EXIT_LEFT,
      W0N1: FIND_EXIT_RIGHT
    };
    (Game as any).rooms = {
      W1N1: {
        name: "W1N1",
        findExitTo: (rn: string) => exits[rn] ?? ERR_NO_PATH,
        find: (dir: number) => exitTilesFor(dir)
      }
    };
    (Game as any).map = { getRoomTerrain: () => plainTerrain() };
  });

  afterEach(() => {
    (Game as any).rooms = prevRooms;
    (Game as any).map = prevMap;
  });

  it("skips spawn-bound relay legs at RCL < 8 when ctrl.link stands (matches planner.ts:1196)", () => {
    const r6OnlySpawnBound = makeSurvey({
      rcl: 6,
      budget: 2300,
      ctrlLink: true,
      spawnLink: true,
      remoteSpawnLegs: [
        { id: "src:n1", room: "W1N2", rate: 10, dist: 38 },
        { id: "src:n2", room: "W1N2", rate: 10, dist: 42 }
      ]
    });
    const offersNoCtrlLeg = offeredSites(r6OnlySpawnBound);
    assert.isUndefined(
      offersNoCtrlLeg.find(s => s.why === "relay shortens remote hauls"),
      "RCL6 with ctrl.link must not offer a dead spawn-bound relay"
    );

    // When both spawn-bound and ctrl-bound legs exist at RCL6, only the ctrl-bound relay is offered.
    const r6Mixed = makeSurvey({
      rcl: 6,
      budget: 2300,
      ctrlLink: true,
      spawnLink: true,
      remoteSpawnLegs: [
        { id: "src:n1", room: "W1N2", rate: 10, dist: 38 },
        { id: "src:n2", room: "W1N2", rate: 10, dist: 42 }
      ],
      remoteCtrlLegs: [
        { id: "src:e1", room: "W0N1", rate: 10, dist: 40 },
        { id: "src:e2", room: "W0N1", rate: 10, dist: 46 }
      ]
    });
    const relayMixed = offeredSites(r6Mixed).find(s => s.why === "relay shortens remote hauls");
    assert.isDefined(relayMixed);
    assert.equal(relayMixed!.forNodeId, "ctrl");
  });

  it("still allows spawn-bound relay legs at RCL8 or when ctrl.link is absent", () => {
    const r8SpawnRelay = makeSurvey({
      rcl: 8,
      budget: 5600,
      ctrlLink: true,
      spawnLink: true,
      remoteSpawnLegs: [
        { id: "src:n1", room: "W1N2", rate: 10, dist: 38 },
        { id: "src:n2", room: "W1N2", rate: 10, dist: 42 }
      ]
    });
    const r8Relay = offeredSites(r8SpawnRelay).find(s => s.why === "relay shortens remote hauls");
    assert.isDefined(r8Relay, "RCL8 must still allow spawn-bound relay offers");
    assert.equal(r8Relay!.forNodeId, "spawn");

    const r6NoCtrlLink = makeSurvey({
      rcl: 6,
      budget: 2300,
      ctrlLink: false,
      spawnLink: true,
      remoteSpawnLegs: [
        { id: "src:n1", room: "W1N2", rate: 10, dist: 38 },
        { id: "src:n2", room: "W1N2", rate: 10, dist: 42 }
      ]
    });
    const r6SpawnOnlyRelay = offeredSites(r6NoCtrlLink).find(s => s.why === "relay shortens remote hauls");
    assert.isDefined(r6SpawnOnlyRelay, "RCL6 without ctrl.link should still allow spawn-bound relay");
    assert.equal(r6SpawnOnlyRelay!.forNodeId, "spawn");
  });

  it("defers spawnLink behind competing ctrl-bound relays at RCL5/6 when !hasLinkedSrc", () => {
    for (const [rcl, budget] of [
      [5, 1800],
      [6, 2300]
    ] as const) {
      const survey = makeSurvey({
        rcl,
        budget,
        ctrlLink: true,
        spawnLink: false,
        homeSrcLinked: false,
        upgradeEt: 45,
        bridgeRate: 28.7,
        remoteCtrlLegs: [
          { id: "src:s1", room: "W1N0", rate: 10, dist: 44 },
          { id: "src:s2", room: "W1N0", rate: 10, dist: 50 }
        ]
      });
      const offers = offeredSites(survey);
      const hub = offers.find(s => s.why === "core end of the wire");
      const relay = offers.find(s => s.why === "relay shortens remote hauls");
      assert.isDefined(hub);
      assert.isDefined(relay);
      assert.equal(hub!.gainEt, 0.2, `RCL${rcl} spawnLink should be discounted below RELAY_MIN_SCORE`);
      assert.isBelow(paybackTicks(relay!), paybackTicks(hub!));
      assert.equal(bestSite(survey, offers)?.why, "relay shortens remote hauls");
    }
  });

  it("does not defer spawnLink at RCL7 or at RCL6 once a home source link stands", () => {
    const r6WithSrcLink = makeSurvey({
      rcl: 6,
      budget: 2300,
      ctrlLink: true,
      spawnLink: false,
      homeSrcLinked: true,
      upgradeEt: 45,
      bridgeRate: 28.7,
      remoteCtrlLegs: [{ id: "src:s1", room: "W1N0", rate: 10, dist: 44 }]
    });
    const r6Hub = offeredSites(r6WithSrcLink).find(s => s.why === "core end of the wire")!;
    assert.isAbove(r6Hub.gainEt, 0.3);

    const r7NoSrcLink = makeSurvey({
      rcl: 7,
      budget: 5600,
      ctrlLink: true,
      spawnLink: false,
      homeSrcLinked: false,
      upgradeEt: 60,
      bridgeRate: 28.7,
      remoteCtrlLegs: [{ id: "src:s1", room: "W1N0", rate: 10, dist: 44 }]
    });
    const r7Hub = offeredSites(r7NoSrcLink).find(s => s.why === "core end of the wire")!;
    assert.isAbove(r7Hub.gainEt, 0.3);
  });
});
