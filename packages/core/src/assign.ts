/**
 * The calls that can support a claim, best first: `row[rank]` lists them in
 * ascending order. Claims with the same calls should share one row object.
 */
export type Row = number[][];

/** How far a search has come in a row. */
type Cursor = { search: number; rank: number; triedFree: boolean; next: number };

/**
 * Gives each claim at most one call, and each call to at most one claim.
 *
 * Rank 0 is best, a higher number is worse. Ranks from `failing` up mean the
 * claim fails anyway. Claims come in order of priority. Calls are numbered from
 * 0 to `calls`.
 *
 * As many claims as possible get a call that does not fail them. Then each
 * claim in turn gets the best call it can without another claim losing out.
 * Returns the call index per claim.
 */
export function assign(rows: Row[], calls: number, failing: number): Array<number | undefined> {
  const callOf = new Array<number | undefined>(rows.length).fill(undefined);
  const claimOf = new Array<number | undefined>(calls).fill(undefined);
  /** Worst rank each claim may be given. */
  const limit = new Array<number>(rows.length).fill(-1);

  let search = 0;
  /** The last search that looked at each call. */
  const seen = new Array<number>(calls).fill(0);
  const cursors = new Map<Row, Cursor>();

  // What a failed search has seen is all held by claims that can only move
  // among those same calls. That stays so, because limits of claims that hold a
  // call never go up. So no later search needs to look there again.
  const dead = new Array<boolean>(calls).fill(false);
  /** The worst rank up to which all calls in a row are dead. */
  const deadUpTo = new Map<Row, number>();

  /** The next call to try for a claim: by rank, then free ones first, then by index. */
  const nextCall = (claim: number, skipDead: boolean): number | undefined => {
    const row = rows[claim] ?? [];
    let cursor = cursors.get(row);
    // Claims with the same row share a cursor: what it has passed, this search has seen.
    if (cursor?.search !== search) {
      cursor = { search, rank: 0, triedFree: false, next: 0 };
      cursors.set(row, cursor);
    }
    while (cursor.rank <= (limit[claim] ?? -1)) {
      const options = row[cursor.rank] ?? [];
      if (!cursor.triedFree) {
        cursor.triedFree = true;
        const free = options.find((call) => claimOf[call] === undefined);
        if (free !== undefined) return free;
      }
      while (cursor.next < options.length) {
        const call = options[cursor.next++] as number;
        if (seen[call] !== search && !(skipDead && dead[call])) return call;
      }
      cursor.rank++;
      cursor.triedFree = false;
      cursor.next = 0;
    }
    return undefined;
  };

  /**
   * Finds a call for the claim, moving other claims within their limits if
   * needed. `freed` is the call it held until now.
   */
  const place = (claim: number, freed?: number): boolean => {
    const row = rows[claim] ?? [];
    // A dead call that was just freed can be reached from other dead calls.
    const skipDead = freed === undefined || !dead[freed];
    if (skipDead && (deadUpTo.get(row) ?? -1) >= (limit[claim] ?? -1)) return false;
    search++;
    const visited: number[] = [];
    // claims[n] wants tried[n], which claims[n + 1] holds.
    const claims = [claim];
    const tried: number[] = [];
    while (claims.length > 0) {
      const call = nextCall(claims.at(-1) as number, skipDead);
      if (call === undefined) {
        claims.pop();
        tried.pop();
        continue;
      }
      seen[call] = search;
      visited.push(call);
      tried.push(call);
      const holder = claimOf[call];
      if (holder !== undefined) {
        claims.push(holder);
        continue;
      }
      claims.forEach((mover, n) => {
        const target = tried[n] as number;
        claimOf[target] = mover;
        callOf[mover] = target;
      });
      return true;
    }
    for (const call of visited) dead[call] = true;
    deadUpTo.set(row, Math.max(limit[claim] ?? -1, deadUpTo.get(row) ?? -1));
    return false;
  };

  const placeAll = (worst: number): void => {
    rows.forEach((_, claim) => {
      if (callOf[claim] !== undefined) return;
      limit[claim] = worst;
      if (!place(claim)) limit[claim] = -1;
    });
  };

  placeAll(failing - 1);
  rows.forEach((row, claim) => {
    const held = callOf[claim];
    if (held === undefined) return;
    const current = row.findIndex((options) => options?.includes(held));
    for (let rank = 0; rank < current; rank++) {
      limit[claim] = rank;
      claimOf[held] = undefined;
      if (place(claim, held)) return;
      claimOf[held] = claim;
    }
    limit[claim] = current;
  });
  placeAll(failing);
  return callOf;
}
