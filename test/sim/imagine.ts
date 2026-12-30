/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Thin shell over src/ops/imagine that stages Screeps constants and stub Game for offline callers. */
import { Far, Imagined, imagine as buildImagined, plan } from "../../src/ops/imagine";
import { NodeGraph } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

export type { Far, Imagined };
export { plan };

export function imagine(room: Imagined): NodeGraph {
  Object.assign(global, require("@screeps/common/lib/constants"));
  (global as any).Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }) }
  };
  return buildImagined(room);
}
