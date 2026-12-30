/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runUpgrading } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  LOOK_CONSTRUCTION_SITES,
  LOOK_CREEPS,
  LOOK_STRUCTURES,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_LINK,
  WORK
} = constants;

const savedGlobals: Record<string, any> = {};

function installGlobals(): void {
  const g = global as any;
  for (const key of [...Object.keys(constants), "Game", "Memory", "RoomPosition"]) {
    if (!(key in savedGlobals)) savedGlobals[key] = g[key];
  }
  Object.assign(g, constants);
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
    getRangeTo(t: any): number {
      const tx = t.pos ? t.pos.x : t.x;
      const ty = t.pos ? t.pos.y : t.y;
      return Math.max(Math.abs(this.x - tx), Math.abs(this.y - ty));
    }
    isNearTo(t: any): boolean {
      return this.getRangeTo(t) <= 1;
    }
  };
  g.Memory = {};
  g.Game = {
    time: 5000,
    cpu: { getUsed: () => 0 },
    creeps: {},
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
}

function restoreGlobals(): void {
  const g = global as any;
  for (const [k, v] of Object.entries(savedGlobals)) {
    if (v === undefined) delete g[k];
    else g[k] = v;
  }
}

function makePos(x: number, y: number, roomName = "W1N1"): any {
  const p = new (global as any).RoomPosition(x, y, roomName);
  p.findClosestByPath = () => null;
  return p;
}

function makeStore(type: string, id: string, x: number, y: number, energy: number, cap: number): any {
  return {
    id,
    structureType: type,
    pos: makePos(x, y),
    cooldown: 0,
    isActive: () => true,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => cap - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => cap
    }
  };
}

function makeRoom(getCreeps: () => any[]): any {
  return {
    name: "W1N1",
    lookForAt: (kind: string, x: number, y: number) => {
      if (kind === LOOK_CREEPS) return getCreeps().filter(c => c.pos.x === x && c.pos.y === y);
      if (kind === LOOK_STRUCTURES || kind === LOOK_CONSTRUCTION_SITES) return [];
      return [];
    },
    lookForAtArea: (kind: string, top: number, left: number, bottom: number, right: number) => {
      if (kind !== LOOK_CREEPS) return [];
      const out: any[] = [];
      for (const c of getCreeps()) {
        if (c.pos.x >= left && c.pos.x <= right && c.pos.y >= top && c.pos.y <= bottom) {
          out.push({ x: c.pos.x, y: c.pos.y, creep: c });
        }
      }
      return out;
    },
    find: () => []
  };
}

function makeCreep(
  id: string,
  x: number,
  y: number,
  room: any,
  opts: { work?: number; carry?: number; move?: number; energy?: number; job?: string } = {}
): { creep: any; moves: any[]; upgrades: number } {
  const work = opts.work ?? 15;
  const carry = opts.carry ?? 1;
  const move = opts.move ?? 1;
  const energy = opts.energy ?? 0;
  const cap = carry * 50;
  const moves: any[] = [];
  const state = { upgrades: 0 };
  const creep: any = {
    id,
    name: id,
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: 1000,
    pos: makePos(x, y),
    room,
    memory: { job: opts.job ?? "upgrade:ctrl:c0", arrived: true, d: true },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => cap - energy,
      getUsedCapacity: () => energy,
      getCapacity: () => cap
    },
    getActiveBodyparts: (t: string) => (t === WORK ? work : t === CARRY ? carry : t === MOVE ? move : 0),
    moveTo: (target: any) => {
      moves.push(target.pos ? target.pos : target);
      return OK;
    },
    move: (dir: any) => {
      moves.push(dir);
      return OK;
    },
    withdraw: () => OK,
    pickup: () => OK,
    upgradeController: () => {
      state.upgrades += 1;
      return OK;
    }
  };
  return {
    creep,
    moves,
    get upgrades() {
      return state.upgrades;
    }
  };
}

function makeCtrlNode(opts: {
  id: string;
  linkEnergy: number;
  contEnergy?: number;
  linkInflowEt?: number;
  linkFed?: boolean;
  linkWired?: boolean;
  piles?: any[];
  noCont?: boolean;
}): { node: WorldNode; link: any; cont?: any } {
  const link = makeStore(STRUCTURE_LINK, opts.id, 23, 12, opts.linkEnergy, 800);
  const cont = opts.noCont ? undefined : makeStore(STRUCTURE_CONTAINER, `${opts.id}_cont`, 25, 12, opts.contEnergy ?? 1200, 2000);
  const node: WorldNode = {
    id: "ctrl:c0",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    spots: 3,
    edges: {},
    bufferedEnergy: opts.linkEnergy + (cont ? cont.store[RESOURCE_ENERGY] : 0),
    owned: true,
    linkFed: opts.linkFed ?? true,
    linkWired: opts.linkWired ?? false,
    linkInflowEt: opts.linkInflowEt ?? 70.5,
    link,
    stores: cont ? [cont] : [],
    piles: opts.piles ?? [],
    controller: { pos: makePos(25, 10), level: 6 } as any
  };
  return { node, link, cont };
}

function setupRing(
  linkId: string,
  coords: [number, number, number?, number?][],
  opts: {
    linkEnergy?: number;
    contEnergy?: number;
    linkInflowEt?: number;
    linkFed?: boolean;
    linkWired?: boolean;
    piles?: any[];
    noCont?: boolean;
    energy?: number;
  } = {}
) {
  const allCreeps: any[] = [];
  const room = makeRoom(() => allCreeps);
  const { node, link, cont } = makeCtrlNode({
    id: linkId,
    linkEnergy: opts.linkEnergy ?? 0,
    contEnergy: opts.contEnergy ?? 1200,
    linkInflowEt: opts.linkInflowEt ?? 70.5,
    linkFed: opts.linkFed ?? true,
    linkWired: opts.linkWired ?? false,
    piles: opts.piles ?? [],
    noCont: opts.noCont ?? false
  });
  link.room = room;
  const handles = coords.map(([x, y, w, m], i) => {
    const h = makeCreep(`u${i}`, x, y, room, { work: w ?? 15, move: m ?? 1, energy: opts.energy ?? 0 });
    allCreeps.push(h.creep);
    return h;
  });
  return { room, node, link, cont, handles };
}

describe("ABSORB-LINK-ONLY-IDLE reverted (Variant 0): parked upgraders stay pinned beside ctrl.link", () => {
  let nextTime = 5000;
  before(() => installGlobals());
  after(() => restoreGlobals());
  beforeEach(() => {
    nextTime += 100;
    (global as any).Game.time = nextTime;
  });

  function buildW1N1(opts: {
    id: string;
    level: number;
    contEnergy: number;
    pileAmount?: number;
    extraBlockers?: [number, number][];
    targetPos: [number, number];
    work: number;
    carry: number;
    move: number;
    energy?: number;
    name?: string;
  }) {
    const allCreeps: any[] = [];
    const baseRoom = makeRoom(() => allCreeps);
    const room = {
      ...baseRoom,
      lookForAt: (kind: string, x: number, y: number) => {
        if (kind === LOOK_STRUCTURES) {
          if (x === 23 && y === 14) return [{ structureType: STRUCTURE_LINK }];
          if (x === 25 && y === 14) return [{ structureType: STRUCTURE_CONTAINER }];
        }
        return baseRoom.lookForAt(kind, x, y);
      }
    };
    const link = makeStore(STRUCTURE_LINK, `lnk_${opts.id}`, 23, 14, 0, 800);
    link.room = room;
    const cont = makeStore(STRUCTURE_CONTAINER, `cont_${opts.id}`, 25, 14, opts.contEnergy, 2000);
    const pileAmount = opts.pileAmount ?? 0;
    const piles =
      pileAmount > 0
        ? [
            {
              id: `pile_${opts.id}` as Id<Resource<RESOURCE_ENERGY>>,
              resourceType: RESOURCE_ENERGY,
              amount: pileAmount,
              pos: makePos(24, 14)
            }
          ]
        : [];
    const node: WorldNode = {
      id: "ctrl:c0",
      kind: "controller",
      room: "W1N1",
      x: 24,
      y: 12,
      spots: 3,
      edges: {},
      bufferedEnergy: opts.contEnergy + pileAmount,
      owned: true,
      linkFed: true,
      linkWired: false,
      linkInflowEt: 30,
      link,
      stores: [cont],
      piles,
      controller: { pos: makePos(24, 12), level: opts.level } as any
    };
    const blockers: [number, number][] = [[23, 15], [24, 13], [24, 14], [24, 15], ...(opts.extraBlockers ?? [])];
    for (const [i, [x, y]] of blockers.entries()) {
      allCreeps.push(makeCreep(`b${i}`, x, y, room, { work: 15, carry: 1, move: 1, energy: 0 }).creep);
    }
    const target = makeCreep(opts.name ?? opts.id, opts.targetPos[0], opts.targetPos[1], room, {
      work: opts.work,
      carry: opts.carry,
      move: opts.move,
      energy: opts.energy ?? 0
    });
    allCreeps.push(target.creep);
    return { node, target };
  }

  it("keeps heavy 15W1C1M upgraders pinned beside an empty link when a fueled container or pile exists", () => {
    const contRing = setupRing(
      "lnk_heavy_cont",
      [
        [24, 11, 15],
        [24, 12, 15],
        [24, 13, 15],
        [23, 11, 15],
        [22, 11, 15],
        [22, 12, 15],
        [22, 13, 15, 1]
      ],
      { energy: 15 }
    );
    runUpgrading(contRing.node, contRing.node, contRing.handles[6].creep);
    assert.isEmpty(contRing.handles[6].moves, "expected heavy upgrader to stay pinned beside empty ctrl.link");
    assert.equal(contRing.handles[6].upgrades, 1, "expected heavy upgrader to still spend carried energy");

    const pile = {
      id: "pile_ctrl" as Id<Resource<RESOURCE_ENERGY>>,
      resourceType: RESOURCE_ENERGY,
      amount: 500,
      pos: makePos(25, 12)
    };
    const pileRing = setupRing(
      "lnk_heavy_pile",
      [
        [24, 11, 15],
        [24, 12, 15],
        [24, 13, 15],
        [23, 11, 15],
        [22, 11, 15],
        [22, 12, 15],
        [22, 13, 15, 1]
      ],
      { noCont: true, piles: [pile] }
    );
    runUpgrading(pileRing.node, pileRing.node, pileRing.handles[6].creep);
    assert.isEmpty(pileRing.handles[6].moves, "expected heavy upgrader to stay pinned beside empty ctrl.link for pile");
  });

  it("keeps adopted non-heavy 10W10C20M upgraders pinned beside an empty link during r7d1 300e container and 24e micro-pile", () => {
    const r7d1 = buildW1N1({
      id: "r7d1_300",
      level: 7,
      contEnergy: 300,
      targetPos: [22, 13],
      work: 10,
      carry: 10,
      move: 20,
      name: "build_40175_W1N1-spawn2"
    });
    runUpgrading(r7d1.node, r7d1.node, r7d1.target.creep);
    assert.isEmpty(r7d1.target.moves, "expected adopted non-heavy upgrader to stay pinned beside ctrl.link at (22,13)");

    const r7Micro = buildW1N1({
      id: "r7d1_micro",
      level: 7,
      contEnergy: 0,
      pileAmount: 24,
      extraBlockers: [[23, 13]],
      targetPos: [22, 13],
      work: 10,
      carry: 10,
      move: 20
    });
    runUpgrading(r7Micro.node, r7Micro.node, r7Micro.target.creep);
    assert.isEmpty(r7Micro.target.moves, "expected adopted non-heavy upgrader to stay pinned during 24e micro-pile");

    const lightCont = setupRing(
      "lnk_light_cont",
      [
        [24, 11, 15],
        [24, 12, 15],
        [24, 13, 15],
        [23, 11, 15],
        [22, 11, 15],
        [22, 12, 15],
        [22, 13, 10, 20]
      ],
      { contEnergy: 1200 }
    );
    runUpgrading(lightCont.node, lightCont.node, lightCont.handles[6].creep);
    assert.isEmpty(lightCont.handles[6].moves, "expected non-heavy upgrader to stay pinned beside empty ctrl.link");
  });

  it("keeps heavy 13W1C1M at (22,15) pinned to empty link@(23,14) during r6d2 24e micro-pile and 286e container", () => {
    const micro = buildW1N1({
      id: "r6d2_micro_open",
      level: 6,
      contEnergy: 0,
      pileAmount: 24,
      targetPos: [22, 15],
      work: 13,
      carry: 1,
      move: 1,
      name: "upgrade_31357_Spawn1"
    });
    runUpgrading(micro.node, micro.node, micro.target.creep);
    for (const dest of micro.target.moves) {
      assert.isAtMost(Math.max(Math.abs(dest.x - 23), Math.abs(dest.y - 14)), 1, "must stay adjacent to ctrl.link");
      assert.isAtMost(Math.max(Math.abs(dest.x - 24), Math.abs(dest.y - 12)), 3, "must stay within ctrl range 3");
    }

    const microFull = buildW1N1({
      id: "r6d2_micro_full",
      level: 6,
      contEnergy: 0,
      pileAmount: 24,
      extraBlockers: [[23, 13]],
      targetPos: [22, 15],
      work: 13,
      carry: 1,
      move: 1,
      name: "upgrade_31357_Spawn1"
    });
    runUpgrading(microFull.node, microFull.node, microFull.target.creep);
    assert.isEmpty(microFull.target.moves, "expected heavy upgrader to stay strictly motionless when combo tiles are full");

    const cont286 = buildW1N1({
      id: "r6d2_286",
      level: 6,
      contEnergy: 286,
      targetPos: [22, 15],
      work: 13,
      carry: 1,
      move: 1,
      name: "upgrade_31357_Spawn1"
    });
    runUpgrading(cont286.node, cont286.node, cont286.target.creep);
    assert.isEmpty(cont286.target.moves, "expected heavy upgrader to stay pinned at (22,15) when cont holds 286e");
  });

  it("still parks a newly arriving excess (!linkNeedsWork) upgrader beside the fueled container when stores exist", () => {
    const { node, handles } = setupRing("lnk_arriving_cont", [
      [24, 11, 15],
      [24, 12, 15],
      [24, 13, 15],
      [23, 11, 15],
      [22, 11, 15],
      [22, 12, 15],
      [25, 14, 15, 1]
    ]);
    runUpgrading(node, node, handles[6].creep);
    assert.isNotEmpty(handles[6].moves, "expected arriving excess upgrader to park beside fueled ctrlCont");
    const dest = handles[6].moves[0];
    assert.isAtMost(Math.max(Math.abs(dest.x - 25), Math.abs(dest.y - 12)), 1, "expected destination beside ctrlCont");
    assert.isAbove(Math.max(Math.abs(dest.x - 23), Math.abs(dest.y - 12)), 1, "expected cont-only tile away from link");
    assert.isAtMost(Math.max(Math.abs(dest.x - 25), Math.abs(dest.y - 10)), 3, "expected destination within upgrade range");
  });

  it("keeps essential link-draining upgraders beside an empty link when the link is still understaffed", () => {
    const allCreeps: any[] = [];
    const room = makeRoom(() => allCreeps);
    const { node, link } = makeCtrlNode({ id: "lnk_essential_hybrid", linkEnergy: 0, linkInflowEt: 38.8 });
    link.room = room;
    const h0 = makeCreep("u0", 24, 11, room, { work: 15, energy: 0 });
    const h1 = makeCreep("u1", 24, 12, room, { work: 15, energy: 0 });
    const h2 = makeCreep("u2", 22, 13, room, { work: 15, energy: 0 });
    const blocker = makeCreep("b0", 24, 13, room, { work: 0, energy: 0, job: "other" });
    allCreeps.push(h0.creep, h1.creep, h2.creep, blocker.creep);
    runUpgrading(node, node, h2.creep);
    assert.isEmpty(h2.moves, "expected essential drainer (30W other < 45W needWork) to stay beside link");
  });

  it("keeps an excess upgrader parked when all fueled container tiles are occupied or no alternate energy exists", () => {
    const full = setupRing("lnk_cont_full", [
      [24, 11, 15],
      [24, 12, 15],
      [24, 13, 15],
      [25, 11, 15],
      [25, 12, 15],
      [25, 13, 15],
      [26, 11, 15],
      [26, 12, 15],
      [26, 13, 15],
      [23, 11, 15],
      [22, 11, 15],
      [22, 12, 15],
      [22, 13, 15]
    ]);
    runUpgrading(full.node, full.node, full.handles[12].creep);
    assert.isEmpty(full.handles[12].moves, "expected upgrader to stay put when every fueled container tile is full");

    const dry = setupRing(
      "lnk_no_alt",
      [
        [24, 11, 15],
        [24, 12, 15],
        [24, 13, 15],
        [23, 11, 15],
        [22, 11, 15],
        [22, 12, 15],
        [22, 13, 15]
      ],
      { contEnergy: 0 }
    );
    runUpgrading(dry.node, dry.node, dry.handles[6].creep);
    assert.isEmpty(dry.handles[6].moves, "expected upgrader to stay beside empty link when cont is also empty");
  });
});
