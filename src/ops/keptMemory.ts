/**
 * src/ops/keptMemory.ts — skips the parse of Memory where last tick's object is still good.
 *
 * It is good only if this copy of the bot finished the tick just before this one and the engine saved from that very
 * object. `RawMemory._parsed` is not in the documented API: the engine sets it on the parse and saves from it.
 */
interface EngineMemory {
  _parsed?: Memory;
  get?: () => string;
}

let last: { tick: number; memory: Memory; raw: EngineMemory; text?: string; untouched?: boolean } | undefined;

export function keepMemory(run: () => void): () => void {
  return () => {
    if (typeof RawMemory === "undefined") return run();
    const raw = RawMemory as EngineMemory;
    const stillGood =
      last !== undefined &&
      last.tick === Game.time - 1 &&
      // eslint-disable-next-line no-underscore-dangle
      (last.raw._parsed === last.memory ||
        (Boolean(last.untouched) &&
          // eslint-disable-next-line no-underscore-dangle
          last.raw._parsed === undefined &&
          (typeof last.raw.get !== "function" || last.raw.get() === last.text)));
    if (stillGood && last) {
      let current = last.memory;
      let touched = false;
      Object.defineProperty(global, "Memory", {
        configurable: true,
        enumerable: true,
        get() {
          touched = true;
          // eslint-disable-next-line no-underscore-dangle
          raw._parsed = current;
          Object.defineProperty(global, "Memory", {
            configurable: true,
            enumerable: true,
            writable: true,
            value: current
          });
          return current;
        },
        set(next: Memory) {
          touched = true;
          current = next;
          // eslint-disable-next-line no-underscore-dangle
          raw._parsed = next;
          Object.defineProperty(global, "Memory", {
            configurable: true,
            enumerable: true,
            writable: true,
            value: next
          });
        }
      });
      run();
      if (touched) {
        last = { tick: Game.time, memory: current, raw };
      } else {
        const text = typeof raw.get === "function" ? raw.get() : undefined;
        last = { tick: Game.time, memory: current, raw, text, untouched: true };
      }
      return;
    }
    run();
    // eslint-disable-next-line no-underscore-dangle
    if (raw._parsed !== undefined && raw._parsed !== null) {
      last = { tick: Game.time, memory: Memory, raw };
    } else {
      last = undefined;
    }
  };
}
