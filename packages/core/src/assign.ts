/**
 * Gives each claim at most one call, and each call to at most one claim.
 *
 * `ranks[claim][call]` is how well the call supports the claim: 0 is best, a
 * higher number is worse, undefined is no match. Ranks from `failing` up mean
 * the claim fails anyway. Claims come in order of priority.
 *
 * As many claims as possible get a call that does not fail them. Then each
 * claim in turn gets the best call it can without another claim losing out.
 * Returns the call index per claim.
 */
export function assign(ranks: Array<Array<number | undefined>>, failing: number): Array<number | undefined> {
  const callOf = new Array<number | undefined>(ranks.length).fill(undefined);
  const claimOf = new Map<number, number>();
  /** Worst rank each claim may be given. */
  const limit = new Array<number>(ranks.length).fill(-1);

  /** Finds a call for the claim, moving other claims within their limits if needed. */
  const place = (claim: number, seen: Set<number>): boolean => {
    const row = ranks[claim] ?? [];
    const options = row
      .map((rank, call) => ({ rank, call }))
      .filter((o): o is { rank: number; call: number } => o.rank !== undefined && o.rank <= (limit[claim] ?? -1))
      .sort((a, b) => a.rank - b.rank || Number(claimOf.has(a.call)) - Number(claimOf.has(b.call)) || a.call - b.call);
    for (const { call } of options) {
      if (seen.has(call)) continue;
      seen.add(call);
      const holder = claimOf.get(call);
      if (holder !== undefined && !place(holder, seen)) continue;
      claimOf.set(call, claim);
      callOf[claim] = call;
      return true;
    }
    return false;
  };

  const placeAll = (worst: number): void => {
    ranks.forEach((_, claim) => {
      if (callOf[claim] !== undefined) return;
      limit[claim] = worst;
      if (!place(claim, new Set())) limit[claim] = -1;
    });
  };

  placeAll(failing - 1);
  ranks.forEach((row, claim) => {
    const held = callOf[claim];
    if (held === undefined) return;
    const current = row[held] ?? 0;
    for (let rank = 0; rank < current; rank++) {
      limit[claim] = rank;
      claimOf.delete(held);
      if (place(claim, new Set())) return;
      claimOf.set(held, claim);
    }
    limit[claim] = current;
  });
  placeAll(failing);
  return callOf;
}
