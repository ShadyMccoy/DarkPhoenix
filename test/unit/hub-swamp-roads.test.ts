/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { offeredSites, paybackTicks } from "../../src/ops/sites";
import type { NodeGraph, Op } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

type Pt = { x: number; y: number };

function installGlobals(roomName: string, isSwamp: (x: number, y: number) => boolean) {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = ["Game", "RoomPosition", ...Object.keys(C)];
  for (const k of keys) saved[k] = g[k];
  for (const k of Object.keys(C)) g[k] = C[k];
  g.RoomPosition = class MockRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  const terrain = {
    get: (x: number, y: number) => (isSwamp(x, y) ? C.TERRAIN_MASK_SWAMP : 0)
  };
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      [roomName]: {
        name: roomName,
        lookForAt: () => []
      }
    },
    map: {
      getRoomTerrain: () => terrain
    }
  };
  return () => {
    for (const k of keys) g[k] = saved[k];
  };
}

function makeSurvey(opts: {
  room?: string;
  spawnPos: Pt;
  storagePos: Pt;
  termPos?: Pt | null;
  tellerPost?: Pt | null;
  hasStorage?: boolean;
  roadPositions?: Pt[];
  ops?: Op[];
}) {
  const room = opts.room ?? "W1N0";
  const hasStorage = opts.hasStorage ?? true;
  const termPos = opts.termPos === undefined ? null : opts.termPos;
  const spawnNode: any = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: opts.spawnPos.x,
    y: opts.spawnPos.y,
    bufferedEnergy: 0,
    spawns: [{ pos: { x: opts.spawnPos.x, y: opts.spawnPos.y, roomName: room } }],
    stores: hasStorage
      ? [{ structureType: C.STRUCTURE_STORAGE, pos: { x: opts.storagePos.x, y: opts.storagePos.y, roomName: room } }]
      : [],
    edges: {}
  };
  const nodes: Record<string, any> = { [spawnNode.id]: spawnNode };
  let termNode: any = null;
  if (termPos) {
    termNode = {
      id: `terminal:${room}`,
      kind: "terminal",
      room,
      x: termPos.x,
      y: termPos.y,
      bufferedEnergy: 0,
      stores: [],
      terminal: { pos: { x: termPos.x, y: termPos.y, roomName: room } },
      edges: {}
    };
    nodes[termNode.id] = termNode;
  }
  const roadSet = new Set<number>((opts.roadPositions ?? []).map(p => p.x * 50 + p.y));
  const occupied = new Set<number>([opts.spawnPos.x * 50 + opts.spawnPos.y]);
  if (hasStorage) occupied.add(opts.storagePos.x * 50 + opts.storagePos.y);
  if (termPos) occupied.add(termPos.x * 50 + termPos.y);
  const graph: NodeGraph = {
    tick: 1000,
    roomName: room,
    rooms: { [room]: { rcl: 8, energyAvailable: 12900, energyCapacityAvailable: 12900, creeps: [] } },
    spawnNode,
    controllerNode: {
      id: `ctrl:${room}`,
      kind: "controller",
      room,
      x: 25,
      y: 40,
      owned: true,
      controller: { level: 8 },
      edges: {}
    } as any,
    terminalNode: termNode,
    terminalPosition: termPos ? { x: termPos.x, y: termPos.y } : undefined,
    sourceNodes: [],
    controllerNodes: [],
    relayNodes: [],
    banks: [],
    nodes,
    built: { extension: 60, storage: hasStorage ? 1 : 0, spawn: 1, tower: 2, link: 3, container: 3, terminal: termPos ? 1 : 0 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: occupied,
    obstaclePositions: new Set<number>(),
    roadPositions: roadSet,
    containerPositions: new Set<number>(),
    hasStorage,
    spawnCount: 1
  } as any;
  const placement: any = {
    extensions: [],
    sacs: [],
    spawns: [],
    towers: [],
    sourceContainers: {},
    sourceLinks: {},
    storage: hasStorage ? opts.storagePos : null,
    terminal: termPos,
    tellerPost: opts.tellerPost ?? null,
    spawnLink: null,
    controllerLink: null
  };
  return { graph, placement, ops: opts.ops ?? [], budget: 12900 };
}

function makeHubOps(room: string, termLoadEt = 0.136, fillEt = 0.276, tellEt = 0.135): Op[] {
  const ops: any[] = [];
  const add = (id: string, kind: string, inputs: any, energyEt: number) => {
    ops.push({
      id,
      kind,
      room,
      target: 1,
      priority: 70,
      inputs,
      score: { ok: true, gives: [], energyEt, spawnPartsEt: 0.01, cpuPerTick: 0.05 }
    });
    ops.push({
      id: `spawn:${id}`,
      kind: "spawn",
      room,
      target: 1,
      priority: 70,
      inputs: {},
      score: { ok: true, gives: [], energyEt, spawnPartsEt: 0.01, cpuPerTick: 0.01 }
    });
  };
  if (termLoadEt > 0) {
    add(
      `haul:spawn:${room}->terminal:${room}`,
      "haul",
      { spawnNodeId: `spawn:${room}`, supply: { good: "energy", at: `spawn:${room}`, rate: 17 }, toNodeId: `terminal:${room}` },
      termLoadEt
    );
  }
  if (fillEt > 0) {
    add(`fill:spawn:${room}`, "fill", { spawnNodeId: `spawn:${room}` }, fillEt);
  }
  if (tellEt > 0) {
    add(
      `haul:spawn:${room}->spawn:${room}`,
      "haul",
      { spawnNodeId: `spawn:${room}`, supply: { good: "energy", at: `spawn:${room}`, rate: 10 }, toNodeId: `spawn:${room}` },
      tellEt
    );
  }
  return ops;
}

const sortPts = (pts: Pt[] = []) =>
  pts.map(t => `${t.x},${t.y}`).sort();

describe("hubSwampRoads: pave unroaded swamp midpoints inside the hub core", () => {
  it("offers both swamp midpoints (storage<->terminal and storage<->spawn) in W1N0-like geometry and skips plain/occupied/paved tiles", () => {
    const restore = installGlobals("W1N0", (_x, y) => y >= 31 && y <= 33);
    try {
      const survey = makeSurvey({
        room: "W1N0",
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: { x: 27, y: 33 },
        tellerPost: { x: 28, y: 32 },
        roadPositions: [{ x: 30, y: 32 }, { x: 28, y: 34 }, { x: 29, y: 34 }],
        ops: makeHubOps("W1N0")
      });
      const offers = offeredSites(survey);
      const hub = offers.find(o => o.structureType === C.STRUCTURE_ROAD && o.id === "W1N0:hub:swamp");
      assert.isOk(hub, "expected W1N0:hub:swamp road offer");
      assert.deepEqual(sortPts(hub!.tiles), ["28,33", "29,32"]);
      assert.equal(hub!.cost, 3000);
      assert.isAbove(hub!.gainEt, 0);
      assert.isTrue(Number.isFinite(paybackTicks(hub!)));
    } finally {
      restore();
    }
  });

  it("offers only the remaining unroaded swamp midpoint when one is already paved", () => {
    const restore = installGlobals("W1N0", (_x, y) => y >= 31 && y <= 33);
    try {
      const survey = makeSurvey({
        room: "W1N0",
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: { x: 27, y: 33 },
        tellerPost: { x: 28, y: 32 },
        roadPositions: [{ x: 29, y: 32 }],
        ops: makeHubOps("W1N0")
      });
      const hub = offeredSites(survey).find(o => o.id === "W1N0:hub:swamp");
      assert.isOk(hub);
      assert.deepEqual(sortPts(hub!.tiles), ["28,33"]);
      assert.equal(hub!.cost, 1500);
    } finally {
      restore();
    }
  });

  it("offers both swamp midpoints in a rotated W0N1-like core square", () => {
    const restore = installGlobals("W0N1", (_x, y) => y >= 18 && y <= 20);
    try {
      const survey = makeSurvey({
        room: "W0N1",
        spawnPos: { x: 29, y: 20 },
        storagePos: { x: 31, y: 20 },
        termPos: { x: 31, y: 18 },
        tellerPost: { x: 30, y: 19 },
        ops: makeHubOps("W0N1")
      });
      const hub = offeredSites(survey).find(o => o.id === "W0N1:hub:swamp");
      assert.isOk(hub);
      assert.deepEqual(sortPts(hub!.tiles), ["30,20", "31,19"]);
      assert.equal(hub!.cost, 3000);
    } finally {
      restore();
    }
  });

  it("emits no hub road offer on plain tiles", () => {
    const restore = installGlobals("W1N1", () => false);
    try {
      const survey = makeSurvey({
        room: "W1N1",
        spawnPos: { x: 25, y: 25 },
        storagePos: { x: 25, y: 23 },
        termPos: { x: 23, y: 23 },
        tellerPost: { x: 24, y: 24 },
        ops: makeHubOps("W1N1")
      });
      assert.isUndefined(offeredSites(survey).find(o => o.id?.endsWith(":hub:swamp")));
    } finally {
      restore();
    }
  });

  it("emits no hub road offer without standing storage, terminal, or active hub ops", () => {
    const restore = installGlobals("W1N0", () => true);
    try {
      const noStorage = makeSurvey({
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: { x: 27, y: 33 },
        hasStorage: false,
        ops: makeHubOps("W1N0")
      });
      const noTerm = makeSurvey({
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: null,
        ops: makeHubOps("W1N0")
      });
      const noOps = makeSurvey({
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: { x: 27, y: 33 },
        ops: []
      });
      assert.isUndefined(offeredSites(noStorage).find(o => o.id?.endsWith(":hub:swamp")));
      assert.isUndefined(offeredSites(noTerm).find(o => o.id?.endsWith(":hub:swamp")));
      assert.isUndefined(offeredSites(noOps).find(o => o.id?.endsWith(":hub:swamp")));
    } finally {
      restore();
    }
  });

  it("subtracts swamp road upkeep (0.005 e/t per tile) and skips offers whose net gain <= 0", () => {
    const restore = installGlobals("W1N0", (_x, y) => y >= 31 && y <= 33);
    try {
      const tiny = makeSurvey({
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: { x: 27, y: 33 },
        tellerPost: { x: 28, y: 32 },
        ops: makeHubOps("W1N0", 0.005, 0, 0)
      });
      assert.isUndefined(offeredSites(tiny).find(o => o.id?.endsWith(":hub:swamp")));

      const real = makeSurvey({
        spawnPos: { x: 29, y: 31 },
        storagePos: { x: 29, y: 33 },
        termPos: { x: 27, y: 33 },
        tellerPost: { x: 28, y: 32 },
        ops: makeHubOps("W1N0", 0.136, 0.276, 0.135)
      });
      const hub = offeredSites(real).find(o => o.id === "W1N0:hub:swamp")!;
      assert.closeTo(hub.gainEt, (0.25 * (0.136 + 0.276 + 0.135)) * 6 - 0.01, 1e-9);
    } finally {
      restore();
    }
  });
});
