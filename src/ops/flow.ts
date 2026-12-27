/** What ops hand each other. A score promises Flows; a run reports Amounts. */
export type Good =
  | "energy"
  | "control"
  | "progress"
  | "upkeep"
  | "claim"
  | "crew"
  | "mineral"
  | "compound"
  | "credits"
  | "room"
  | "sight"
  | "damage";

/** A promised rate of `good` landing at a node or site. */
export interface Flow<G extends Good = Good> {
  good: G;
  at: string;
  rate: number;
}

/** What one tick of one actor really put there. */
export interface Amount<G extends Good = Good> {
  good: G;
  at: string;
  amount: number;
}

export interface Report<G extends Good = Good> {
  gave: Amount<G>[];
  cpu: number;
  deliveredTtl?: number;
  idle?: boolean;
  wait?: boolean;
  jam?: boolean;
}

export const flow = <G extends Good>(good: G, at: string, rate: number): Flow<G> => ({ good, at, rate });

export const amount = <G extends Good>(good: G, at: string, n: number): Amount<G> => ({ good, at, amount: n });

export function rateOf<G extends Good>(score: { gives: Flow<G>[] }, good: G): number {
  return score.gives.reduce((sum, f) => (f.good === good ? sum + f.rate : sum), 0);
}

export function flowOf<G extends Good>(score: { gives: Flow<G>[] }, good: G): Flow<G> {
  const at = score.gives.find(f => f.good === good)?.at ?? "";
  return flow(good, at, rateOf(score, good));
}
