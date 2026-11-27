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
function myersRuns(A, B) {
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
  runs.push(...myersRuns(A, B));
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
