import { assert } from "chai";
import { runLink, runTeller } from "../../src/ops/ops";

const POST = { x: 26, y: 26 };
const at = (x: number, y: number) => ({ x, y, roomName: "W0N0" });

function store(energy: number, capacity: number) {
  return { energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity };
}

function structure(structureType: string, x: number, y: number, energy: number, capacity: number) {
  return { structureType, pos: at(x, y), store: store(energy, capacity) };
}

/** One tick of the teller; returns its intents as "verb target". */
function tick(opts: {
  carried?: number;
  spawn?: number;
  link?: number;
  ctrlLink?: number;
  bank?: number;
  wired?: boolean;
  filler?: boolean;
  reserve?: number;
  extFree?: number;
  saving?: boolean;
}): string[] {
  const g = global as any;
  const saved = g.Game;
  g.Game = { cpu: { getUsed: () => 0 } };
  const spawn = structure("spawn", 25, 25, opts.spawn ?? 300, 300);
  const link = structure("link", 27, 25, opts.link ?? 0, 800);
  const bank = structure("storage", 25, 27, opts.bank ?? 5000, 1000000);
  const names = new Map<object, string>([
    [spawn, "spawn"],
    [link, "link"],
    [bank, "bank"]
  ]);
  const intents: string[] = [];
  const creep = {
    pos: at(POST.x, POST.y),
    room: { name: "W0N0" },
    memory: {},
    store: store(opts.carried ?? 0, 300),
    ticksToLive: 1000,
    transfer: (t: object) => (intents.push(`transfer ${names.get(t)!}`), 0),
    withdraw: (t: object, _r?: unknown, n?: number) => (
      intents.push(n !== undefined ? `withdraw ${names.get(t)!} ${n}` : `withdraw ${names.get(t)!}`),
      0
    ),
    moveTo: () => (intents.push("move"), 0),
    move: () => (intents.push("move"), 0)
  };
  const refills = (opts.spawn ?? 300) < 300 ? [spawn] : [];
  if ((opts.extFree ?? 0) > 0) refills.push(structure("extension", 20, 20, 0, opts.extFree!));
  const hub = { room: "W0N0", link, stores: [bank], refills, filler: opts.filler, reserve: opts.reserve, saving: opts.saving };
  const ctrl = { link: structure("link", 25, 10, opts.ctrlLink ?? 800, 800), linkFed: opts.wired ?? true };
  try {
    runTeller(hub as any, ctrl as any, creep as any);
    return intents;
  } finally {
    g.Game = saved;
  }
}

describe("ops teller", function () {
  this.timeout(30000);

  it("fills the spawn before anything else", () => {
    assert.deepEqual(tick({ spawn: 100, ctrlLink: 0, carried: 300 }), ["transfer spawn"]);
    assert.deepEqual(tick({ spawn: 100, ctrlLink: 0 }), ["withdraw bank"]);
  });

  it("loads the core link from the bank while the controller link is low", () => {
    assert.deepEqual(tick({ ctrlLink: 0 }), ["withdraw bank"]);
    assert.deepEqual(tick({ ctrlLink: 0, carried: 300 }), ["transfer link"]);
    assert.deepEqual(tick({ ctrlLink: 0, link: 800 }), []);
  });

  it("otherwise empties the core link into the bank", () => {
    assert.deepEqual(tick({ link: 800 }), ["withdraw link"]);
    assert.deepEqual(tick({ carried: 300 }), ["transfer bank"]);
    assert.deepEqual(tick({}), []);
  });

  it("empties the core link while the plan has no wire to the controller, however low that link is", () => {
    assert.deepEqual(tick({ ctrlLink: 0, link: 800, bank: 0, wired: false }), ["withdraw link"]);
  });

  it("fires a core link one source volley short of full, so it cannot wedge", () => {
    const g = global as any;
    const saved = g.Game;
    g.Game = { cpu: { getUsed: () => 0 } };
    let sent = 0;
    const from = { ...structure("link", 27, 25, 776, 800), cooldown: 0, transferEnergy: (_: unknown, n: number) => ((sent = n), 0) };
    try {
      runLink({ kind: "spawn", link: from }, { kind: "controller", link: structure("link", 25, 10, 0, 800) });
    } finally {
      g.Game = saved;
    }
    assert.equal(sent, 776);
  });

  it("holds bank energy for extensions when a filler is alive even if reserve is 0 (RCL7+)", () => {
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 400, extFree: 600, ctrlLink: 0 }), []);
  });

  it("feeds the core link when a filler is alive, reserve is 0, and bank exceeds extension need", () => {
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 700, extFree: 600, ctrlLink: 0 }), ["withdraw bank 100"]);
  });

  it("does not bounce carried energy back to an empty bank when no refills are owed", () => {
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 0, extFree: 0, ctrlLink: 0, carried: 300 }), [
      "transfer link"
    ]);
  });

  it("does not drain the core link when the bank is empty and no refills are owed", () => {
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 0, link: 484, extFree: 0, ctrlLink: 0 }), []);
  });

  it("caps bank withdrawals to the surplus above filler reserve and keeps feeding at exact reserve", () => {
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 910, extFree: 650, ctrlLink: 0 }), ["withdraw bank 260"]);
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 650, extFree: 650, ctrlLink: 0, carried: 260 }), [
      "transfer link"
    ]);
  });

  it("does not hold bank energy for extensions without a filler", () => {
    assert.deepEqual(tick({ filler: false, reserve: 0, bank: 400, extFree: 600, ctrlLink: 0 }), ["withdraw bank"]);
  });

  it("does not withdraw from core link at exact reserve when controller link still takes energy", () => {
    assert.deepEqual(tick({ filler: true, reserve: 1000, bank: 1000, link: 300, ctrlLink: 0 }), []);
    assert.deepEqual(tick({ filler: true, reserve: 1000, bank: 1000, link: 300, ctrlLink: 0, carried: 300 }), [
      "transfer link"
    ]);
  });

  it("still drains core link when bank is below reserve, controller link is full, or hub is saving", () => {
    assert.deepEqual(tick({ filler: true, reserve: 1000, bank: 900, link: 300, ctrlLink: 0 }), ["withdraw link"]);
    assert.deepEqual(tick({ filler: true, reserve: 1000, bank: 1000, link: 300, ctrlLink: 800 }), ["withdraw link"]);
    assert.deepEqual(tick({ filler: true, reserve: 1000, bank: 1000, link: 300, ctrlLink: 0, saving: true }), [
      "withdraw link"
    ]);
    assert.deepEqual(tick({ filler: true, reserve: 0, bank: 0, link: 300, ctrlLink: 800 }), ["withdraw link"]);
  });
});
