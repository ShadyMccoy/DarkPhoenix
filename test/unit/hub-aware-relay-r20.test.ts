/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeBestRelaySpot, RelayCandidateLeg } from "../../src/ops/placement";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const cheb = (ax: number, ay: number, bx: number, by: number): number =>
  Math.max(Math.abs(ax - bx), Math.abs(ay - by));

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return {
    id,
    kind,
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    ...extra
  };
}

function makeGraph(
  spawn: WorldNode,
  ctrl: WorldNode,
  relays: WorldNode[] = [],
  occupiedPositions = new Set<number>()
): NodeGraph {
  return {
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    occupiedPositions,
    spawnNode: spawn,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: relays
  } as unknown as NodeGraph;
}

describe("HUB-AWARE-RELAY-R20: hubAnchor r<=20 relay placement", () => {
  let prevGame: any;
  let terrainFn: (x: number, y: number) => number;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    terrainFn = (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0);
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: { name: "W1N1" } },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => terrainFn(x, y) })
      }
    };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("prefers cheb <= 20 from hubAnchor when a qualifying spot exists", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12, {
      owned: true,
      link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any
    });
    const hub = { x: 23, y: 25 };

    const southLegs: RelayCandidateLeg[] = [
      { entryX: 24, entryY: 49, destId: ctrl.id, destX: ctrl.x, destY: ctrl.y, destLinkX: 23, destLinkY: 14, flowEt: 10 },
      { entryX: 24, entryY: 49, destId: ctrl.id, destX: ctrl.x, destY: ctrl.y, destLinkX: 23, destLinkY: 14, flowEt: 10 }
    ];
    const unconstrainedSouth = computeBestRelaySpot(makeGraph(spawn, ctrl), southLegs);
    const hubSouth = computeBestRelaySpot(makeGraph(spawn, ctrl), southLegs, hub);
    assert.isNotNull(unconstrainedSouth);
    assert.isNotNull(hubSouth);
    assert.isAbove(cheb(unconstrainedSouth!.x, unconstrainedSouth!.y, hub.x, hub.y), 20);
    assert.isAtMost(cheb(hubSouth!.x, hubSouth!.y, hub.x, hub.y), 20);
    assert.isAtMost(cheb(hubSouth!.x, hubSouth!.y, 23, 14), 32);

    const eastLegs: RelayCandidateLeg[] = [
      { entryX: 49, entryY: 12, destId: spawn.id, destX: spawn.x, destY: spawn.y, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: spawn.x, destY: spawn.y, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: spawn.x, destY: spawn.y, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 }
    ];
    const unconstrainedEast = computeBestRelaySpot(makeGraph(spawn, ctrl), eastLegs);
    const hubEast = computeBestRelaySpot(makeGraph(spawn, ctrl), eastLegs, hub);
    assert.isNotNull(unconstrainedEast);
    assert.isNotNull(hubEast);
    assert.isAbove(cheb(unconstrainedEast!.x, unconstrainedEast!.y, hub.x, hub.y), 20);
    assert.isAtMost(cheb(hubEast!.x, hubEast!.y, hub.x, hub.y), 20);
  });

  it("falls back to unconstrained when no r <= 20 candidate exists or beats RELAY_MIN_SCORE", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12);
    const hub = { x: 23, y: 25 };

    // Wall off all tiles within r <= 20 of hub so fallback must pick outside r = 20.
    terrainFn = (x: number, y: number) => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return 1;
      return cheb(x, y, hub.x, hub.y) <= 20 ? 1 : 0;
    };
    const eastLegs: RelayCandidateLeg[] = [
      { entryX: 49, entryY: 12, destId: spawn.id, destX: spawn.x, destY: spawn.y, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: spawn.x, destY: spawn.y, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 }
    ];
    const walledFallback = computeBestRelaySpot(makeGraph(spawn, ctrl), eastLegs, hub);
    assert.isNotNull(walledFallback);
    assert.isAbove(cheb(walledFallback!.x, walledFallback!.y, hub.x, hub.y), 20);

    // Open terrain, but flow is sized so r <= 20 scores <= 0.25 while r = 24 scores > 0.25.
    terrainFn = (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0);
    const borderLegs: RelayCandidateLeg[] = [
      { entryX: 49, entryY: 12, destId: spawn.id, destX: spawn.x, destY: spawn.y, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 }
    ];
    // At x=43 (r=20): saved=20, net ~= 10*(20*0.002667 - 0.03) - 0.01 = 0.2234 <= 0.25.
    // At x=47 (r=24): saved=24, net ~= 10*(24*0.002667 - 0.03) - 0.012 = 0.3281 > 0.25.
    const lowScoreFallback = computeBestRelaySpot(makeGraph(spawn, ctrl), borderLegs, hub);
    assert.isNotNull(lowScoreFallback);
    assert.isAbove(lowScoreFallback!.score, 0.25);
    assert.isAbove(cheb(lowScoreFallback!.x, lowScoreFallback!.y, hub.x, hub.y), 20);
  });

  it("prefers uncovered unconstrained corridor over duplicating covered r <= 20 relay", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12);
    const hub = { x: 23, y: 25 };
    const southRelay = makeNode("relay:south", "relay", "W1N1", 24, 45);
    // Block all r <= 20 tiles on the west side while leaving the east/south open.
    const occupied = new Set<number>();
    for (let x = 3; x <= 20; x++) {
      for (let y = 5; y <= 45; y++) {
        occupied.add(x * 50 + y);
      }
    }
    const legs: RelayCandidateLeg[] = [
      { entryX: 24, entryY: 49, destId: spawn.id, destX: 25, destY: 25, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 },
      { entryX: 24, entryY: 49, destId: spawn.id, destX: 25, destY: 25, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 },
      { entryX: 0, entryY: 25, destId: spawn.id, destX: 25, destY: 25, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 },
      { entryX: 0, entryY: 25, destId: spawn.id, destX: 25, destY: 25, destLinkX: hub.x, destLinkY: hub.y, flowEt: 10 }
    ];
    const spot = computeBestRelaySpot(makeGraph(spawn, ctrl, [southRelay], occupied), legs, hub);
    assert.isNotNull(spot);
    assert.isAtMost(spot!.x, 2, `expected west uncovered fallback at x<=2, got (${spot!.x},${spot!.y})`);
    assert.isAbove(cheb(spot!.x, spot!.y, hub.x, hub.y), 20);
  });

  it("treats null/undefined hubAnchor as unconstrained", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25);
    const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 24, 12);
    const legs: RelayCandidateLeg[] = [
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 23, destLinkY: 25, flowEt: 10 },
      { entryX: 49, entryY: 12, destId: spawn.id, destX: 25, destY: 25, destLinkX: 23, destLinkY: 25, flowEt: 10 }
    ];
    const a = computeBestRelaySpot(makeGraph(spawn, ctrl), legs);
    const b = computeBestRelaySpot(makeGraph(spawn, ctrl), legs, null);
    assert.deepEqual(b, a);
  });
});
