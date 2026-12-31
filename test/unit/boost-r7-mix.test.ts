import { assert } from "chai";
import { reactOp } from "../../src/ops/defs/react";

const ROOM = "W1N1";

function makeStore(contents: Record<string, number>, capacity = 3000): StoreDefinition {
  const store: Record<string, any> = { ...contents };
  store.getUsedCapacity = (r?: string) =>
    r ? store[r] ?? 0 : Object.values(contents).reduce((s, v) => s + v, 0);
  store.getFreeCapacity = (r?: string) => Math.max(0, capacity - store.getUsedCapacity(r));
  store.getCapacity = () => capacity;
  return store as unknown as StoreDefinition;
}

function makeBody(counts: Partial<Record<BodyPartConstant, number>>): BodyPartDefinition[] {
  const body: BodyPartDefinition[] = [];
  for (const [part, n] of Object.entries(counts) as [BodyPartConstant, number][]) {
    for (let i = 0; i < n; i++) body.push({ type: part, hits: 100 });
  }
  return body;
}

function makeCreep(
  id: string,
  job: string,
  body: BodyPartDefinition[],
  pos: { x: number; y: number },
  ttl = 1400
): Creep {
  return {
    id,
    name: id,
    spawning: false,
    ticksToLive: ttl,
    body,
    pos: { x: pos.x, y: pos.y, roomName: ROOM } as RoomPosition,
    room: { name: ROOM } as Room,
    store: makeStore({}, 1000),
    memory: { job } as CreepMemory,
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length
  } as unknown as Creep;
}

function makeLab(
  id: string,
  x: number,
  y: number,
  mineralType: ResourceConstant,
  contents: Record<string, number>,
  boostCalls: { creepId: string; parts: number; mineral: ResourceConstant }[]
): StructureLab {
  const store = makeStore(contents, 5000);
  return {
    id,
    structureType: STRUCTURE_LAB,
    pos: { x, y, roomName: ROOM } as RoomPosition,
    mineralType,
    cooldown: 0,
    store,
    boostCreep: (creep: Creep, parts?: number) => {
      boostCalls.push({ creepId: creep.id, parts: parts ?? 0, mineral: mineralType });
      return OK;
    }
  } as unknown as StructureLab;
}

describe("BOOST-R7-MIX: react tender boost isolation", () => {
  let savedBoosts: unknown;
  let savedGame: unknown;

  beforeEach(() => {
    const g = globalThis as Record<string, unknown>;
    savedBoosts = g.BOOSTS;
    savedGame = g.Game;
    g.BOOSTS = {
      carry: { KH: { capacity: 2 }, KH2O: { capacity: 3 }, XKH2O: { capacity: 4 } },
      move: { ZO: { fatigue: 2 }, ZHO2: { fatigue: 3 }, XZHO2: { fatigue: 4 } },
      work: {
        GH: { upgradeController: 1.5 },
        UO: { harvest: 3 },
        LH: { build: 1.5 }
      }
    };
    g.LAB_BOOST_ENERGY = 20;
    g.LAB_BOOST_MINERAL = 30;
    g.STRUCTURE_LAB = "lab";
    g.OK = 0;
    g.WORK = "work";
    g.CARRY = "carry";
    g.MOVE = "move";
    g.RESOURCE_ENERGY = "energy";
    g.Game = { time: 100 };
  });

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    g.BOOSTS = savedBoosts;
    g.Game = savedGame;
  });

  it("does not let adjacent react tenders or fillers steal unpinned KH/ZO boosts", () => {
    for (const mineral of ["KH", "ZO"] as const) {
      const boostCalls: { creepId: string; parts: number; mineral: ResourceConstant }[] = [];
      const lab = makeLab("l0", 33, 27, mineral, { [mineral]: 1500, energy: 1000 }, boostCalls);
      const tender = makeCreep("t1", `react:lab:${ROOM}`, makeBody({ carry: 12, move: 6 }), { x: 33, y: 28 });
      const filler = makeCreep("f1", `fill:spawn:${ROOM}`, makeBody({ carry: 12, move: 6 }), { x: 32, y: 27 });
      const hauler = makeCreep(
        "h1",
        `haul:src:a->spawn:${ROOM}`,
        makeBody({ carry: 12, move: 6 }),
        { x: 20, y: 27 },
        1480
      );
      const labNode: any = {
        id: `lab:${ROOM}`,
        room: ROOM,
        x: 33,
        y: 27,
        labs: [lab],
        posts: [{ x: 33, y: 28 }],
        terminal: { id: "term", pos: { x: 34, y: 29, roomName: ROOM }, store: makeStore({ energy: 5000, [mineral]: 3000 }) }
      };
      const ctx: any = {
        graph: {
          roomName: ROOM,
          nodes: { [labNode.id]: labNode },
          rooms: { [ROOM]: { creeps: [tender, filler, hauler] } }
        }
      };

      reactOp.prepare(ctx, {
        labNodeId: labNode.id,
        goal: null,
        rate: 1,
        boost: { mineral, parts: mineral === "KH" ? 12 : 6 },
        crew: {
          good: "crew",
          at: labNode.id,
          rate: 1,
          body: { work: 0, carry: 12, move: 6 },
          walk: 5,
          arrivalTtl: 1400,
          deliveryTicks: 20,
          spawnNodeId: `spawn:${ROOM}`
        }
      } as any);

      assert.deepEqual(boostCalls, [], `${mineral} boost must not be stolen by react tender or filler`);
      assert.equal(labNode.labPlan?.boostFor, "h1", `${mineral} boost should target the hauler`);
    }
  });
});
