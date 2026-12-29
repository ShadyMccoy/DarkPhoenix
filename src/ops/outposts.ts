/**
 * A shard on which we have no spawn: creeps come in by a gate, scouts look round, a claimer takes the best room, and
 * workmen dig there and build the first spawn. From then on the room plans for itself like any other.
 */
import { bestLand, lostRooms, newsOf, readBase, readOutposts } from "./nodes";
import { runClaim, runPioneer, runScout, runUnclaim } from "./ops";
import { planSpawnSpot } from "./placement";
import { NEWS_EVERY, splitCpu, tellNews } from "./shards";
import { markFirstSpawn } from "./sites";
import { WorldNode } from "./types";

type Settling = NonNullable<ReturnType<typeof readBase>>;

function markSpawn({ controller, sources, site }: Settling): void {
  const spot = site ? null : planSpawnSpot(controller.room, [controller, ...sources]);
  if (spot) markFirstSpawn(Game.rooms[controller.room], spot);
}

/** The source with the fewest workmen on it that has a tile left to dig from. */
function sourceFor(c: Creep, { sources }: Settling): WorldNode | undefined {
  const jobOf = (s: WorldNode): string => `work:${s.id}`;
  const own = sources.find(s => jobOf(s) === c.memory.job);
  if (own) return own;
  const crewOf = (s: WorldNode): number =>
    Object.values(Game.creeps).filter(o => o.memory.job === jobOf(s)).length + (s.spots > 0 ? 0 : Infinity);
  const rate = (s: WorldNode): number => (s.spots > 0 ? crewOf(s) / s.spots : Infinity);
  const pick = sources.slice().sort((a, b) => {
    const ra = rate(a);
    const rb = rate(b);
    return ra === rb ? 0 : ra < rb ? -1 : 1;
  })[0];
  if (pick) c.memory.job = jobOf(pick);
  return pick;
}

export function runOutposts(): void {
  for (const ctrl of lostRooms()) runUnclaim(ctrl);
  const tells = Game.time % NEWS_EVERY === 0;
  const crew = Object.keys(Game.spawns).length === 0 ? Object.values(Game.creeps) : [];
  if (crew.length === 0 && !tells) return;
  const outposts = readOutposts();
  const base = readBase();
  if (base && !base.standing) markSpawn(base);
  for (const c of crew) {
    if (base && c.getActiveBodyparts(WORK) > 0) {
      c.memory.opRoom = base.controller.room;
      const source = sourceFor(c, base);
      if (source) runPioneer(source, base.site, c);
      continue;
    }
    const post = outposts.find(({ gate }) => gate.room === (c.memory.opRoom ?? c.room.name));
    if (!post) continue;
    c.memory.opRoom = post.gate.room;
    if (c.body.every(p => p.type === MOVE)) runScout(post.gate.room, post.unseen, c);
    else if (!base && c.getActiveBodyparts(CLAIM) > 0) {
      const goal = bestLand(post.gate);
      if (goal) runClaim(goal, c);
    }
  }
  if (!tells) return;
  tellNews(outposts.map(newsOf));
  if (base) splitCpu(base.rooms);
}
