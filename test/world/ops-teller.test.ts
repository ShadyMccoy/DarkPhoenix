import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

let runTeller: (hub: any, ctrl: any, creep: any) => unknown;
let runLink: (from: any, to: any) => unknown;

const POST = { x: 26, y: 26 };
const at = (x: number, y: number) => ({ x, y, roomName: "W0N0" });

function store(energy: number, capacity: number) {
  return { energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity };
}

function structure(structureType: string, x: number, y: number, energy: number, capacity: number) {
  return { structureType, pos: at(x, y), store: store(energy, capacity) };
}

/** One tick of the teller; returns its intents as "verb target". */
function tick(opts: { carried?: number; spawn?: number; link?: number; ctrlLink?: number; bank?: number }): string[] {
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
    withdraw: (t: object) => (intents.push(`withdraw ${names.get(t)!}`), 0),
    moveTo: () => (intents.push("move"), 0),
    move: () => (intents.push("move"), 0)
  };
  const hub = { room: "W0N0", link, stores: [bank], refills: (opts.spawn ?? 300) < 300 ? [spawn] : [] };
  const ctrl = { link: structure("link", 25, 10, opts.ctrlLink ?? 800, 800) };
  try {
    runTeller(hub as any, ctrl as any, creep as any);
    return intents;
  } finally {
    g.Game = saved;
  }
}

describe("ops teller", function () {
  this.timeout(30000);

  before(() => {
    const dir = mkdtempSync(path.join(tmpdir(), "ops-teller-"));
    const outfile = path.join(dir, "ops.js");
    buildSync({ entryPoints: ["src/ops/ops.ts"], bundle: true, platform: "node", format: "cjs", outfile });
    ({ runTeller, runLink } = require(outfile));
    unlinkSync(outfile);
    rmdirSync(dir);
  });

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
});
