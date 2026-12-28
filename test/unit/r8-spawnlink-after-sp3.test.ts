/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { scoreHaul, scoreSpawn } from "../../src/ops/ops";
import { Survey, offeredSites } from "../../src/ops/sites";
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

function spawnLinkGain(opts: {
  rcl: number;
  spawnCount: number;
  relayCount: number;
  remoteSpawnLegs?: { id: string; room: string; rate: number; dist: number }[];
  homeSpawnLegs?: { id: string; rate: number; dist: number }[];
}): { gainEt: number; remoteDirectEt: number } {
  const budget = 5600;
  const spawn: any = {
    id: "spawn",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    stores: [{ structureType: "storage" }],
    spawns: Array.from({ length: opts.spawnCount }, (_, i) => ({ id: `sp${i}` })),
    edges: { ctrl: { to: "ctrl", dist: 12, steps: 12 } }
  };
  const ctrl: any = {
    id: "ctrl",
    kind: "controller",
    room: "W1N1",
    x: 24,
    y: 12,
    link: { pos: { x: 23, y: 14 } },
    edges: { spawn: { to: "spawn", dist: 12, steps: 12 } }
  };
  const homeSrc: any = {
    id: "src:home",
    kind: "source",
    room: "W1N1",
    x: 14,
    y: 21,
    sourceCapEt: SOURCE_RATE,
    link: { pos: { x: 16, y: 21 } },
    edges: { spawn: { to: "spawn", dist: 11, steps: 11 } }
  };

  const nodes: Record<string, any> = { spawn, ctrl, "src:home": homeSrc };
  const sourceNodes: any[] = [homeSrc];
  const ops: any[] = [...makeUpgrade(15), ...makeHaul("spawn", "ctrl", 15, 12, budget, 200)];

  let remoteDirectEt = 0;
  for (const leg of opts.remoteSpawnLegs ?? []) {
    const remote: any = { id: leg.id, kind: "source", room: leg.room, x: 25, y: 25 };
    nodes[leg.id] = remote;
    sourceNodes.push(remote);
    const pair = makeHaul(leg.id, "spawn", leg.rate, leg.dist, budget, 300);
    remoteDirectEt += pair.find(o => o.id.startsWith("spawn:"))?.score.energyEt ?? 0;
    ops.push(...pair);
  }
  for (const leg of opts.homeSpawnLegs ?? []) {
    const src: any = { id: leg.id, kind: "source", room: "W1N1", x: 10, y: 10 };
    nodes[leg.id] = src;
    sourceNodes.push(src);
    ops.push(...makeHaul(leg.id, "spawn", leg.rate, leg.dist, budget, 300));
  }

  const relayNodes = Array.from({ length: opts.relayCount }, (_, i) => ({
    id: `relay:${i}`,
    kind: "relay",
    room: "W1N1",
    x: 2 + i * 2,
    y: 25
  }));

  const survey = {
    graph: {
      roomName: "W1N1",
      rooms: { W1N1: { rcl: opts.rcl, energyCapacityAvailable: budget } },
      built: { link: 2 + opts.relayCount, storage: 1, spawn: opts.spawnCount },
      openSites: [],
      nodes,
      sourceNodes,
      controllerNode: ctrl,
      spawnNode: spawn,
      relayNodes,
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
      controllerLink: null,
      sourceLinks: {},
      spawnLink: { structureType: "link", x: 27, y: 25, forNodeId: "spawn", score: 1 },
      storage: null,
      spawns: [],
      towers: []
    },
    ops,
    budget
  } as unknown as Survey;

  const hub = offeredSites(survey).find(s => s.why === "core end of the wire");
  assert.isDefined(hub, "expected spawnLink offer");
  return { gainEt: hub!.gainEt, remoteDirectEt };
}

describe("R8-SPAWNLINK-AFTER-SP3: spawnLinkGainEt relay unlock credit", () => {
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
    (Game as any).rooms = {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: (dir: number) => exitTilesFor(dir)
      }
    };
    (Game as any).map = { getRoomTerrain: () => plainTerrain() };
  });

  afterEach(() => {
    (Game as any).rooms = prevRooms;
    (Game as any).map = prevMap;
  });

  it("credits relayCount * 2 at RCL8 when spawnCount >= 3 and relays > 0", () => {
    const base = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 0 });
    const withRelays = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 3 });
    assert.closeTo(withRelays.gainEt - base.gainEt, 6, 1e-6);
  });

  it("credits remoteDirect * 0.25 when it exceeds relayCount * 2", () => {
    const remoteLegs = Array.from({ length: 6 }, (_, i) => ({
      id: `src:r${i}`,
      room: "W1N2",
      rate: 10,
      dist: 60
    }));
    const base = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 0, remoteSpawnLegs: remoteLegs });
    const withRelay = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 1, remoteSpawnLegs: remoteLegs });
    assert.isAbove(withRelay.remoteDirectEt * 0.25, 2, "test fixture must make remoteDirect*0.25 exceed relayCount*2");
    assert.closeTo(withRelay.gainEt - base.gainEt, withRelay.remoteDirectEt * 0.25, 1e-6);
  });

  it("ignores home-room source hauls in remoteDirect", () => {
    const homeLegs = Array.from({ length: 6 }, (_, i) => ({
      id: `src:h${i}`,
      rate: 10,
      dist: 60
    }));
    const base = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 0, homeSpawnLegs: homeLegs });
    const withRelay = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 1, homeSpawnLegs: homeLegs });
    assert.closeTo(withRelay.gainEt - base.gainEt, 2, 1e-6);
  });

  it("does not credit relayUnlock when rcl < 8, spawnCount < 3, or relayCount === 0", () => {
    const remoteLegs = [
      { id: "src:r1", room: "W1N2", rate: 10, dist: 60 },
      { id: "src:r2", room: "W1N2", rate: 10, dist: 60 }
    ];

    const r7Base = spawnLinkGain({ rcl: 7, spawnCount: 3, relayCount: 0, remoteSpawnLegs: remoteLegs });
    const r7Relays = spawnLinkGain({ rcl: 7, spawnCount: 3, relayCount: 1, remoteSpawnLegs: remoteLegs });
    assert.isAbove(r7Relays.remoteDirectEt, 0);
    assert.closeTo(r7Relays.gainEt, r7Base.gainEt, 1e-6, "must not credit at RCL7");

    const r8TwoSpawnsBase = spawnLinkGain({ rcl: 8, spawnCount: 2, relayCount: 0, remoteSpawnLegs: remoteLegs });
    const r8TwoSpawnsRelays = spawnLinkGain({ rcl: 8, spawnCount: 2, relayCount: 3, remoteSpawnLegs: remoteLegs });
    assert.isAbove(r8TwoSpawnsRelays.remoteDirectEt, 0);
    assert.closeTo(r8TwoSpawnsRelays.gainEt, r8TwoSpawnsBase.gainEt, 1e-6, "must not credit with < 3 spawns");

    const r8NoRelays = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 0, remoteSpawnLegs: remoteLegs });
    const r8NoRelaysNoLegs = spawnLinkGain({ rcl: 8, spawnCount: 3, relayCount: 0 });
    assert.closeTo(r8NoRelays.gainEt, r8NoRelaysNoLegs.gainEt, 1e-6, "must not credit with 0 relays");
  });
});
