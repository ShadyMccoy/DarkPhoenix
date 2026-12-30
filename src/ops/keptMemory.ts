/**
 * src/ops/keptMemory.ts — skips the parse of Memory where last tick's object is still good.
 *
 * It is good only if this copy of the bot finished the tick just before this one and the engine saved from that very
 * object. `RawMemory._parsed` is not in the documented API: the engine sets it on the parse and saves from it.
 */
interface EngineMemory {
  _parsed?: Memory;
}

let last: { tick: number; memory: Memory; raw: EngineMemory } | undefined;

export function keepMemory(run: () => void): () => void {
  return () => {
    if (typeof RawMemory === "undefined") return run();
    const raw = RawMemory as EngineMemory;
    // eslint-disable-next-line no-underscore-dangle
    if (last && last.tick === Game.time - 1 && last.raw._parsed === last.memory) {
      Object.defineProperty(global, "Memory", { configurable: true, enumerable: true, value: last.memory });
      // eslint-disable-next-line no-underscore-dangle
      raw._parsed = last.memory;
    }
    run();
    last = { tick: Game.time, memory: Memory, raw };
  };
}
