/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { opsBodyCost } from "../../src/ops/ops";
import { Home, adoptionWorth, assignCreeps, bestAdoption, crowdedJob, pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

const BODY = { work: 2, carry: 4, move: 6 };

interface Parts {
  work?: number;
  carry?: number;
  move?: number;
}

function creep(name: string, parts: Parts, { ttl = 1000, energy = 0, ore = 0, job = "build:gone", ...rest } = {}): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    ticksToLive: ttl,
    memory: { job },
    pos: { x: 25, y: 20, roomName: "W1N1" },
    room: { name: "W1N1" },
    store: { energy, getUsedCapacity: () => energy + ore, getFreeCapacity: () => 0 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length,
    ...rest
  };
}

/** A room whose plan is build jobs only, one for each of `counts`. */
function home(room: string, counts: number[], creeps: any[] = [], idle: any[] = []): Home {
  const hub = { id: `spawn:${room}`, kind: "spawn", room, x: 25, y: 25, edges: {}, bufferedEnergy: 5000 };
  const ops = counts.reduce<any[]>(
    (all, count, i) => [
      ...all,
      ...makeCrewedOp(
        "build",
        room,
        {
          site: { id: `${room}:${i},9:extension`, room, x: i, y: 9, structureType: "extension" } as any,
          supply: { good: "energy", at: hub.id, rate: 10 } as any,
          dist: 10,
          spawnNodeId: hub.id,
          body: BODY,
          count,
          walk: 10
        },
        { priority: 220, replaceLead: 50 }
      )
    ],
    []
  );
  const graph: any = {
    tick: 1,
    roomName: room,
    nodes: { [hub.id]: hub },
    spawnNode: hub,
    controllerNode: null,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    raids: {},
    miningRoomOf: {},
    rooms: { [room]: { creeps, energyAvailable: 5000, energyCapacityAvailable: 5000, rcl: 4 } }
  };
  return { graph, plan: { tick: 1, room, ops, expectedMinedEt: 0 } as any, idle };
}

const jobOf = (h: Home, i = 0): any => h.plan.ops.filter(o => o.kind === "build")[i];
const near = (): number => 10;

describe("ops adoption: an idle creep is worth the body it saves", () => {
  const to = home("W2N1", [1]);
  const op = jobOf(to);
  const worth = (c: any, dist = 0): number => adoptionWorth(to.graph, op, c, dist);

  it("a whole creep, as old as a new one is on arrival, is worth the new body's price", () => {
    const whole = creep("whole", BODY, { ttl: op.inputs.crew.arrivalTtl + 2 });
    assert.closeTo(worth(whole), opsBodyCost(BODY), 1e-6);
  });

  it("half the life left after the walk is worth half", () => {
    const [full, half] = [800, 400].map(ttl => worth(creep("c", BODY, { ttl: ttl + 2 })));
    assert.closeTo(half, full / 2, 1e-6);
  });

  it("half the body is worth half, and a bigger body no more than a whole one", () => {
    const whole = worth(creep("whole", BODY));
    assert.closeTo(worth(creep("half", { work: 1, carry: 2, move: 6 })), whole / 2, 1e-6);
    assert.closeTo(worth(creep("lopsided", { work: 1, carry: 8, move: 9 })), whole / 2, 1e-6);
    assert.closeTo(worth(creep("big", { work: 4, carry: 8, move: 12 })), whole, 1e-6);
  });

  it("the walk is timed for its own body, loaded as it is", () => {
    const slow = { work: 2, carry: 4, move: 3 };
    assert.isAbove(worth(creep("empty", slow, { ttl: 60 }), 50), 0);
    assert.equal(worth(creep("loaded", slow, { ttl: 60, energy: 200 }), 50), 0);
    assert.isAbove(worth(creep("loaded", BODY, { ttl: 60, energy: 200 }), 50), 0);
  });

  it("it is worth nothing when it dies on the way, cannot get there, cannot walk, cannot do the job or has ore", () => {
    assert.equal(worth(creep("old", BODY, { ttl: 40 }), 50), 0);
    assert.equal(worth(creep("cut off", BODY), Infinity), 0);
    assert.equal(worth(creep("hauler", { carry: 4, move: 4 })), 0);
    assert.equal(worth(creep("miner", { work: 5, move: 2 })), 0);
    assert.equal(worth(creep("ore", BODY, { ore: 50 })), 0);
  });
});

describe("ops adoption: who goes where", () => {
  it("the pairing that saves the most comes first, whatever the order of rooms and creeps", () => {
    const old = creep("old", BODY, { ttl: 300 });
    const young = creep("young", BODY, { ttl: 1200 });
    const from = home("W1N1", [], [old, young], [old, young]);
    const [far, close] = [home("W3N1", [1]), home("W2N1", [1])];
    const dist = (graph: any): number => (graph.roomName === "W3N1" ? 200 : 20);
    for (const homes of [
      [from, far, close],
      [close, far, from]
    ]) {
      const best = bestAdoption(homes, dist);
      assert.equal(best?.creep.name, "young");
      assert.equal(best?.to.graph.roomName, "W2N1");
    }
  });

  it("a job with its crew takes nobody, and one whose worker is about to die takes the successor", () => {
    const spare = creep("spare", BODY);
    const from = home("W1N1", [], [spare], [spare]);
    const at = (ttl: number): Home => {
      const to = home("W2N1", [1]);
      to.graph.rooms.W2N1.creeps.push(creep("crew", BODY, { ttl, job: jobOf(to).id }));
      return to;
    };
    assert.isUndefined(bestAdoption([from, at(500)], near));
    assert.equal(bestAdoption([from, at(30)], near)?.creep.name, "spare");
  });

  it("a creep's own room has had its pick: only another room's job is offered", () => {
    const spare = creep("spare", BODY);
    const own = home("W1N1", [1], [spare], [spare]);
    assert.isUndefined(bestAdoption([own], near));
    assert.equal(bestAdoption([own, home("W2N1", [1])], near)?.to.graph.roomName, "W2N1");
  });

  it("a weak or a dying creep that took the job does not stop the room from hiring", () => {
    const hires = (parts: Parts, ttl = 1000, adopted = true): boolean => {
      const to = home("W2N1", [1]);
      const taker = creep("taker", parts, { ttl, job: jobOf(to).id });
      taker.memory.adopted = adopted;
      to.graph.rooms.W2N1.creeps.push(taker);
      return Boolean(pickSpawn(to.graph, to.plan)?.op);
    };
    assert.isFalse(hires(BODY), "a whole creep has the job");
    assert.isTrue(hires({ work: 1, carry: 2, move: 6 }), "half a creep");
    assert.isTrue(hires(BODY, 30), "one about to die");
    const repairRoom = home("W2N1", []);
    repairRoom.graph.damagedRoads = [{ hits: 100, hitsMax: 5000 }] as any;
    repairRoom.plan.ops = makeCrewedOp(
      "repair",
      "W2N1",
      {
        spawnNodeId: "spawn:W2N1",
        room: "W2N1",
        supply: { good: "energy", at: "spawn:W2N1", rate: 10 } as any,
        body: BODY,
        count: 1,
        walk: 10
      } as any,
      { priority: 200, replaceLead: 50 }
    );
    const repairOp = repairRoom.plan.ops.find(o => o.kind === "repair")!;
    const local = creep("local", { work: 1, carry: 2, move: 6 }, { ttl: 1000, job: repairOp.id });
    local.memory.adopted = false;
    repairRoom.graph.rooms.W2N1.creeps.push(local);
    assert.isFalse(
      Boolean(pickSpawn(repairRoom.graph, repairRoom.plan)?.op),
      "a hire of the room's own counts as before"
    );
  });
});

describe("ops adoption: who is idle", () => {
  const idleOf = (c: any, ops: any[] = []): string[] => {
    const h = home("W1N1", [], [c]);
    h.graph.controllerNode = { id: "ctrl:c", kind: "controller", room: "W1N1", x: 25, y: 10, edges: {} } as any;
    const idle: Creep[] = [];
    assignCreeps(h.graph, { ...h.plan, ops } as any, idle);
    return idle.map(x => x.name);
  };

  it("a builder whose job is gone", () => {
    assert.deepEqual(idleOf(creep("builder", BODY)), ["builder"]);
  });

  it("not one with work, one being born, one that cannot walk, or one that carries a mineral hauler's ore", () => {
    const [, build] = home("W1N1", [1]).plan.ops;
    assert.deepEqual(idleOf(creep("busy", BODY, { job: build.id }), [build]), []);
    assert.deepEqual(idleOf(creep("next job", BODY), [build]), []);
    assert.deepEqual(idleOf(creep("newborn", BODY, { spawning: true } as any)), []);
    assert.deepEqual(idleOf(creep("miner", { work: 5, move: 1 })), ["miner"]);
    assert.deepEqual(idleOf(creep("rooted", { work: 5, carry: 1 })), []);
    assert.deepEqual(idleOf(creep("ore hauler", BODY, { ore: 50, job: "haulMineral:min:x->spawn:x" })), []);
  });

  it("not a hauler that waits at the bridge for the pile to drain", () => {
    const upgrade = {
      id: "upgrade:ctrl:c",
      kind: "upgrade",
      target: 0,
      body: BODY,
      inputs: { supply: { at: "ctrl:c", rate: 10 }, controllerNodeId: "ctrl:c" },
      score: { gives: [] }
    };
    const on = (job: string): any => creep("hauler", { carry: 4, move: 4 }, { job });
    assert.deepEqual(idleOf(on("haul:spawn:W1N1->ctrl:c"), [upgrade]), []);
    assert.deepEqual(idleOf(on("haul:src:a->spawn:W1N1"), [upgrade]), ["hauler"]);
  });
});

describe("ops leftovers: which crew a creep joins when no open job wants it", () => {
  const jobsOf = (h: Home): any[] => h.plan.ops.filter(o => o.kind === "build");

  it("the least crowded job, and the one it is in while that lasts", () => {
    const h = home("W1N1", [1, 2]);
    const [small, large] = jobsOf(h);
    const crew = [creep("a", BODY, { job: small.id }), creep("b", BODY, { job: small.id })];
    h.graph.rooms.W1N1.creeps.push(...crew);
    assert.equal(crowdedJob(h.graph, h.plan, creep("left over", BODY)), large.id);
    assert.equal(crowdedJob(h.graph, h.plan, creep("settled", BODY, { job: small.id })), small.id);
  });

  it("never a job that wants nobody, one that is ending, or one its body cannot do", () => {
    const h = home("W1N1", [1]);
    const [job] = jobsOf(h);
    const joins = (change: object, parts: Parts = BODY): string | undefined =>
      crowdedJob(h.graph, { ...h.plan, ops: [{ ...job, ...change }] } as any, creep("left over", parts));
    assert.equal(joins({}), job.id);
    assert.isUndefined(joins({ target: 0 }));
    assert.isUndefined(joins({ retiring: true }));
    assert.isUndefined(joins({}, { work: 5, move: 1 }));
  });

  it("a slow upgrader does not walk off to build, but may join other upgraders", () => {
    const h = home("W1N1", [1]);
    const [build] = jobsOf(h);
    const upgrade = { ...build, id: "upgrade:ctrl:c", kind: "upgrade" };
    const joins = (op: any, parts: Parts): string | undefined =>
      crowdedJob(h.graph, { ...h.plan, ops: [op] } as any, creep("left over", parts));
    assert.isUndefined(joins(build, { work: 5, carry: 1, move: 1 }));
    assert.equal(joins(upgrade, { work: 5, carry: 1, move: 1 }), upgrade.id);
    assert.equal(joins(build, { work: 2, carry: 5, move: 4 }), build.id);
  });

  it("never a road: extra hands there eat the energy the upgraders need", () => {
    const h = home("W1N1", [1]);
    const [build] = jobsOf(h);
    const road = {
      ...build,
      id: "build:W1N1:0,9:road",
      inputs: { ...build.inputs, site: { ...build.inputs.site, structureType: "road" } }
    };
    const upgrade = { ...build, id: "upgrade:ctrl:c", kind: "upgrade" };
    const joins = (ops: any[]): string | undefined =>
      crowdedJob(h.graph, { ...h.plan, ops } as any, creep("left over", BODY));
    assert.isUndefined(joins([road]));
    assert.equal(joins([road, upgrade]), upgrade.id);
  });

  it("a spare stays on offer while its crew is full, and is staff once it is needed", () => {
    const idleOf = (others: number, spare: boolean): string[] => {
      const h = home("W1N1", [1]);
      const [{ id: job }] = jobsOf(h);
      const c = creep("spare", BODY, { job });
      c.memory.spare = spare;
      h.graph.rooms.W1N1.creeps.push(c, ...Array.from({ length: others }, (_, i) => creep(`hired${i}`, BODY, { job })));
      const idle: Creep[] = [];
      assert.equal(assignCreeps(h.graph, h.plan, idle).size, 0);
      return idle.map(x => x.name);
    };
    assert.deepEqual(idleOf(1, true), ["spare"]);
    assert.deepEqual(idleOf(0, true), []);
    assert.deepEqual(idleOf(1, false), []);
  });
});
