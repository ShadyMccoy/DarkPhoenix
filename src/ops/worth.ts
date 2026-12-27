/** What a unit of a resource is worth in energy. Raw minerals are set by hand until a market prices them. */
const WORTH: Record<string, number> = { energy: 1, H: 1.5, O: 1.5, U: 1.5, L: 1.5, K: 1.5, Z: 1.5, X: 4 };

/** A raw mineral stocked beyond this adds nothing. */
export const ORE_CAP = 50000;

export const worthOf = (resource: string): number => WORTH[resource] ?? 0;
