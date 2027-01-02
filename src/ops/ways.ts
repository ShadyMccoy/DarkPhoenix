/** Which rooms opened and shut, change by change, and the walks that stand until such a change can touch them. */
import { Change, DETOUR, MAX_ROOMS_APART, Place, Route, doorsNear, leastPortalWalk, roomsApart } from "./paths";
import { isSpent } from "./measured";

export interface Trip {
  from: Place;
  to: Place;
  range: number;
  maxDist?: number;
}

const tripKey = ({ from, to, range, maxDist }: Trip): string =>
  `${from.room}:${from.x},${from.y}>${to.room}:${to.x},${to.y}|${range}|${maxDist ?? ""}`;

/** No walk of the trip through `room` is shorter. */
const leastThrough = (room: string, { from, to, range }: Trip): number => {
  const middle = { room, x: 25, y: 25 };
  return leastPortalWalk(from, middle, 25) + leastPortalWalk(middle, to, 25 + range);
};

const isNear = (room: string, { from, to }: Trip): boolean =>
  doorsNear(from.room) ||
  roomsApart(from.room, to.room) > MAX_ROOMS_APART ||
  roomsApart(from.room, room) <= MAX_ROOMS_APART + DETOUR;

/** Whether a walk found before those changes would be found again. */
function stands(changes: Change[], trip: Trip, walk: Route | null): boolean {
  const longest = walk?.dist ?? trip.maxDist ?? Infinity;
  return changes.every(
    ({ shut, opened, all }) =>
      !all &&
      !walk?.via.some(room => shut.includes(room)) &&
      !opened.some(room => isNear(room, trip) && leastThrough(room, trip) < longest)
  );
}

export interface Answer<T> {
  /** Null when nothing walks there. */
  walk: T | null;
  /** Whether it still holds: an old answer stands in until there are tiles left to measure anew. */
  fresh: boolean;
}

/** Walks measured once and kept. */
export class Walks<T extends Route> {
  private readonly kept = new Map<string, { since: number; past: string; walk: T | null }>();

  /** `changes` grows with every room that opens or shuts. No more than `most` walks are kept. */
  public constructor(private readonly changes: Change[], private readonly most = Infinity) {}

  /** Undefined when it was never known and the tick's share of tiles is spent. `past` is what else the answer hangs on. */
  public ask(
    trip: Trip,
    past: string,
    atOnce: boolean,
    measure: (patient: boolean) => T | null | undefined
  ): Answer<T> | undefined {
    const { kept, changes } = this;
    const key = tripKey(trip);
    const last = kept.get(key);
    if (
      last &&
      last.past === past &&
      (last.since === changes.length || stands(changes.slice(last.since), trip, last.walk))
    ) {
      last.since = changes.length;
      return { walk: last.walk, fresh: true };
    }
    const walk = !atOnce && isSpent() ? undefined : measure(!atOnce);
    if (walk === undefined) return last && { walk: last.walk, fresh: false };
    if (kept.size >= this.most) kept.clear();
    kept.set(key, { since: changes.length, past, walk });
    return { walk, fresh: true };
  }

  /** The answer if it is known and holds. */
  public know(trip: Trip, past: string): T | null | undefined {
    const last = this.kept.get(tripKey(trip));
    return last?.past === past && last.since === this.changes.length ? last.walk : undefined;
  }
}
