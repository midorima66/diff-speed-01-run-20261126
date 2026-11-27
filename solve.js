// A faster drop-in for makefun-diff 1.0.0, written for diff-speed-01-run-20261126.
//
// It returns exactly makefun-diff's patch for every input { old, new }: the same
// line splitting, the same common prefix/suffix trim, the same Myers greedy edit
// script (deletion wins every tie, no edge pruning, snakes follow every run of
// equal lines), and the same hunks with 3 lines of context. Nothing here calls
// makefun-diff itself.
//
// What makes it fast: the reference builds a linked list of path objects for
// every diagonal of every edit depth (millions of small objects, then a garbage
// collection storm) and compares lines as strings. This one hashes every line to
// a small integer id once, then runs Myers over integer arrays with one flat
// Int32 V-buffer (one entry per diagonal per depth, stored x+1 so 0 means "no
// path") and no allocation at all inside the search loop; the edit script is
// recovered by walking that buffer back. The patch is rendered from the original
// line strings, exactly as the reference renders it.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(`${parts[i]}\n`);
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/**
 * The edit script of integer line-id arrays A into B as runs
 * [{ kind, count }] in order, kind 0 = keep, 1 = delete, 2 = insert.
 * Reproduces the reference's greedy Myers search exactly: for each edit depth d
 * and diagonal k, the deletion from (d-1, k-1) wins when it reaches at least as
 * far into the old text as the insertion from (d-1, k+1); a move is a candidate
 * only when it consumes a line that exists; after the move the path follows
 * every equal line as far as it goes; the first path to reach both ends wins.
 *
 * Depth d's V-array is an Int32Array of length 2d + 5, entry k at index
 * k + d + 2 (two zero padding slots on each side, so the reads of the
 * neighbouring diagonals at depth d-1 never run out of range). Values hold x+1.
 */
function myersRunsOrig(A, B) {
  const n = A.length;
  const m = B.length;
  if (n === 0 && m === 0) return [];
  const Vs = [];
  // Depth 0: the snake from (0, 0) on diagonal 0.
  let x = 0;
  while (x < n && x < m && A[x] === B[x]) x++;
  const v0 = new Int32Array(5);
  v0[2] = x + 1;
  Vs.push(v0);
  let D = -1;
  let kF = 0;
  if (x >= n && x >= m) {
    D = 0;
  } else {
    for (let d = 1; d <= n + m; d++) {
      const vd = new Int32Array(2 * d + 5);
      const vp = Vs[d - 1];
      let done = false;
      for (let k = -d, j = 2; k <= d; k += 2, j += 2) {
        const sDel = vp[k + d];
        const sIns = vp[k + d + 2];
        let canDel = false;
        let canIns = false;
        // Deletion from x = sDel - 1 is a candidate when that line exists.
        if (sDel !== 0 && sDel - 1 < n) canDel = true;
        // Insertion from y = sIns - k - 2 is a candidate when that line exists.
        if (sIns !== 0 && sIns - k - 2 < m) canIns = true;
        if (!canDel && !canIns) continue;
        // Resulting x after the move: deletion sDel, insertion sIns - 1.
        // Deletion wins the tie, exactly as the reference does.
        let xx;
        if (canDel && (!canIns || sDel >= sIns - 1)) xx = sDel;
        else xx = sIns - 1;
        let y = xx - k;
        while (xx < n && y < m && A[xx] === B[y]) {
          xx++;
          y++;
        }
        vd[j] = xx + 1;
        if (xx >= n && y >= m) {
          D = d;
          kF = k;
          done = true;
          break;
        }
      }
      Vs.push(vd);
      if (done) break;
    }
  }
  if (D < 0) throw new Error('myers: the search ended without reaching both ends');

  // Walk the stored V-arrays back from (n, m) to (0, 0), recording one edit
  // and the snake that followed it per depth, then the depth-0 snake.
  const rev = [];
  let cx = n;
  let cy = m;
  for (let d = D; d >= 1; d--) {
    const k = cx - cy;
    const vp = Vs[d - 1];
    const sDel = vp[k + d];
    const sIns = vp[k + d + 2];
    let canDel = false;
    let canIns = false;
    if (sDel !== 0 && sDel - 1 < n) canDel = true;
    if (sIns !== 0 && sIns - k - 2 < m) canIns = true;
    let xEdit;
    let del;
    if (canDel && (!canIns || sDel >= sIns - 1)) {
      xEdit = sDel;
      del = true;
    } else {
      xEdit = sIns - 1;
      del = false;
    }
    const snake = cx - xEdit;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    if (del) {
      cx = xEdit - 1;
      cy = cx - (k - 1);
    } else {
      cx = xEdit;
      cy = cx - (k + 1);
    }
  }
  const s0 = Vs[0][2] - 1;
  if (s0 > 0) rev.push({ kind: KEEP, count: s0 });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}


/**
 * The exact distance of one stretch, by a lean two-row search (nothing is
 * stored; it only counts). Used on the short stretches between anchors.
 */
function leanDistance(A, a0, a1, B, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0) return m;
  if (m === 0) return n;
  const OFF = n + m + 2;
  const W = 2 * (n + m) + 5;
  const row = new Int32Array(2 * W);
  let x = 0;
  while (x < n && x < m && A[a0 + x] === B[b0 + x]) x++;
  row[OFF] = x + 1;
  if (x >= n && x >= m) return 0;
  let prevBase = 0;
  for (let d = 1; d <= n + m; d++) {
    const curBase = prevBase === 0 ? W : 0;
    row.fill(0, curBase + OFF - d - 1, curBase + OFF + d + 2);
    for (let k = -d; k <= d; k += 2) {
      const sDel = row[prevBase + OFF + k - 1];
      const sIns = row[prevBase + OFF + k + 1];
      let xx;
      if (sDel !== 0 && sDel - 1 < n) {
        if (sIns === 0 || sIns - k - 2 >= m || sDel >= sIns - 1) xx = sDel;
        else xx = sIns - 1;
      } else if (sIns !== 0 && sIns - k - 2 < m) {
        xx = sIns - 1;
      } else continue;
      let y = xx - k;
      while (xx < n && y < m && A[a0 + xx] === B[b0 + y]) {
        xx++;
        y++;
      }
      row[curBase + OFF + k] = xx + 1;
      if (xx >= n && y >= m) return d;
    }
    prevBase = curBase;
  }
  return n + m;
}

/**
 * An upper bound on the edit distance of A into B, from patience anchors:
 * lines whose id occurs exactly once in A and once in B, taken in a longest
 * increasing run of their B positions. The anchors stay matched; each stretch
 * between two anchors is bounded by its own exact distance (a small lean
 * search) or, for a long stretch, by deleting and inserting all of it. The
 * pieces compose into one valid script, so its length U bounds D from above.
 */
function patienceUpperBound(A, B, numIds) {
  const cntA = new Int32Array(numIds);
  const cntB = new Int32Array(numIds);
  const posA = new Int32Array(numIds);
  const posB = new Int32Array(numIds);
  for (let i = 0; i < A.length; i++) {
    cntA[A[i]]++;
    posA[A[i]] = i;
  }
  for (let j = 0; j < B.length; j++) {
    cntB[B[j]]++;
    posB[B[j]] = j;
  }
  // The anchor ids, in A order (one scan of A: an id seen here with count 1
  // in both texts is an anchor), and the LIS of their B positions (with the
  // predecessor chain, so the stretches between anchors are known).
  const anchorIds = [];
  for (let i = 0; i < A.length; i++) {
    const id = A[i];
    if (cntA[id] === 1 && cntB[id] === 1) anchorIds.push(id);
  }
  const aCount = anchorIds.length;
  const tails = [];
  const prevIdx = new Int32Array(aCount).fill(-1);
  for (let t = 0; t < aCount; t++) {
    const v = posB[anchorIds[t]];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (posB[anchorIds[tails[mid]]] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[t] = tails[lo - 1];
    tails[lo] = t;
  }
  const chain = [];
  for (let t = tails.length > 0 ? tails[tails.length - 1] : -1; t !== -1; t = prevIdx[t]) chain.push(t);
  chain.reverse();
  // Sum the stretches: head, between anchors, tail.
  let U = 0;
  let pa = -1;
  let pb = -1;
  const stretch = (a0, a1, b0, b1) => {
    const na = a1 - a0;
    const nb = b1 - b0;
    if (na === 0) return nb;
    if (nb === 0) return na;
    if (na + nb <= 512) return leanDistance(A, a0, a1, B, b0, b1);
    return na + nb;
  };
  for (const t of chain) {
    const id = anchorIds[t];
    U += stretch(pa + 1, posA[id], pb + 1, posB[id]);
    pa = posA[id];
    pb = posB[id];
  }
  U += stretch(pa + 1, A.length, pb + 1, B.length);
  return U;
}

/**
 * The same search as myersRunsOrig, run in a band around the final diagonal
 * Delta = n - m: at depth d only diagonals k with |k - Delta| <= U - d are
 * computed and stored, where U >= D is a proven upper bound on the distance.
 * The winning path's diagonal at depth d satisfies |k - Delta| <= D - d <=
 * U - d, and every cell the winning path or its walk back reads lies in the
 * same region at its own depth, so every value that decides the output is
 * computed exactly as in the unbanded search; a read outside the stored band
 * answers 0 ("no path"), which is how the unbanded search itself treats
 * unreachable diagonals. Storage is one flat Int32Array holding only the
 * band cells, depth after depth. If the banded search somehow ends without
 * reaching both ends (it cannot when U >= D), the unbanded search decides.
 */
function myersRunsBanded(A, B, U) {
  const n = A.length;
  const m = B.length;
  if (n === 0 && m === 0) return [];
  const Delta = n - m;
  // Band layout per depth: the stored diagonals, their first one, and the
  // flat offset of the depth's first cell. Depth 0 stores diagonal 0 alone.
  const kLoA = new Int32Array(U + 1);
  const kHiA = new Int32Array(U + 1);
  const offA = new Int32Array(U + 1);
  let total = 0;
  for (let d = 0; d <= U; d++) {
    let lo;
    let hi;
    if (d === 0) {
      lo = 0;
      hi = 0;
    } else {
      lo = Delta - (U - d);
      if (lo < -d) lo = -d;
      hi = Delta + (U - d);
      if (hi > d) hi = d;
      if (((lo + d) & 1) !== 0) lo++;
      if (((hi + d) & 1) !== 0) hi--;
    }
    kLoA[d] = lo;
    kHiA[d] = hi;
    offA[d] = total;
    total += hi >= lo ? ((hi - lo) >> 1) + 1 : 0;
  }
  const buf = new Int32Array(total);
  let x = 0;
  while (x < n && x < m && A[x] === B[x]) x++;
  buf[0] = x + 1;
  let D = -1;
  if (x >= n && x >= m) {
    D = 0;
  } else {
    for (let d = 1; d <= U; d++) {
      const offP = offA[d - 1];
      const loP = kLoA[d - 1];
      const hiP = kHiA[d - 1];
      const off = offA[d];
      const lo = kLoA[d];
      const hi = kHiA[d];
      let done = false;
      for (let k = lo; k <= hi; k += 2) {
        const kdDel = k - 1;
        const kdIns = k + 1;
        const sDel = kdDel >= loP && kdDel <= hiP ? buf[offP + ((kdDel - loP) >> 1)] : 0;
        const sIns = kdIns >= loP && kdIns <= hiP ? buf[offP + ((kdIns - loP) >> 1)] : 0;
        let canDel = false;
        let canIns = false;
        if (sDel !== 0 && sDel - 1 < n) canDel = true;
        if (sIns !== 0 && sIns - k - 2 < m) canIns = true;
        if (!canDel && !canIns) continue;
        let xx;
        if (canDel && (!canIns || sDel >= sIns - 1)) xx = sDel;
        else xx = sIns - 1;
        let y = xx - k;
        while (xx < n && y < m && A[xx] === B[y]) {
          xx++;
          y++;
        }
        buf[off + ((k - lo) >> 1)] = xx + 1;
        if (xx >= n && y >= m) {
          D = d;
          done = true;
          break;
        }
      }
      if (done) break;
    }
  }
  if (D < 0) return myersRunsOrig(A, B);

  // The same walk back as the unbanded search, reading the band cells.
  const rev = [];
  let cx = n;
  let cy = m;
  for (let d = D; d >= 1; d--) {
    const k = cx - cy;
    const offP = offA[d - 1];
    const loP = kLoA[d - 1];
    const hiP = kHiA[d - 1];
    const kdDel = k - 1;
    const kdIns = k + 1;
    const sDel = kdDel >= loP && kdDel <= hiP ? buf[offP + ((kdDel - loP) >> 1)] : 0;
    const sIns = kdIns >= loP && kdIns <= hiP ? buf[offP + ((kdIns - loP) >> 1)] : 0;
    let canDel = false;
    let canIns = false;
    if (sDel !== 0 && sDel - 1 < n) canDel = true;
    if (sIns !== 0 && sIns - k - 2 < m) canIns = true;
    let xEdit;
    let del;
    if (canDel && (!canIns || sDel >= sIns - 1)) {
      xEdit = sDel;
      del = true;
    } else {
      xEdit = sIns - 1;
      del = false;
    }
    const snake = cx - xEdit;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    if (del) {
      cx = xEdit - 1;
      cy = cx - (k - 1);
    } else {
      cx = xEdit;
      cy = cx - (k + 1);
    }
  }
  const s0 = buf[0] - 1;
  if (s0 > 0) rev.push({ kind: KEEP, count: s0 });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** The search entry point: banded when a tight bound is available, else plain. */
function myersRunsFast(A, B, numIds) {
  const n = A.length;
  const m = B.length;
  if (n === 0 || m === 0) return myersRunsOrig(A, B);
  const U = patienceUpperBound(A, B, numIds);
  if (U > 9000) return myersRunsOrig(A, B);
  return myersRunsBanded(A, B, U);
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  // Hash the middle lines to integer ids (one shared map, so equal lines in
  // both texts get the same id); the search then compares integers.
  const ids = new Map();
  let nextId = 0;
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;
  const A = new Int32Array(n2);
  const B = new Int32Array(m2);
  for (let i = 0; i < n2; i++) {
    const s = a[prefix + i];
    let id = ids.get(s);
    if (id === undefined) {
      id = nextId++;
      ids.set(s, id);
    }
    A[i] = id;
  }
  for (let j = 0; j < m2; j++) {
    const s = b[prefix + j];
    let id = ids.get(s);
    if (id === undefined) {
      id = nextId++;
      ids.set(s, id);
    }
    B[j] = id;
  }
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...myersRunsFast(A, B, nextId));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const CONTEXT = 3;
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}
