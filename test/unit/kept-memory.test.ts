/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { keepMemory } from "../../src/ops/keptMemory";

const g = global as any;

/** Memory as @screeps/engine and @screeps/driver handle it: parsed when first read in a tick, written when a tick ends. */
class Host {
  public text = JSON.stringify({ n: 0 });
  public parses = 0;

  public tick(time: number, loop: () => void, consoleCommand?: () => void): void {
    const raw: any = {
      set: (text: string) => {
        delete raw._parsed;
        this.text = text;
      }
    };
    g.RawMemory = raw;
    g.Game = { time };
    Object.defineProperty(g, "Memory", {
      configurable: true,
      enumerable: true,
      get: () => {
        this.parses++;
        raw._parsed = JSON.parse(this.text);
        Object.defineProperty(g, "Memory", { configurable: true, enumerable: true, value: raw._parsed });
        return raw._parsed;
      }
    });
    loop();
    if (consoleCommand) consoleCommand();
    if (raw._parsed) this.text = JSON.stringify(raw._parsed);
  }

  public get saved(): any {
    return JSON.parse(this.text);
  }
}

describe("kept memory", () => {
  const before = { Game: g.Game, Memory: g.Memory, RawMemory: g.RawMemory };
  const count = () => void (g.Memory.n += 1);
  let host: Host;
  let loop: () => void;

  beforeEach(() => {
    host = new Host();
    loop = keepMemory(count);
    host.tick(1, loop);
  });

  afterEach(() => {
    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      delete g[key];
      if (before[key] !== undefined) g[key] = before[key];
    }
  });

  it("parses once over ticks in a row, and still saves every one of them", () => {
    for (let t = 2; t <= 5; t++) {
      host.tick(t, loop);
      assert.equal(host.saved.n, t);
    }
    assert.equal(host.parses, 1);
  });

  it("does not bring back an old copy after another server ran a tick", () => {
    const elsewhere = keepMemory(count);
    host.tick(2, elsewhere);
    host.tick(3, loop);
    assert.equal(host.saved.n, 3, "the tick run elsewhere was lost");
  });

  it("goes back to the saved text after a tick that was cut off", () => {
    const cutOff = new Error("CPU time limit reached");
    let cut = false;
    const fragile = keepMemory(() => {
      count();
      if (cut) throw cutOff;
    });
    host.tick(2, fragile);
    cut = true;
    assert.throws(() => host.tick(3, fragile), cutOff.message);
    cut = false;
    host.tick(4, fragile);
    assert.equal(host.saved.n, 3, "half a tick's changes were kept");
  });

  it("keeps what a console command changes in Memory", () => {
    host.tick(2, loop, () => void (g.Memory.claimRooms = false));
    host.tick(3, loop);
    assert.deepEqual(host.saved, { n: 3, claimRooms: false });
  });

  it("does not undo a console command that replaces the saved text", () => {
    host.tick(2, loop, () => g.RawMemory.set(JSON.stringify({ n: 100 })));
    host.tick(3, loop);
    assert.equal(host.saved.n, 101);
  });
});
