import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number };

const MINER: Body = { work: 2, carry: 0, move: 1 };
const HAULER: Body = { work: 0, carry: 3, move: 3 };
const BUILDER: Body = { work: 1, carry: 2, move: 2 };

const op = (id: string, body: Body, extra: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority: 100,
  replaceLead: 0,
  inputs: {},
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body): any => ({
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: "W0N0" },
  store: { energy: 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const chain = (src: string, index: number): any[] => [
  op(`mine:${src}`, MINER, { priority: 500 - 10 * index, inputs: { sourceRate: 10 } }),
  op(`haul:${src}->spawn`, HAULER, {
    priority: 400 - 10 * index,
    inputs: { supply: { at: src }, toNodeId: "spawn" },
    score: { gives: [{ good: "energy", at: "spawn", rate: 10 }] }
  })
];

const UPGRADER: Body = { work: 1, carry: 1, move: 1 };

/** The first chain is staffed and hauls home; a second source waits; a sink wants hands. */
function ask(banked: number, sink: "build" | "upgrade"): string | undefined {
  const build = op("build:site", BUILDER, {
    priority: 220,
    inputs: { supply: { at: "spawn" } },
    score: { gives: [{ good: "progress", at: "site", rate: 5 }] }
  });
  const upgrade = op("upgrade:ctrl", UPGRADER, {
    target: 4,
    inputs: { supply: { at: "ctrl" } },
    score: { gives: [{ good: "control", at: "ctrl", rate: 4 }] }
  });
  const ops = [...chain("a", 0), ...chain("b", 1), sink === "build" ? build : upgrade];
  const creeps = [creep("mine:a", { work: 5, carry: 0, move: 1 }), creep("haul:a->spawn", HAULER)];
  if (sink === "upgrade") creeps.push(creep("upgrade:ctrl", UPGRADER));
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: 300, energyCapacityAvailable: 300 } },
    relayNodes: [],
    raids: {},
    nodes: { a: { kind: "source", room: "W0N0" }, b: { kind: "source", room: "W0N0" } },
    spawnNode: { id: "spawn", bufferedEnergy: banked },
    controllerNode: { id: "ctrl" }
  };
  const pick = pickSpawn(graph, { ops } as any);
  return pick?.ready ? pick.op?.id : undefined;
}

describe("ops spawn queue", () => {
  it("while the spawn spends all it is brought, the next source's miner comes before a builder", () => {
    assert.equal(ask(0, "build"), "mine:b", "a builder bought now waits empty at the spawn");
  });

  it("once energy lies banked beside the spawn, the builder is bought", () => {
    assert.equal(ask(200, "build"), "build:site");
  });

  it("while the spawn spends all it is brought, the next source's miner comes before another upgrader", () => {
    assert.equal(ask(0, "upgrade"), "mine:b", "an upgrader bought now waits for energy the spawn eats");
  });

  it("once energy lies banked beside the spawn, more upgraders are bought to burn it", () => {
    assert.equal(ask(200, "upgrade"), "upgrade:ctrl");
  });
});

/** Everybody is hired but the lab tender and the upgraders after the first. */
function askAtTheLabs({
  boost,
  own = false,
  tenders = 0,
  upgraders = 1,
  banked = 200
}: {
  boost: boolean;
  own?: boolean;
  tenders?: number;
  upgraders?: number;
  banked?: number;
}) {
  const upgrade = op("upgrade:ctrl", UPGRADER, {
    target: 4,
    inputs: { supply: { at: "ctrl" } },
    score: { gives: [{ good: "control", at: "ctrl", rate: 4 }] }
  });
  const react = op("react:lab", HAULER, { priority: 80, inputs: { own, ...(boost ? { boost: { mineral: "GH", parts: 1 } } : {}) } });
  const creeps = [creep("mine:a", { work: 5, carry: 0, move: 1 }), creep("haul:a->spawn", HAULER)];
  for (let i = 0; i < upgraders; i++) creeps.push(creep("upgrade:ctrl", UPGRADER));
  for (let i = 0; i < tenders; i++) creeps.push(creep("react:lab", HAULER));
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: 300, energyCapacityAvailable: 300 } },
    relayNodes: [],
    raids: {},
    nodes: { a: { kind: "source", room: "W0N0" } },
    spawnNode: { id: "spawn", bufferedEnergy: banked },
    controllerNode: { id: "ctrl" }
  };
  return pickSpawn(graph, { ops: [...chain("a", 0), upgrade, react] } as any)?.op?.id;
}

describe("ops spawn queue: the lab tender", () => {
  it("comes before the next upgrader once one waits for its boost", () => {
    assert.equal(askAtTheLabs({ boost: true }), "react:lab");
  });

  it("is hired once, then the upgraders go on", () => {
    assert.equal(askAtTheLabs({ boost: true, tenders: 1 }), "upgrade:ctrl");
  });

  it("comes before the next upgrader while the labs make a boost for our own creeps", () => {
    assert.equal(askAtTheLabs({ boost: false, own: true }), "react:lab");
    assert.equal(askAtTheLabs({ boost: false, own: true, tenders: 1 }), "upgrade:ctrl");
  });

  it("does not wait for a gap either when nobody else is missing", () => {
    assert.equal(askAtTheLabs({ boost: false, own: true, upgraders: 4 }), "react:lab");
  });

  it("still waits for a gap when the labs only make goods", () => {
    assert.equal(askAtTheLabs({ boost: false }), "upgrade:ctrl");
  });
});

type Situation = {
  banked?: number;
  builders?: number;
  upgraders?: number;
  energy?: number;
  ticksToDowngrade?: number;
  bridge?: boolean;
  fedFromSource?: boolean;
};

/** Both chains haul home and builders work a site the spawn supplies; the controller wants more hands. */
function askWhileBuilding(s: Situation = {}): string | undefined {
  const { banked = 0, builders = 3, upgraders = 1, energy = 300, ticksToDowngrade = 20000 } = s;
  const build = op("build:site", BUILDER, {
    target: 3,
    priority: 220,
    inputs: { supply: { at: "spawn" } },
    score: { gives: [{ good: "progress", at: "site", rate: 11 }] }
  });
  const upgrade = op("upgrade:ctrl", UPGRADER, {
    target: 4,
    inputs: { supply: { at: "ctrl" } },
    score: { gives: [{ good: "control", at: "ctrl", rate: 4 }] }
  });
  const bridge = op("haul:spawn->ctrl", HAULER, {
    priority: 200,
    inputs: { supply: { at: "spawn" }, toNodeId: "ctrl" },
    score: { gives: [{ good: "energy", at: "ctrl", rate: 6 }] }
  });
  const direct = op("haul:c->ctrl", HAULER, {
    priority: 380,
    inputs: { supply: { at: "c" }, toNodeId: "ctrl" },
    score: { gives: [{ good: "energy", at: "ctrl", rate: 10 }] }
  });
  const ops = [
    ...chain("a", 0),
    ...chain("b", 1),
    build,
    ...(s.bridge ? [bridge] : [upgrade]),
    ...(s.fedFromSource ? [direct] : [])
  ];
  const creeps = [
    ...["a", "b"].map(src => creep(`mine:${src}`, { work: 5, carry: 0, move: 1 })),
    ...["a", "b"].map(src => creep(`haul:${src}->spawn`, HAULER)),
    ...Array.from({ length: builders }, () => creep("build:site", BUILDER)),
    ...Array.from({ length: upgraders }, () => creep("upgrade:ctrl", UPGRADER)),
    ...(s.fedFromSource ? [creep("haul:c->ctrl", HAULER)] : [])
  ];
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: energy, energyCapacityAvailable: 300 } },
    relayNodes: [],
    raids: {},
    nodes: {
      a: { kind: "source", room: "W0N0" },
      b: { kind: "source", room: "W0N0" },
      c: { kind: "source", room: "W0N1" },
      spawn: { kind: "spawn", room: "W0N0", bufferedEnergy: banked }
    },
    spawnNode: { id: "spawn", bufferedEnergy: banked },
    controllerNode: { id: "ctrl", controller: { ticksToDowngrade } }
  };
  const pick = pickSpawn(graph, { ops } as any);
  return pick?.ready ? pick.op?.id : undefined;
}

describe("ops spawn queue while a site stands", () => {
  it("the energy the spawn is brought goes to the builders, not into another upgrader", () => {
    assert.isUndefined(askWhileBuilding(), "an upgrader bought now is paid with the builders' energy");
  });

  it("the energy the spawn is brought goes to the builders, not into a bridge to the controller", () => {
    assert.isUndefined(askWhileBuilding({ bridge: true, upgraders: 0 }), "a bridge carries off the builders' energy");
  });

  it("while a builder is still wanted, the spawn saves for it instead of buying a cheaper first upgrader", () => {
    assert.isUndefined(askWhileBuilding({ builders: 2, upgraders: 0, energy: 250 }));
  });

  it("energy the builders leave banked beside the spawn buys another upgrader", () => {
    assert.equal(askWhileBuilding({ banked: 400 }), "upgrade:ctrl");
  });

  it("a controller near downgrade gets its upgrader while the site stands", () => {
    assert.equal(askWhileBuilding({ ticksToDowngrade: 1000 }), "upgrade:ctrl");
  });

  it("a controller hauled to straight from a source gets its upgrader: builders cannot use that energy", () => {
    assert.equal(askWhileBuilding({ fedFromSource: true }), "upgrade:ctrl");
  });
});


/** Both chains haul home with energy banked; the controller's crew is of an older, smaller design. */
function askGrownDesign(living: Body[]): string | undefined {
  const upgrade = op("upgrade:ctrl", { work: 3, carry: 1, move: 1 }, {
    target: 3,
    inputs: { supply: { at: "ctrl" } },
    score: { gives: [{ good: "control", at: "ctrl", rate: 9 }] }
  });
  const creeps = [
    ...["a", "b"].map(src => creep(`mine:${src}`, { work: 5, carry: 0, move: 1 })),
    ...["a", "b"].map(src => creep(`haul:${src}->spawn`, HAULER)),
    ...living.map(body => creep("upgrade:ctrl", body))
  ];
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: 400, energyCapacityAvailable: 400 } },
    relayNodes: [],
    raids: {},
    nodes: { a: { kind: "source", room: "W0N0" }, b: { kind: "source", room: "W0N0" } },
    spawnNode: { id: "spawn", bufferedEnergy: 400 },
    controllerNode: { id: "ctrl" }
  };
  const pick = pickSpawn(graph, { ops: [...chain("a", 0), ...chain("b", 1), upgrade] } as any);
  return pick?.ready ? pick.op?.id : undefined;
}

describe("ops spawn queue when the upgrader design grows", () => {
  const OLD: Body = { work: 2, carry: 1, move: 1 };

  it("a crew within half a design body of the target's WORK buys no upgrader that would overshoot it further", () => {
    assert.isUndefined(askGrownDesign([OLD, OLD, OLD, OLD]), "8 WORK of 9 planned, and a 3 WORK body takes it to 11");
  });

  it("a crew a whole design body short of the target's WORK buys one", () => {
    assert.equal(askGrownDesign([OLD, OLD, OLD]), "upgrade:ctrl");
  });
});

describe("ops spawn queue: reserve, scaled designs, and empty bridge (Q02-Q05)", () => {
  type QueueBody = { work: number; carry: number; move: number; claim?: number };
  const qCreep = (job: string, body: QueueBody, energy = 0): any => ({
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: "W0N0" },
    store: { energy, getUsedCapacity: () => energy },
    getActiveBodyparts: (part: string) => (body as any)[part] || 0
  });
  const qAsk = (ops: any[], creeps: any[], energy: number, capacity: number) =>
    pickSpawn(
      {
        roomName: "W0N0",
        rooms: { W0N0: { creeps, energyAvailable: energy, energyCapacityAvailable: capacity } },
        relayNodes: [],
        sourceNodes: [],
        nodes: { src: { kind: "source", room: "W0N0" } },
        spawnNode: { id: "spawn" },
        controllerNode: { id: "ctrl" }
      } as any,
      { ops } as any
    )!;
  const qHaul = (to: string, from: string, body: QueueBody, rate: number, extra: any = {}): any =>
    op(`haul:${from}->${to}`, body as any, {
      inputs: { supply: { at: from }, toNodeId: to },
      score: { gives: [{ good: "energy", at: to, rate }] },
      ...extra
    });
  const qUpgrader: QueueBody = { work: 3, carry: 1, move: 1 };
  const qControlGives = { gives: [{ good: "control", at: "ctrl", rate: 12 }] };

  it("Q02 saving up for a reserver does not stop an affordable upgrader", () => {
    const reserve = op("reserve:far", { work: 0, carry: 0, move: 1, claim: 1 } as any);
    const upgrade = op("upgrade:ctrl", qUpgrader as any, { score: qControlGives });
    const pick = qAsk([reserve, upgrade], [], 500, 800);
    assert.equal(pick.ready && pick.op?.id, "upgrade:ctrl");
  });

  it("Q03 two half-size haulers count as one, not none, when the design grows", () => {
    const big = { work: 0, carry: 8, move: 4 };
    const small = { work: 0, carry: 4, move: 2 };
    const feed = qHaul("spawn", "src", big, 10, { target: 2, priority: 390 });
    const pick = qAsk([feed], [qCreep(feed.id, small), qCreep(feed.id, small)], 800, 800);
    assert.equal(pick.queue[0].have, 1);
  });

  it("Q04 two half-size miners count as one, not none, when the design grows", () => {
    const big = { work: 4, carry: 0, move: 2 };
    const small = { work: 2, carry: 0, move: 1 };
    const mine = op("mine:src", big, { target: 2, priority: 490, inputs: { sourceRate: 10 } });
    const pick = qAsk([mine], [qCreep("mine:src", small), qCreep("mine:src", small)], 800, 800);
    assert.equal(pick.queue[0].have, 1);
  });

  it("Q05 no second bridge hauler while the first stands empty", () => {
    const carrier = { work: 0, carry: 4, move: 2 };
    const feed = qHaul("spawn", "src", carrier, 20, { priority: 390 });
    const bridge = qHaul("ctrl", "spawn", carrier, 20, { target: 3, priority: 200 });
    const pick = qAsk([feed, bridge], [qCreep(feed.id, carrier), qCreep(bridge.id, carrier)], 800, 800);
    assert.notEqual(pick.ready && pick.op?.id, bridge.id);
  });
});

