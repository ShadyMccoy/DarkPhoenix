/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp, makeOp } from "../../src/ops/kinds";
import { scoreHaul, scoreSpawn } from "../../src/ops/ops";
import { Survey, offeredSites, paybackTicks } from "../../src/ops/sites";
import { SOURCE_RATE } from "../../src/primitives";
import { haulerFleetFor } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CONTROLLER_STRUCTURES, SOURCE_ENERGY_CAPACITY, TERMINAL_COOLDOWN } = require("@screeps/common/lib/constants");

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

function makeHaul(
  fromId: string,
  toId: string,
  body: { work: number; carry: number; move: number },
  dist: number,
  rate = SOURCE_RATE,
  kind: "haul" | "roadHaul" = "roadHaul"
) {
  return makeCrewedOp(
    kind,
    "W1N1",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", fromId, rate),
      toNodeId: toId,
      dist,
      count: 1,
      body,
      walk: 0
    },
    { priority: 200, replaceLead: 0 }
  );
}

function makeLink(fromId: string, toId: string, rateEt: number, range = 14) {
  return [
    makeOp(
      "link",
      "W1N1",
      {
        supply: flow("energy", fromId, rateEt),
        toNodeId: toId,
        range
      },
      { priority: 200, replaceLead: 0 }
    )
  ];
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

function makeSend(toRoom = "W2N1") {
  return [
    makeOp(
      "send",
      "W1N1",
      {
        terminalNodeId: "term",
        toRoom,
        amount: 1000,
        cost: 33,
        range: 1
      },
      { priority: 50, replaceLead: 0 }
    )
  ];
}

function makeSurvey(opts: {
  rcl?: number;
  budget?: number;
  spawnLink?: boolean;
  ctrlLink?: boolean;
  hasTerminal?: boolean;
  spawnPost?: { x: number; y: number };
  ctrlDist?: number;
  sources: { id: string; x: number; y: number; dist: number; link?: boolean }[];
  ops: any[];
}): Survey {
  const {
    rcl = 6,
    budget = 2300,
    spawnLink = false,
    ctrlLink = true,
    hasTerminal = false,
    spawnPost = { x: 26, y: 24 },
    ctrlDist = 14,
    sources,
    ops
  } = opts;

  const spawn: any = {
    id: "spawn",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    stores: [{ structureType: "storage" }],
    post: spawnPost,
    link: spawnLink ? { pos: { x: 27, y: 25 } } : undefined,
    edges: { ctrl: { to: "ctrl", dist: ctrlDist, steps: ctrlDist } }
  };
  const ctrl: any = {
    id: "ctrl",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    link: ctrlLink ? { pos: { x: 25, y: 12 } } : undefined,
    edges: { spawn: { to: "spawn", dist: ctrlDist, steps: ctrlDist } }
  };
  const srcNodes: any[] = sources.map(s => ({
    id: s.id,
    kind: "source",
    room: "W1N1",
    x: s.x,
    y: s.y,
    sourceCapEt: SOURCE_RATE,
    link: s.link ? { pos: { x: s.x + 1, y: s.y } } : undefined,
    edges: { spawn: { to: "spawn", dist: s.dist, steps: s.dist } }
  }));

  const nodes: Record<string, any> = { spawn, ctrl };
  const sourceLinks: Record<string, any> = {};
  for (const s of sources) {
    if (!s.link) {
      sourceLinks[s.id] = { structureType: "link", x: s.x + 1, y: s.y, forNodeId: s.id, score: 1 };
    }
  }
  for (const s of srcNodes) nodes[s.id] = s;

  return {
    graph: {
      roomName: "W1N1",
      rooms: { W1N1: { rcl, energyCapacityAvailable: budget } },
      built: { link: (spawnLink ? 1 : 0) + (ctrlLink ? 1 : 0) + sources.filter(s => s.link).length, storage: 1 },
      openSites: [],
      nodes,
      sourceNodes: srcNodes,
      controllerNode: ctrl,
      spawnNode: spawn,
      terminalNode: hasTerminal
        ? { id: "terminal:t1", kind: "terminal", room: "W1N1", x: 24, y: 25, edges: {}, terminal: { pos: { x: 24, y: 25 } } }
        : null,
      relayNodes: [],
      raids: {},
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
      controllerLink: ctrlLink ? null : { structureType: "link", x: 25, y: 12, forNodeId: "ctrl", score: 1 },
      sourceLinks,
      spawnLink: spawnLink ? null : { structureType: "link", x: 27, y: 25, forNodeId: "spawn", score: 1 },
      storage: null,
      spawns: [],
      towers: []
    },
    ops,
    budget
  } as unknown as Survey;
}

describe("link-site-pricing (post-SRC-CTRL-LINK-DIRECT)", () => {
  let prevGame: any;

  beforeEach(() => {
    (global as any).CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
    (global as any).SOURCE_ENERGY_CAPACITY = SOURCE_ENERGY_CAPACITY;
    (global as any).TERMINAL_COOLDOWN = TERMINAL_COOLDOWN;
    prevGame = (global as any).Game;
    (global as any).Game = {
      rooms: { W1N1: { name: "W1N1", findExitTo: () => -2, find: () => [] } },
      map: { getRoomTerrain: () => ({ get: () => 0 }) }
    };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  describe("spawnLinkGainEt", () => {
    it("skips wiredSources fallback when ops already routes src.link directly to ctrl.link", () => {
      const survey = makeSurvey({
        rcl: 7,
        budget: 4300,
        ctrlDist: 12,
        sources: [{ id: "src0", x: 10, y: 10, dist: 14, link: true }],
        ops: [...makeUpgrade(30), ...makeLink("src0", "ctrl", 10, 15)]
      });
      const hub = offeredSites(survey).find(s => s.why === "core end of the wire")!;
      assert.isDefined(hub);
      // cappedUnmet = 20 -> bridge only (no wiredSources fallback for src0 since link:src0->ctrl exists)
      const expectedGain = expectedHaulCost(20, 12, 4300) - expectedTellerCost(true, 4300);
      assert.closeTo(hub.gainEt, expectedGain, 0.01);
    });

    it("still credits wiredSources fallback when src.link exists without a direct link to ctrl", () => {
      const survey = makeSurvey({
        rcl: 7,
        budget: 4300,
        ctrlDist: 12,
        sources: [{ id: "src0", x: 10, y: 10, dist: 14, link: true }],
        ops: [...makeUpgrade(30)]
      });
      const hub = offeredSites(survey).find(s => s.why === "core end of the wire")!;
      assert.isDefined(hub);
      const expectedGain =
        expectedHaulCost(30, 12, 4300) + expectedHaulCost(SOURCE_RATE, 14, 4300) - expectedTellerCost(true, 4300);
      assert.closeTo(hub.gainEt, expectedGain, 0.01);
    });

    it("does not force SOURCE_RATE steadyBridgeFlow when cappedUnmet is 0", () => {
      const filledUpgrade = makeSurvey({
        rcl: 7,
        budget: 4300,
        ctrlDist: 12,
        sources: [{ id: "src0", x: 10, y: 10, dist: 14, link: true }],
        ops: [...makeUpgrade(10), ...makeLink("src0", "ctrl", 10, 15)]
      });
      const hub = offeredSites(filledUpgrade).find(s => s.why === "core end of the wire")!;
      assert.isDefined(hub);
      assert.closeTo(hub.gainEt, 0.3, 0.001);
    });
  });

  describe("sourceLinks tax deduction and payback floor", () => {
    const SRC_TAX = SOURCE_ENERGY_CAPACITY / 300 / 33;

    it("keeps the 3% tax deduction and rejects low-gain links even when spawn.link && ctrl.link exist", () => {
      const cases = [
        {
          name: "RCL6 with spawn->ctrl link hop (protects terminal payback ordering)",
          opts: {
            rcl: 6,
            spawnLink: true,
            ctrlLink: true,
            ops: [...makeHaul("src0", "spawn", { work: 0, carry: 6, move: 4 }, 10), ...makeLink("spawn", "ctrl", 10, 15)]
          }
        },
        {
          name: "RCL8 room",
          opts: {
            rcl: 8,
            spawnLink: true,
            ctrlLink: true,
            ops: [...makeHaul("src0", "spawn", { work: 0, carry: 6, move: 4 }, 10), ...makeLink("spawn", "ctrl", 15, 15)]
          }
        },
        {
          name: "exporting room with send op",
          opts: {
            rcl: 7,
            spawnLink: true,
            ctrlLink: true,
            ops: [
              ...makeHaul("src0", "spawn", { work: 0, carry: 6, move: 4 }, 10),
              ...makeLink("spawn", "ctrl", 10, 15),
              ...makeSend()
            ]
          }
        },
        {
          name: "no spawn.link",
          opts: {
            rcl: 6,
            spawnLink: false,
            ctrlLink: true,
            ops: [...makeHaul("src0", "spawn", { work: 0, carry: 6, move: 4 }, 10)]
          }
        },
        {
          name: "source hauls directly to ctrl",
          opts: {
            rcl: 6,
            spawnLink: true,
            ctrlLink: true,
            ops: [...makeHaul("src0", "ctrl", { work: 0, carry: 6, move: 4 }, 10), ...makeLink("spawn", "ctrl", 10, 15)]
          }
        }
      ];
      for (const c of cases) {
        const survey = makeSurvey({
          budget: 2300,
          sources: [{ id: "src0", x: 15, y: 25, dist: 10 }],
          ...c.opts
        });
        const offer = offeredSites(survey).find(s => s.why === "no haulers from this source");
        assert.isUndefined(offer, `${c.name}: 0.03 e/t link (${(500 / 1500 - SRC_TAX).toFixed(3)}) must be rejected`);
      }
    });

    it("enforces the 0.2 e/t gain floor (<= 25,000t payback) on sourceLinks even when > 0", () => {
      // 6C6M = 600/1500 = 0.40 e/t -> 0.40 - 0.303 = 0.097 e/t (~51,562t payback) -> rejected
      // 8C8M = 800/1500 = 0.5333 e/t -> 0.5333 - 0.303 = 0.2303 e/t (~21,711t payback) -> accepted
      const survey = makeSurvey({
        rcl: 8,
        budget: 5600,
        spawnLink: true,
        ctrlLink: true,
        sources: [
          { id: "srcLow", x: 15, y: 25, dist: 10 },
          { id: "srcHigh", x: 5, y: 25, dist: 20 }
        ],
        ops: [
          ...makeHaul("srcLow", "spawn", { work: 0, carry: 6, move: 6 }, 10),
          ...makeHaul("srcHigh", "spawn", { work: 0, carry: 8, move: 8 }, 20)
        ]
      });
      const srcOffers = offeredSites(survey).filter(s => s.why === "no haulers from this source");
      assert.equal(srcOffers.length, 1);
      assert.equal(srcOffers[0].forNodeId, "srcHigh");
      assert.closeTo(srcOffers[0].gainEt, 800 / 1500 - SRC_TAX, 0.005);
      assert.isAtMost(paybackTicks(srcOffers[0]), 25_000);
    });

    it("gates < 0.2 e/t sourceLinks at RCL8 or without terminal, and allows positive gain at RCL6/7 once core links and terminal exist", () => {
      const lowOps = [
        ...makeHaul("srcLow", "spawn", { work: 0, carry: 6, move: 6 }, 10),
        ...makeHaul("srcNeg", "spawn", { work: 0, carry: 3, move: 3 }, 5)
      ];
      const sources = [
        { id: "srcLow", x: 15, y: 25, dist: 10 },
        { id: "srcNeg", x: 20, y: 25, dist: 5 }
      ];

      const rcl8WithTerm = makeSurvey({
        rcl: 8,
        budget: 5600,
        spawnLink: true,
        ctrlLink: true,
        hasTerminal: true,
        sources,
        ops: lowOps
      });
      assert.deepEqual(
        offeredSites(rcl8WithTerm).filter(s => s.why === "no haulers from this source"),
        []
      );

      for (const rcl of [6, 7]) {
        const ready = makeSurvey({
          rcl,
          budget: 2300,
          spawnLink: true,
          ctrlLink: true,
          hasTerminal: true,
          sources,
          ops: lowOps
        });
        const readyOffers = offeredSites(ready).filter(s => s.why === "no haulers from this source");
        assert.equal(readyOffers.length, 1, `RCL${rcl} with ctrl.link + spawn.link + terminal must allow gainEt > 0`);
        assert.equal(readyOffers[0].forNodeId, "srcLow");
        assert.closeTo(readyOffers[0].gainEt, 600 / 1500 - SRC_TAX, 0.005);

        const noTerm = makeSurvey({
          rcl,
          budget: 2300,
          spawnLink: true,
          ctrlLink: true,
          hasTerminal: false,
          sources,
          ops: lowOps
        });
        assert.deepEqual(
          offeredSites(noTerm).filter(s => s.why === "no haulers from this source"),
          [],
          `RCL${rcl} missing terminal must still gate < 0.2 e/t`
        );
      }
    });
  });
});
