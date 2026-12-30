/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Survey, bestSite } from "../../src/ops/sites";
import { SOURCE_RATE } from "../../src/primitives";
import { haulerBodyFor } from "../../src/sizing";
import { scoreHaul, scoreSpawn } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CONTROLLER_STRUCTURES, SOURCE_ENERGY_CAPACITY } = require("@screeps/common/lib/constants");

function bridgeHaulOps(fromId: string, toId: string, dist: number, rate: number, budget: number) {
  const body = haulerBodyFor(rate, dist + 1, budget, false, false)!;
  const score = scoreHaul(body, dist + 1, scoreSpawn(body, 0).arrivalTtl ?? 0, rate);
  const count = Math.max(1, Math.ceil(rate / score.outputEt));
  return makeCrewedOp(
    "haul",
    "W0N0",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", fromId, rate),
      toNodeId: toId,
      body,
      count,
      walk: 0,
      dist: dist + 1
    },
    { priority: 200, replaceLead: 0 }
  );
}

function makeSurvey(opts: {
  rcl?: number;
  budget?: number;
  hasStorage?: boolean;
  spawnStores?: object[];
  spawnPost?: { x: number; y: number };
  ctrlLink?: boolean;
  ctrlPos?: { x: number; y: number };
  ctrlDist?: number;
  sources?: { id: string; x: number; y: number; dist: number; link?: boolean }[];
  includeBridge?: boolean;
  bridgeRate?: number;
  includeSourceHauls?: boolean;
}): Survey {
  const {
    rcl = 5,
    budget = 1800,
    hasStorage = true,
    spawnStores = [],
    spawnPost,
    ctrlLink = false,
    ctrlPos = { x: 25, y: 8 },
    ctrlDist = 16,
    sources = [
      { id: "src0", x: 10, y: 24, dist: 15 },
      { id: "src1", x: 40, y: 24, dist: 15 }
    ],
    includeBridge = false,
    bridgeRate = SOURCE_RATE,
    includeSourceHauls = true
  } = opts;

  const spawn: any = {
    id: "spawn",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 24,
    stores: spawnStores,
    post: spawnPost,
    edges: { ctrl: { to: "ctrl", dist: ctrlDist, steps: ctrlDist } }
  };
  const ctrl: any = {
    id: "ctrl",
    kind: "controller",
    room: "W0N0",
    x: ctrlPos.x,
    y: ctrlPos.y,
    link: ctrlLink ? { pos: { x: ctrlPos.x, y: ctrlPos.y + 2 } } : undefined,
    edges: { spawn: { to: "spawn", dist: ctrlDist, steps: ctrlDist } }
  };
  const srcNodes: any[] = sources.map(s => ({
    id: s.id,
    kind: "source",
    room: "W0N0",
    x: s.x,
    y: s.y,
    sourceCapEt: SOURCE_RATE,
    link: s.link ? { pos: { x: s.x + (s.x < 25 ? 2 : -2), y: s.y } } : undefined,
    edges: { spawn: { to: "spawn", dist: s.dist, steps: s.dist } }
  }));

  const nodes: Record<string, any> = { spawn, ctrl };
  for (const s of srcNodes) nodes[s.id] = s;

  const ops: any[] = [];
  if (includeSourceHauls) {
    for (const s of sources) {
      if (!s.link) ops.push(...bridgeHaulOps(s.id, "spawn", s.dist, SOURCE_RATE, budget));
    }
  }
  if (includeBridge) {
    ops.push(...bridgeHaulOps("spawn", "ctrl", ctrlDist, bridgeRate, budget));
  }

  const sourceLinks: Record<string, any> = {};
  for (const s of sources) {
    if (!s.link) {
      sourceLinks[s.id] = {
        structureType: "link",
        x: s.x + (s.x < 25 ? 2 : -2),
        y: s.y,
        forNodeId: s.id,
        score: 1
      };
    }
  }

  const builtLinks = (ctrlLink ? 1 : 0) + sources.filter(s => s.link).length;
  return {
    graph: {
      roomName: "W0N0",
      raids: {},
      rooms: { W0N0: { rcl, energyCapacityAvailable: budget } },
      built: { link: builtLinks, storage: hasStorage ? 1 : 0 },
      openSites: [],
      nodes,
      sourceNodes: srcNodes,
      controllerNode: ctrl,
      spawnNode: spawn,
      relayNodes: [],
      hasStorage,
      containerPositions: new Set<number>(),
      occupiedPositions: new Set<number>(),
      roadPositions: new Set<number>()
    },
    placement: {
      extensions: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: ctrlLink
        ? null
        : { structureType: "link", x: ctrlPos.x, y: ctrlPos.y + 2, forNodeId: "ctrl", score: 1 },
      sourceLinks,
      spawnLink: { structureType: "link", x: 27, y: 24, forNodeId: "spawn", score: 1 },
      storage: null,
      towers: [],
      spawns: []
    },
    ops,
    budget
  } as unknown as Survey;
}

describe("core spawnLink site pricing", () => {
  beforeEach(() => {
    (global as any).CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
    (global as any).SOURCE_ENERGY_CAPACITY = SOURCE_ENERGY_CAPACITY;
  });

  it("ranks controllerLink ahead of spawnLink when neither ctrl.link nor any home src.link exists", () => {
    const site = bestSite(makeSurvey({ ctrlLink: false, spawnPost: { x: 26, y: 25 }, includeBridge: true }));
    assert.isNotNull(site);
    assert.equal(site!.structureType, "link");
    assert.equal(site!.why, "wire to the controller");
  });

  it("keeps spawnLink at 0 when ctrl.link stands without a bank store, so profitable sourceLinks beat it", () => {
    const site = bestSite(
      makeSurvey({
        ctrlLink: true,
        hasStorage: false,
        spawnStores: [],
        sources: [
          { id: "src0", x: 5, y: 24, dist: 20 },
          { id: "src1", x: 45, y: 24, dist: 20 }
        ],
        includeBridge: true
      })
    );
    assert.isNotNull(site);
    assert.equal(site!.structureType, "link");
    assert.equal(site!.why, "no haulers from this source");
  });

  it("does not credit unlinked home src->spawn hauls, and floors spawnLink at 0.3 when cappedUnmet is 0", () => {
    const unlinkedNoBridge = bestSite(
      makeSurvey({
        rcl: 5,
        budget: 1800,
        ctrlLink: true,
        spawnPost: { x: 26, y: 25 },
        includeBridge: false
      })
    );
    assert.isNotNull(unlinkedNoBridge);
    assert.equal(unlinkedNoBridge!.structureType, "link");
    assert.equal(unlinkedNoBridge!.why, "core end of the wire");
    assert.equal(unlinkedNoBridge!.gainEt, 0.3);

    const oneLinkedNoBridge = bestSite(
      makeSurvey({
        rcl: 6,
        budget: 1800,
        ctrlLink: true,
        spawnPost: { x: 26, y: 25 },
        sources: [
          { id: "src0", x: 10, y: 24, dist: 15, link: true },
          { id: "src1", x: 40, y: 24, dist: 15 }
        ],
        includeBridge: false
      })
    );
    assert.isNotNull(oneLinkedNoBridge);
    assert.equal(oneLinkedNoBridge!.structureType, "link");
    assert.equal(oneLinkedNoBridge!.why, "core end of the wire");
    assert.closeTo(oneLinkedNoBridge!.gainEt, 0.3, 0.01);
  });

  it("uses live bridge haul cost when active and deducts higher teller upkeep when no post exists", () => {
    const withPost = bestSite(
      makeSurvey({
        rcl: 6,
        budget: 1800,
        ctrlLink: true,
        spawnPost: { x: 26, y: 25 },
        includeBridge: true,
        bridgeRate: 20
      })
    );
    const noPost = bestSite(
      makeSurvey({
        rcl: 6,
        budget: 1800,
        ctrlLink: true,
        spawnPost: undefined,
        includeBridge: true,
        bridgeRate: 20
      })
    );
    assert.equal(withPost!.why, "core end of the wire");
    assert.equal(noPost!.why, "core end of the wire");
    assert.closeTo(withPost!.gainEt, 0.733, 0.01);
    assert.closeTo(withPost!.gainEt - noPost!.gainEt, 0.2, 0.01);
  });

  it("prices standing home source links without forcing bridge flow when cappedUnmet is 0, and floors unprofitable sites at 0.3", () => {
    const linked = bestSite(
      makeSurvey({
        rcl: 7,
        budget: 1800,
        ctrlLink: true,
        spawnPost: { x: 26, y: 25 },
        sources: [
          { id: "src0", x: 10, y: 24, dist: 15, link: true },
          { id: "src1", x: 40, y: 24, dist: 15, link: true }
        ],
        includeSourceHauls: false,
        includeBridge: false
      })
    );
    assert.equal(linked!.why, "core end of the wire");
    assert.closeTo(linked!.gainEt, 0.733, 0.01);

    const tiny = bestSite(
      makeSurvey({
        rcl: 5,
        budget: 1800,
        ctrlLink: true,
        ctrlPos: { x: 25, y: 22 },
        ctrlDist: 2,
        sources: [],
        spawnPost: { x: 26, y: 25 },
        includeSourceHauls: false,
        includeBridge: false
      })
    );
    assert.equal(tiny!.why, "core end of the wire");
    assert.equal(tiny!.gainEt, 0.3);
  });
});
