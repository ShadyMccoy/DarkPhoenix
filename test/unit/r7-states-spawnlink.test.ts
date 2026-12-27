/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { flow, rateOf } from "../../src/ops/flow";
import { makeCrewedOp, makeOp } from "../../src/ops/kinds";
import { scoreHaul, scoreSpawn } from "../../src/ops/ops";
import { Survey, bestSite, offeredSites, paybackTicks } from "../../src/ops/sites";
import { SOURCE_RATE } from "../../src/primitives";
import { haulerFleetFor } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  CONTROLLER_STRUCTURES,
  ERR_INVALID_ARGS,
  ERR_NO_PATH,
  FIND_EXIT_LEFT,
  SOURCE_ENERGY_CAPACITY
} = require("@screeps/common/lib/constants");

function plainTerrain() {
  return { get: () => 0 };
}

function exitTilesLeft(): RoomPosition[] {
  const out: RoomPosition[] = [];
  for (let y = 1; y <= 48; y++) out.push({ x: 0, y } as RoomPosition);
  return out;
}

function expectedHaulCost(flowEt: number, walk: number, budget: number): number {
  const fleet = haulerFleetFor(flowEt, walk + 1, budget, false, false)!;
  const sp = scoreSpawn(fleet.body, 0);
  const sc = scoreHaul(fleet.body, walk + 1, sp.arrivalTtl ?? 0, flowEt);
  return fleet.count * sc.consumes.energyEt;
}

function expectedTellerCost(hasPost: boolean, budget: number): number {
  const body = hasPost
    ? { work: 0, carry: 6, move: 0 }
    : budget >= 600
    ? { work: 0, carry: 8, move: 4 }
    : { work: 0, carry: 4, move: 2 };
  const sp = scoreSpawn(body, hasPost ? 0 : 1);
  return scoreHaul(body, 2, sp.arrivalTtl ?? 0, SOURCE_RATE).consumes.energyEt;
}

function makeUpgradeOp(rateEt: number) {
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

function makeLinkToCtrl(fromId: string, range: number, rateEt: number) {
  return [
    makeOp(
      "link",
      "W1N1",
      {
        supply: flow("energy", fromId, rateEt),
        toNodeId: "ctrl",
        range
      },
      { priority: 200, replaceLead: 0 }
    )
  ];
}

function makeR7Survey(opts: {
  budget: number;
  ctrlDist: number;
  ctrlLinkPos: { x: number; y: number };
  homeSrcLinked: boolean;
  upgradeEt: number;
  linkToCtrlEt: number;
  remoteCtrlLegs: { id: string; rate: number; dist: number }[];
  obstacles?: number[];
}): Survey {
  const spawn: any = {
    id: "spawn",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    stores: [{ structureType: "storage" }],
    edges: { ctrl: { to: "ctrl", dist: opts.ctrlDist, steps: opts.ctrlDist } }
  };
  const ctrl: any = {
    id: "ctrl",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    link: { pos: opts.ctrlLinkPos },
    edges: { spawn: { to: "spawn", dist: opts.ctrlDist, steps: opts.ctrlDist } }
  };
  const homeSrc: any = {
    id: "src:home",
    kind: "source",
    room: "W1N1",
    x: 10,
    y: 10,
    sourceCapEt: SOURCE_RATE,
    link: opts.homeSrcLinked ? { pos: { x: 8, y: 9 } } : undefined,
    edges: { spawn: { to: "spawn", dist: 14, steps: 14 } }
  };
  const nodes: Record<string, any> = { spawn, ctrl, "src:home": homeSrc };
  const sourceNodes: any[] = [homeSrc];
  const ops: any[] = [
    ...makeUpgradeOp(opts.upgradeEt),
    ...(opts.linkToCtrlEt > 0 ? makeLinkToCtrl("relay:east", 24, opts.linkToCtrlEt) : [])
  ];
  for (const leg of opts.remoteCtrlLegs) {
    const remote: any = { id: leg.id, kind: "source", room: "W2N1", x: 40, y: 10 };
    nodes[leg.id] = remote;
    sourceNodes.push(remote);
    ops.push(
      ...makeCrewedOp(
        "haul",
        "W1N1",
        {
          spawnNodeId: "spawn",
          supply: flow("energy", leg.id, leg.rate),
          toNodeId: "ctrl",
          dist: leg.dist,
          count: 1,
          body: { work: 0, carry: 20, move: 20 },
          walk: 0
        },
        { priority: 300, replaceLead: 0 }
      )
    );
  }

  return {
    graph: {
      roomName: "W1N1",
      rooms: { W1N1: { rcl: 7, energyCapacityAvailable: opts.budget } },
      built: { link: 3, storage: 1 },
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
      obstaclePositions: new Set<number>(opts.obstacles ?? []),
      roadPositions: new Set<number>()
    },
    placement: {
      extensions: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: null,
      sourceLinks: {},
      spawnLink: { structureType: "link", x: 23, y: 25, forNodeId: "spawn", score: 1 },
      storage: null,
      spawns: [],
      towers: []
    },
    ops,
    budget: opts.budget
  } as unknown as Survey;
}

describe("R7-STATES v2: ctrlLinkSharedCapEt-bounded spawnLink pricing", () => {
  let prevRooms: any;
  let prevMap: any;

  beforeEach(() => {
    (global as any).CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
    (global as any).ERR_INVALID_ARGS = ERR_INVALID_ARGS;
    (global as any).ERR_NO_PATH = ERR_NO_PATH;
    (global as any).FIND_EXIT_LEFT = FIND_EXIT_LEFT;
    (global as any).SOURCE_ENERGY_CAPACITY = SOURCE_ENERGY_CAPACITY;
    prevRooms = Game.rooms;
    prevMap = Game.map;
    (Game as any).rooms = {
      W1N1: {
        name: "W1N1",
        findExitTo: (rn: string) => (rn === "W2N1" ? FIND_EXIT_LEFT : ERR_NO_PATH),
        find: (dir: number) => (dir === FIND_EXIT_LEFT ? exitTilesLeft() : [])
      }
    };
    (Game as any).map = { getRoomTerrain: () => plainTerrain() };
  });

  afterEach(() => {
    (Game as any).rooms = prevRooms;
    (Game as any).map = prevMap;
  });

  it("prices spawnLink from ctrlLink headroom on 3x3-rcl7 shape (br=[], src0.link, low relay inflow) and beats relay(2,10)", () => {
    const survey = makeR7Survey({
      budget: 4300,
      ctrlDist: 12,
      ctrlLinkPos: { x: 23, y: 12 },
      homeSrcLinked: true,
      upgradeEt: 65,
      linkToCtrlEt: 30,
      remoteCtrlLegs: [{ id: "src:west", rate: 10, dist: 32 }]
    });
    const offers = offeredSites(survey);
    const hub = offers.find(s => s.why === "core end of the wire")!;
    const relay = offers.find(s => s.why === "relay shortens remote hauls")!;
    assert.isDefined(hub);
    assert.isDefined(relay);

    const actualLink = survey.ops.filter(o => o.kind === "link").reduce((s, o) => s + rateOf(o.score, "energy"), 0);
    const ctrlLinkSharedCapEt = 60;
    const projectedRelayCtrl = 10;
    const expectedFlow = Math.max(SOURCE_RATE, ctrlLinkSharedCapEt - actualLink - projectedRelayCtrl);
    const expectedGain =
      expectedHaulCost(expectedFlow, 12, 4300) +
      expectedHaulCost(SOURCE_RATE, 14, 4300) -
      expectedTellerCost(false, 4300);
    assert.closeTo(hub.gainEt, expectedGain, 0.01);

    const chosen = bestSite(survey, offers);
    assert.equal(
      chosen?.why,
      "core end of the wire",
      `relay (${relay.gainEt.toFixed(3)}) stole link #4/4 from spawnLink (${hub.gainEt.toFixed(3)})`
    );
    assert.isBelow(paybackTicks(hub), paybackTicks(relay));
  });

  it("keeps westRelay ahead of spawnLink on 3x3v2-rcl7-ss shape (br=[], east+south relays + projected west relay fill ctrlLink)", () => {
    const survey = makeR7Survey({
      budget: 5100,
      ctrlDist: 10,
      ctrlLinkPos: { x: 23, y: 14 },
      homeSrcLinked: false,
      upgradeEt: 79.1,
      linkToCtrlEt: 30,
      remoteCtrlLegs: [
        { id: "src:w1", rate: 10, dist: 45 },
        { id: "src:w2", rate: 10, dist: 64 },
        { id: "src:w3", rate: 10, dist: 84 }
      ]
    });
    const offers = offeredSites(survey);
    const hub = offers.find(s => s.why === "core end of the wire")!;
    const relay = offers.find(s => s.why === "relay shortens remote hauls")!;
    assert.isDefined(hub);
    assert.isDefined(relay);

    assert.closeTo(hub.gainEt, 0.3, 0.01);
    const chosen = bestSite(survey, offers);
    assert.equal(
      chosen?.why,
      "relay shortens remote hauls",
      `spawnLink (${hub.gainEt.toFixed(3)}) stole link #4/4 from westRelay (${relay.gainEt.toFixed(3)})`
    );
    assert.isBelow(paybackTicks(relay), paybackTicks(hub));
  });

  it("caps steadyBridgeFlow by ctrlLinkSharedCapEt when obstacles reduce open upgrade spots", () => {
    // Block 6 of 8 tiles around ctrlLink(23,12), leaving 2 spots => sharedCap = 30 e/t.
    const obstacles = [
      22 * 50 + 11,
      23 * 50 + 11,
      24 * 50 + 11,
      22 * 50 + 12,
      24 * 50 + 12,
      22 * 50 + 13
    ];
    const survey = makeR7Survey({
      budget: 4800,
      ctrlDist: 12,
      ctrlLinkPos: { x: 23, y: 12 },
      homeSrcLinked: false,
      upgradeEt: 90,
      linkToCtrlEt: 0,
      remoteCtrlLegs: [],
      obstacles
    });
    const hub = offeredSites(survey).find(s => s.why === "core end of the wire")!;
    assert.isDefined(hub);
    const expectedGain = expectedHaulCost(30, 12, 4800) - expectedTellerCost(false, 4800);
    assert.closeTo(hub.gainEt, expectedGain, 0.01);
  });

  it("keeps RCL8 spawnLink bounded by steady-state upgrade cap instead of inflating", () => {
    const survey = makeR7Survey({
      budget: 5600,
      ctrlDist: 12,
      ctrlLinkPos: { x: 23, y: 12 },
      homeSrcLinked: true,
      upgradeEt: 15,
      linkToCtrlEt: 15,
      remoteCtrlLegs: [{ id: "src:west", rate: 10, dist: 35 }]
    });
    survey.graph.rooms.W1N1.rcl = 8;
    const hub = offeredSites(survey).find(s => s.why === "core end of the wire")!;
    assert.isDefined(hub);
    const expectedGain =
      expectedHaulCost(SOURCE_RATE, 12, 5600) +
      expectedHaulCost(SOURCE_RATE, 14, 5600) -
      expectedTellerCost(false, 5600);
    assert.closeTo(hub.gainEt, expectedGain, 0.01);
  });
});
