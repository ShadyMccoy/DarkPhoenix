import "../../src/ops/ambient";
import { buildNodeGraph } from "../../src/ops/nodes";
import { computeRoomPlacement } from "../../src/ops/placement";

/** A bot that only writes down the layout it would build. */
export const loop = (): void => {
  const layouts: Record<string, unknown> = {};
  for (const name of Object.keys(Game.rooms)) {
    const room = Game.rooms[name];
    if (!room.controller?.my || room.find(FIND_MY_SPAWNS).length === 0) continue;
    const { sacs, extensions } = computeRoomPlacement(buildNodeGraph(room));
    layouts[name] = { sacs, extensions };
  }
  (Memory as unknown as { layouts: unknown }).layouts = layouts;
};
