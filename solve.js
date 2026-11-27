// solve.js — a fast drop-in for makefun-diff 1.0.0 (MIT).
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// the same input: the common prefix of lines is kept, then the common suffix
// of the lines left, between them Myers's greedy search with make.fun's
// tie-break (the deletion when a deletion and an insertion reach the same
// point), and the same patch with 3 lines of context per hunk. Identical
// texts are the first line alone.
//
// It is faster than the reference because it works on interned line ids
// (one integer compare per line instead of a string compare), keeps the
// search in typed arrays instead of one path object per diagonal per depth,
// and records the search's trace in flat per-depth arrays so the edit script
// is rebuilt by walking the trace back instead of carrying a linked list of
// components through the whole search.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // --- tokenize and intern -------------------------------------------------
  // A line is its text up to and including its "\n"; a last line with no "\n"
  // is a line too, and the empty text has none. Two lines are equal only when
  // they are the same code units, newline or its absence included, so a line
  // with a newline and the same text without one intern to different ids.
  // Interning through the split parts, never building the line strings.
  const mapNL = new Map();
  const mapNoNL = new Map();
  let nextId = 0;
  const intern = (text) => {
    const parts = text.split('\n');
    const L = parts.length;
    const n = parts[L - 1] === '' ? L - 1 : L;
    const ids = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const p = parts[i];
      if (i < L - 1) {
        let id = mapNL.get(p);
        if (id === undefined) { id = nextId++; mapNL.set(p, id); }
        ids[i] = id;
      } else {
        let id = mapNoNL.get(p);
        if (id === undefined) { id = nextId++; mapNoNL.set(p, id); }
        ids[i] = id;
      }
    }
    return { parts, L, n, ids };
  };
  const A = intern(oldText);
  const B = intern(newText);
  const a = A.ids;
  const b = B.ids;
  const n = A.n;
  const m = B.n;

  // --- the common prefix, then the common suffix of what is left ----------
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const ox = prefix;
  const oy = prefix;

  // --- Myers's greedy search, with its trace -------------------------------
  // Positions are consumed counts: x old lines and y new lines consumed,
  // a diagonal k = x - y. V[d][k] is the furthest x a path of d edits reaches
  // on k, after following every run of equal lines as far as it goes; -1
  // when no path reaches k at that depth. The trace keeps, per depth, the x
  // right after the d-th edit before its run of equal lines (preTrace) and
  // whether that edit was a deletion (delTrace), which is everything the
  // walk back needs: the run's length is the post-snake x less that x, and
  // the predecessor's post-snake point follows from it.
  const maxD = N + M;
  const vLen = 2 * maxD + 3;
  let prev = new Int32Array(vLen);
  let cur = new Int32Array(vLen);
  const PreArray = N <= 65535 ? Uint16Array : Int32Array;
  const preTrace = [new PreArray(1)];
  const delTrace = [new Uint8Array(1)];
  let x = 0;
  let y = 0;
  while (x < N && y < M && a[ox + x] === b[oy + y]) { x++; y++; }
  prev[0] = x;
  let D = 0;
  let kTerm = 0;
  let xTerm = x;
  if (!(x >= N && y >= M)) {
    let done = false;
    for (let d = 1; d <= maxD && !done; d++) {
      const preD = new PreArray(2 * d + 1);
      const delD = new Uint8Array(2 * d + 1);
      preTrace.push(preD);
      delTrace.push(delD);
      const dm1 = d - 1;
      for (let k = -d; k <= d; k += 2) {
        const idx = k + d;
        const rm = k - 1 >= -dm1 && k - 1 <= dm1 ? prev[k - 1 + dm1] : -1;
        const ad = k + 1 >= -dm1 && k + 1 <= dm1 ? prev[k + 1 + dm1] : -1;
        const canR = rm >= 0 && rm < N;
        const canA = ad >= 0 && ad - k - 1 < M;
        if (!canR && !canA) { cur[idx] = -1; continue; }
        let xx;
        let isDel;
        // The candidate further into the old text, the deletion on a tie.
        if (canR && (!canA || rm >= ad - 1)) { xx = rm + 1; isDel = 1; } else { xx = ad; isDel = 0; }
        let yy = xx - k;
        preD[idx] = xx;
        delD[idx] = isDel;
        while (xx < N && yy < M && a[ox + xx] === b[oy + yy]) { xx++; yy++; }
        cur[idx] = xx;
        if (xx >= N && yy >= M) { D = d; kTerm = k; xTerm = xx; done = true; break; }
      }
      const tmp = prev;
      prev = cur;
      cur = tmp;
    }
    if (!done) throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // --- the runs, by walking the trace back --------------------------------
  // rev holds [kind, count] in reverse order, same-kind neighbours merged.
  const rev = [];
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  let X = xTerm;
  let d = D;
  let k = kTerm;
  for (;;) {
    const xpre = preTrace[d][k + d];
    pushRev(KEEP, X - xpre);
    if (d === 0) break;
    if (delTrace[d][k + d]) {
      pushRev(DELETE, 1);
      X = xpre - 1;
      k = k - 1;
    } else {
      pushRev(INSERT, 1);
      X = xpre;
      k = k + 1;
    }
    d--;
  }
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (let i = rev.length - 1; i >= 0; i--) runs.push(rev[i]);
  if (suffix > 0) runs.push([KEEP, suffix]);

  // --- the change runs ------------------------------------------------------
  // Each a stretch of deletions and insertions between two kept lines, at old
  // line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) { o += count; p += count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) { c.dels += count; o += count; deleted += count; }
    else { c.ins += count; p += count; inserted += count; }
  }

  // --- the hunks: change runs at most 6 kept lines apart share one --------
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prevC = h !== undefined ? h[h.length - 1] : undefined;
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 2 * 3) h.push(c);
    else hunks.push([c]);
  }

  // --- the patch ------------------------------------------------------------
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const pushLine = (op, parts, L, i) => {
    out.push(op, parts[i]);
    if (i < L - 1) out.push('\n');
    else out.push('\n%\n');
  };
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) pushLine('=', A.parts, A.L, at);
      for (let i = 0; i < c.dels; i++) pushLine('-', A.parts, A.L, c.o + i);
      for (let i = 0; i < c.ins; i++) pushLine('+', B.parts, B.L, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine('=', A.parts, A.L, at);
  }
  return out.join('');
}
