// diff.ts — WASM diff core for the diff-speed v3 entry (AssemblyScript, MIT).
//
// Works on the JSON-escaped text bytes exactly as the driver hands them:
// the raw bytes of the string values in cases.json, where the only escapes
// are \n and \r (the driver guards this). A line is the escaped bytes up to
// the two-byte sequence backslash-n; line equality in escaped form is the
// same as in real form (escaping is a bijection), so the whole diff runs on
// bytes and never builds a string.
//
// The patch is written out as the JSON-string body directly: every real
// newline the patch builder would emit becomes the two bytes backslash-n,
// and everything else in the escaped form (\" \\ \n \r inside line
// contents, printable ASCII) is already valid JSON string content. The
// driver only has to wrap the four bodies in ["...","...","...","..."].
//
// Algorithm: the same as v2's proven path (line interning + banded Myers
// with the reference's exact tie-break — the deletion when a deletion and
// an insertion reach the same point — + the same patch builder), ported to
// integer ids so every comparison is one i32 == i32. On any band failure
// the entry point returns -1 and the driver falls back to the proven JS
// implementation for that case.

// ---------------------------------------------------------------------------
// Constants (mirroring v2's solve.js).
// ---------------------------------------------------------------------------

const KEEP: i32 = 0;
const DELETE: i32 = 1;
const INSERT: i32 = 2;

const BAND_SLACK: i32 = 128;
const BAND_MARGIN: i32 = 16;

// ---------------------------------------------------------------------------
// Module state.
// ---------------------------------------------------------------------------

// The input buffer (the whole cases.json), allocated by alloc().
let inBuf: Uint8Array = new Uint8Array(0);
let inBase: usize = 0;

// The output buffer of the last diffCase call (the JSON body bytes).
let outBuf: Uint8Array = new Uint8Array(0);

// Myers trace diagnostics, for the band-edge check.
let segMinK: i32 = 0;
let segMaxK: i32 = 0;

// ---------------------------------------------------------------------------
// Host interface.
// ---------------------------------------------------------------------------

/** Allocate n bytes and return their address. The driver writes the input there. */
export function alloc(n: i32): i32 {
  inBuf = new Uint8Array(n);
  inBase = inBuf.dataStart;
  return inBase as i32;
}

/** Address of the output buffer written by the last diffCase call. */
export function outPtr(): i32 {
  return outBuf.dataStart as i32;
}

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------

function minI(a: i32, b: i32): i32 {
  return a < b ? a : b;
}

function maxI(a: i32, b: i32): i32 {
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Line splitting (escaped form).
// ---------------------------------------------------------------------------

class Lines {
  start: Int32Array = new Int32Array(0);
  len: Int32Array = new Int32Array(0);
  n: i32 = 0;
  // True when the last line has no trailing newline.
  lastNoNL: bool = false;
}

/** Split the escaped text at base (len bytes) on the two-byte sequence \n. */
function splitLines(base: usize, len: i32): Lines {
  // Pass 1: count the lines.
  let count: i32 = 0;
  let i: i32 = 0;
  let endsWithNL: bool = false;
  if (len == 0) {
    const e = new Lines();
    e.start = new Int32Array(0);
    e.len = new Int32Array(0);
    e.n = 0;
    e.lastNoNL = false;
    return e;
  }
  while (i < len) {
    if (load<u8>(base + i) == 0x5c && i + 1 < len && load<u8>(base + i + 1) == 0x6e) {
      count++;
      i += 2;
      if (i == len) endsWithNL = true;
    } else {
      i++;
    }
  }
  // A final non-empty segment after the last \n is a line too.
  const n: i32 = endsWithNL ? count : count + 1;
  const starts = new Int32Array(n);
  const lens = new Int32Array(n);
  // Pass 2: fill them in.
  let li: i32 = 0;
  let segStart: i32 = 0;
  i = 0;
  while (i < len) {
    if (load<u8>(base + i) == 0x5c && i + 1 < len && load<u8>(base + i + 1) == 0x6e) {
      starts[li] = segStart;
      lens[li] = i - segStart;
      li++;
      i += 2;
      segStart = i;
    } else {
      i++;
    }
  }
  let lastNoNL: bool = false;
  if (!endsWithNL) {
    starts[li] = segStart;
    lens[li] = len - segStart;
    lastNoNL = true;
  }
  const out = new Lines();
  out.start = starts;
  out.len = lens;
  out.n = n;
  out.lastNoNL = lastNoNL;
  return out;
}

// ---------------------------------------------------------------------------
// Line interning: an open-addressing hash table over (bytes, noNL flag).
// ---------------------------------------------------------------------------

let hCap: i32 = 0;
let hMask: i32 = 0;
let hHash: Int32Array = new Int32Array(0);
let hUsed: Uint8Array = new Uint8Array(0);
let hStart: Int32Array = new Int32Array(0);
let hLen: Int32Array = new Int32Array(0);
let hFlag: Uint8Array = new Uint8Array(0);
let hId: Int32Array = new Int32Array(0);
let hNextId: i32 = 0;

function internInit(estLines: i32): void {
  let cap: i32 = 131072;
  while (cap < estLines * 4) cap *= 2;
  hCap = cap;
  hMask = cap - 1;
  hHash = new Int32Array(cap);
  hUsed = new Uint8Array(cap);
  hStart = new Int32Array(cap);
  hLen = new Int32Array(cap);
  hFlag = new Uint8Array(cap);
  hId = new Int32Array(cap);
  hNextId = 0;
}

function hashLine(base: usize, len: i32, noNL: bool): u32 {
  let h: u32 = 2166136261;
  let i: i32 = 0;
  const n4: i32 = len & ~3;
  while (i < n4) {
    h ^= load<u32>(base + i);
    h *= 16777619;
    i += 4;
  }
  while (i < len) {
    h ^= load<u8>(base + i);
    h *= 16777619;
    i++;
  }
  if (noNL) h ^= 0x9e3779b9;
  h *= 16777619;
  return h;
}

function bytesEqual(aBase: usize, bBase: usize, len: i32): bool {
  let i: i32 = 0;
  const n4: i32 = len & ~3;
  while (i < n4) {
    if (load<u32>(aBase + i) != load<u32>(bBase + i)) return false;
    i += 4;
  }
  while (i < len) {
    if (load<u8>(aBase + i) != load<u8>(bBase + i)) return false;
    i++;
  }
  return true;
}

/** Intern one line (bytes at base, len, noNL flag); return its id. */
function intern(base: usize, len: i32, noNL: bool): i32 {
  const h: u32 = hashLine(base, len, noNL);
  const hi: i32 = h as i32;
  let slot: i32 = hi & hMask;
  for (;;) {
    if (hUsed[slot] == 0) {
      hUsed[slot] = 1;
      hHash[slot] = hi;
      hStart[slot] = base as i32;
      hLen[slot] = len;
      hFlag[slot] = noNL ? 1 : 0;
      const id: i32 = hNextId;
      hId[slot] = id;
      hNextId++;
      return id;
    }
    if (hHash[slot] == hi && hLen[slot] == len && hFlag[slot] == (noNL ? 1 : 0) &&
        bytesEqual(hStart[slot] as usize, base, len)) {
      return hId[slot];
    }
    slot = (slot + 1) & hMask;
  }
  return -1; // unreachable
}

/** Intern every line of a split text; return the id array. */
function internLines(L: Lines, base: usize): Int32Array {
  const ids = new Int32Array(L.n);
  for (let i: i32 = 0; i < L.n; i++) {
    const noNL: bool = L.lastNoNL && i == L.n - 1;
    ids[i] = intern((base + L.start[i]) as usize, L.len[i], noNL);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Myers's greedy search on a segment (port of v2's myersSegment).
// ---------------------------------------------------------------------------

// Runs found, flat [kind, count, kind, count, ...].
let segRuns: Int32Array = new Int32Array(0);

// Trace-back accumulator (module-level so pushRev needs no closure).
let revBuf: Int32Array = new Int32Array(0);
let revCount: i32 = 0;

function pushRev(kind: i32, count: i32): void {
  if (count <= 0) return;
  if (revCount > 0 && revBuf[2 * (revCount - 1)] == kind) {
    revBuf[2 * (revCount - 1) + 1] += count;
  } else {
    revBuf[2 * revCount] = kind;
    revBuf[2 * revCount + 1] = count;
    revCount++;
  }
}

// Flat trace buffers, reused across searches (grown in chunks of depths).
// Depth d, diagonal k lives at d*bandW + (k - klo(d)), klo(d) = max(-d, kMin).
let trPre: Int32Array = new Int32Array(0);
let trDel: Uint8Array = new Uint8Array(0);
let trW: Uint8Array = new Uint8Array(0);
let trCapD: i32 = 0;
let trBandW: i32 = 0;

function traceEnsure(d: i32): void {
  if (d < trCapD) return;
  let cap: i32 = trCapD == 0 ? 512 : trCapD;
  while (d >= cap) cap *= 2;
  const np = new Int32Array(cap * trBandW);
  const nd = new Uint8Array(cap * trBandW);
  const nw = new Uint8Array(cap * trBandW);
  if (trCapD > 0) {
    np.set(trPre.subarray(0, trCapD * trBandW));
    nd.set(trDel.subarray(0, trCapD * trBandW));
    nw.set(trW.subarray(0, trCapD * trBandW));
  }
  trPre = np;
  trDel = nd;
  trW = nw;
  trCapD = cap;
}

/**
 * The search over ids a[ox..ox+N) vs b[oy..oy+M), diagonals limited to
 * [kMin, kMax]. Returns the run count written to segRuns, or -1 when no
 * path reaches both ends inside the band. segMinK/segMaxK hold the diagonal
 * range the found path used.
 */
function myersSegment(a: Int32Array, ox: i32, b: Int32Array, oy: i32,
                      N: i32, M: i32, kMin: i32, kMax: i32): i32 {
  const maxD: i32 = N + M;
  const bandW: i32 = kMax - kMin + 1;
  if (bandW != trBandW) {
    trPre = new Int32Array(0);
    trDel = new Uint8Array(0);
    trW = new Uint8Array(0);
    trCapD = 0;
    trBandW = bandW;
  } else {
    // Same band as the last segment: the trace buffers stay (no regrowth),
    // but the written-marker is zeroed for this case so the trace-back can
    // tell a slot this search wrote from a stale one.
    trW.fill(0);
  }
  const vLen: i32 = 2 * maxD + 3;
  let prev = new Int32Array(vLen);
  let cur = new Int32Array(vLen);
  traceEnsure(0);
  // Depth 0's trace entry is read but never written by the search (the
  // initial snake starts at x = 0); the flat buffer may be reused, so
  // zero it explicitly for this search.
  unchecked(trPre[0] = 0);
  unchecked(trW[0] = 1);
  let x: i32 = 0;
  let y: i32 = 0;
  // The snake over interned ids; unchecked() skips the bounds checks in
  // this hot loop (all indices are in range by construction).
  while (x < N && y < M && unchecked(a[ox + x]) == unchecked(b[oy + y])) { x++; y++; }
  unchecked(prev[0] = x);
  let D: i32 = 0;
  let kTerm: i32 = 0;
  let xTerm: i32 = x;
  if (!(x >= N && y >= M)) {
    let done: bool = false;
    for (let d: i32 = 1; d <= maxD && !done; d++) {
      traceEnsure(d);
      const dm1: i32 = d - 1;
      // The diagonals visited at this depth: -d..d, cut to the band, keeping
      // the parity (k and d have the same parity).
      let kLo: i32 = -d;
      let kHi: i32 = d;
      if (kLo < kMin) kLo = kMin;
      if (kHi > kMax) kHi = kMax;
      // Trace indexing uses the UNADJUSTED lowest diagonal (as the
      // trace-back does); the parity adjustment below only narrows the
      // diagonals this depth visits.
      const klo: i32 = kLo;
      if ((kLo - d) % 2 != 0) kLo++;
      // prev[] at depth d-1 holds diagonals k' = k-1 (rm) and k+1 (ad).
      // k-1 is in range iff k >= max(2-d, kMin+1); k+1 is in range iff
      // k <= min(d-2, kMax-1) — one comparison each instead of four.
      const rmFirstK: i32 = maxI(2 - d, kMin + 1);
      const adLastK: i32 = minI(d - 2, kMax - 1);
      const tbase: i32 = d * bandW - klo;
      for (let k: i32 = kLo; k <= kHi; k += 2) {
        const idx: i32 = k + d;
        const rm: i32 = k >= rmFirstK ? unchecked(prev[k - 1 + dm1]) : -1;
        const ad: i32 = k <= adLastK ? unchecked(prev[k + 1 + dm1]) : -1;
        const canR: bool = rm >= 0 && rm < N;
        const canA: bool = ad >= 0 && ad - k - 1 < M;
        if (!canR && !canA) { unchecked(cur[idx] = -1); continue; }
        let xx: i32;
        let isDel: i32;
        // The candidate further into the old text, the deletion on a tie.
        if (canR && (!canA || rm >= ad - 1)) { xx = rm + 1; isDel = 1; } else { xx = ad; isDel = 0; }
        let yy: i32 = xx - k;
        unchecked(trPre[tbase + k] = xx);
        unchecked(trDel[tbase + k] = isDel);
        unchecked(trW[tbase + k] = 1);
        while (xx < N && yy < M && unchecked(a[ox + xx]) == unchecked(b[oy + yy])) { xx++; yy++; }
        unchecked(cur[idx] = xx);
        if (xx >= N && yy >= M) { D = d; kTerm = k; xTerm = xx; done = true; break; }
      }
      const tmp = prev;
      prev = cur;
      cur = tmp;
    }
    if (!done) return -1;
  }
  // Trace back into runs (reversed, then flipped in place).
  // At most 2*(D+1) pairs: one KEEP and one edit per depth step.
  revBuf = new Int32Array(4 * (D + 2));
  revCount = 0;
  let X: i32 = xTerm;
  let d: i32 = D;
  let k: i32 = kTerm;
  let minK: i32 = k;
  let maxK: i32 = k;
  for (;;) {
    const klo: i32 = maxI(-d, kMin);
    const tidx: i32 = d * bandW + k - klo;
    if (tidx < 0 || tidx >= trPre.length || unchecked(trW[tidx]) == 0) return -1;
    const xpre: i32 = unchecked(trPre[tidx]);
    pushRev(KEEP, X - xpre);
    if (d == 0) break;
    if (unchecked(trDel[tidx]) != 0) {
      pushRev(DELETE, 1);
      X = xpre - 1;
      k = k - 1;
    } else {
      pushRev(INSERT, 1);
      X = xpre;
      k = k + 1;
    }
    d--;
    if (k < minK) minK = k;
    if (k > maxK) maxK = k;
  }
  segMinK = minK;
  segMaxK = maxK;
  // Reverse revBuf into segRuns.
  const runs = new Int32Array(2 * revCount);
  for (let i: i32 = 0; i < revCount; i++) {
    runs[2 * i] = revBuf[2 * (revCount - 1 - i)];
    runs[2 * i + 1] = revBuf[2 * (revCount - 1 - i) + 1];
  }
  segRuns = runs;
  return revCount;
}

// ---------------------------------------------------------------------------
// Patch builder (port of v2's buildPatch), writing JSON-body bytes.
// ---------------------------------------------------------------------------

let out: Uint8Array = new Uint8Array(0);
let outPos: i32 = 0;

function outEnsure(extra: i32): void {
  if (outPos + extra <= out.length) return;
  let cap: i32 = out.length == 0 ? 1 << 20 : out.length * 2;
  while (outPos + extra > cap) cap *= 2;
  const nb = new Uint8Array(cap);
  nb.set(out.subarray(0, outPos));
  out = nb;
}

function wU8(v: i32): void {
  outEnsure(1);
  out[outPos] = v;
  outPos++;
}

// Write an ASCII literal.
function wStr(s: string): void {
  outEnsure(s.length);
  for (let i: i32 = 0; i < s.length; i++) {
    out[outPos] = s.charCodeAt(i);
    outPos++;
  }
}

// Write a non-negative integer in decimal.
function wInt(v: i32): void {
  let digits = new Uint8Array(12);
  let nd: i32 = 0;
  if (v == 0) {
    wU8(48);
    return;
  }
  let x: i32 = v;
  while (x > 0) {
    digits[nd] = 48 + (x % 10);
    nd++;
    x = (x / 10) as i32;
  }
  outEnsure(nd);
  for (let i: i32 = nd - 1; i >= 0; i--) {
    out[outPos] = digits[i];
    outPos++;
  }
}

// Write a newline as its JSON escape: backslash-n.
function wNL(): void {
  outEnsure(2);
  out[outPos] = 0x5c;
  out[outPos + 1] = 0x6e;
  outPos += 2;
}

// Copy line bytes from the input buffer.
function wLineBytes(base: usize, start: i32, len: i32): void {
  outEnsure(len);
  for (let i: i32 = 0; i < len; i++) {
    out[outPos] = load<u8>(base + start + i);
    outPos++;
  }
}

/**
 * Print one patch line: op + the line's bytes, then a newline; when the
 * line is the last line of its text and that text has no trailing newline,
 * a % line follows (v2's pushLine).
 */
function pushLine(op: i32, L: Lines, base: usize, i: i32): void {
  wU8(op);
  wLineBytes(base, L.start[i], L.len[i]);
  wNL();
  if (i == L.n - 1 && L.lastNoNL) {
    wU8(0x25); // '%'
    wNL();
  }
}

/**
 * Build the patch JSON body from the runs (flat [kind,count] pairs,
 * runCount pairs) over texts A/B. Returns the body length; the body is in
 * `out` (kept in outBuf by the caller).
 */
function buildPatch(runs: Int32Array, runCount: i32,
                    A: Lines, aBase: usize, B: Lines, bBase: usize): i32 {
  const n: i32 = A.n;
  const m: i32 = B.n;
  // Changes: flat [o, p, dels, ins] per change.
  const changes = new Array<i32>();
  let o: i32 = 0;
  let p: i32 = 0;
  let deleted: i32 = 0;
  let inserted: i32 = 0;
  for (let i: i32 = 0; i < runCount; i++) {
    const kind: i32 = runs[2 * i];
    const count: i32 = runs[2 * i + 1];
    if (kind == KEEP) { o += count; p += count; continue; }
    if (changes.length == 0 ||
        changes[changes.length - 4] + changes[changes.length - 2] != o ||
        changes[changes.length - 3] + changes[changes.length - 1] != p) {
      changes.push(o);
      changes.push(p);
      changes.push(0);
      changes.push(0);
    }
    const ci: i32 = changes.length - 4;
    if (kind == DELETE) {
      changes[ci + 2] += count;
      o += count;
      deleted += count;
    } else {
      changes[ci + 3] += count;
      p += count;
      inserted += count;
    }
  }
  const nChanges: i32 = changes.length / 4;
  // Hunks: flat [firstChangeIdx, lastChangeIdxExclusive] per hunk.
  const hunks = new Array<i32>();
  for (let i: i32 = 0; i < nChanges; i++) {
    const ci: i32 = i * 4;
    if (hunks.length > 0) {
      const prevCi: i32 = (hunks[hunks.length - 1] - 1) * 4;
      const prevEnd: i32 = changes[prevCi] + changes[prevCi + 2];
      if (changes[ci] - prevEnd <= 2 * 3) {
        hunks[hunks.length - 1] = i + 1;
        continue;
      }
    }
    hunks.push(i);
    hunks.push(i + 1);
  }
  const nHunks: i32 = hunks.length / 2;
  out = new Uint8Array(1 << 20);
  outPos = 0;
  wStr('makefun-diff/1 old=');
  wInt(n);
  wStr(' new=');
  wInt(m);
  wStr(' hunks=');
  wInt(nHunks);
  wStr(' deleted=');
  wInt(deleted);
  wStr(' inserted=');
  wInt(inserted);
  wNL();
  for (let hi: i32 = 0; hi < nHunks; hi++) {
    const firstCi: i32 = hunks[2 * hi] * 4;
    const lastCi: i32 = (hunks[2 * hi + 1] - 1) * 4;
    const oldStart: i32 = maxI(0, changes[firstCi] - 3);
    const newStart: i32 = changes[firstCi + 1] - (changes[firstCi] - oldStart);
    const after: i32 = minI(3, n - (changes[lastCi] + changes[lastCi + 2]));
    const oldEnd: i32 = changes[lastCi] + changes[lastCi + 2] + after;
    const newEnd: i32 = changes[lastCi + 1] + changes[lastCi + 3] + after;
    wU8(0x40); // '@'
    wU8(0x20);
    wInt(oldStart + 1);
    wU8(0x20);
    wInt(oldEnd - oldStart);
    wU8(0x20);
    wInt(newStart + 1);
    wU8(0x20);
    wInt(newEnd - newStart);
    wNL();
    let at: i32 = oldStart;
    for (let ci: i32 = hunks[2 * hi]; ci < hunks[2 * hi + 1]; ci++) {
      const c: i32 = ci * 4;
      for (; at < changes[c]; at++) pushLine(0x3d, A, aBase, at); // '='
      for (let j: i32 = 0; j < changes[c + 2]; j++) pushLine(0x2d, A, aBase, changes[c] + j); // '-'
      for (let j: i32 = 0; j < changes[c + 3]; j++) pushLine(0x2b, B, bBase, changes[c + 1] + j); // '+'
      at = changes[c] + changes[c + 2];
    }
    for (; at < oldEnd; at++) pushLine(0x3d, A, aBase, at);
  }
  return outPos;
}

// ---------------------------------------------------------------------------
// The entry point.
// ---------------------------------------------------------------------------

/**
 * Diff the escaped texts at (oldOff, oldLen) and (newOff, newLen) in the
 * input buffer. Returns the JSON-body length (buffer at outPtr()), or -1
 * when the banded search fails and the driver must use the JS fallback.
 */
export function diffCase(oldOff: i32, oldLen: i32, newOff: i32, newLen: i32): i32 {
  const aBase: usize = (inBase + oldOff) as usize;
  const bBase: usize = (inBase + newOff) as usize;
  const A: Lines = splitLines(aBase, oldLen);
  const B: Lines = splitLines(bBase, newLen);
  internInit(A.n + B.n + 16);
  const a: Int32Array = internLines(A, aBase);
  const b: Int32Array = internLines(B, bBase);
  const n: i32 = A.n;
  const m: i32 = B.n;

  // The common prefix, then the common suffix of what is left.
  let prefix: i32 = 0;
  while (prefix < n && prefix < m && a[prefix] == b[prefix]) prefix++;
  let suffix: i32 = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] == b[m - 1 - suffix]) suffix++;
  const N: i32 = n - prefix - suffix;
  const M: i32 = m - prefix - suffix;
  const ox: i32 = prefix;
  const oy: i32 = prefix;

  // The banded Myers search over the middle, widening if the path found
  // comes near the band's edge (slack 128..8192, as in v2).
  let slack: i32 = BAND_SLACK;
  let segCount: i32 = -1;
  for (let attempt: i32 = 0; attempt < 7; attempt++) {
    const kMin: i32 = minI(0, N - M) - slack;
    const kMax: i32 = maxI(0, N - M) + slack;
    const found: i32 = myersSegment(a, ox, b, oy, N, M, kMin, kMax);
    if (found < 0) {
      slack *= 2;
      continue;
    }
    if (segMinK <= kMin + BAND_MARGIN || segMaxK >= kMax - BAND_MARGIN) {
      slack *= 2;
      continue;
    }
    segCount = found;
    break;
  }
  if (segCount < 0) return -1;

  // The runs, with the prefix and suffix keeps.
  const allRuns = new Int32Array(2 * (segCount + 2));
  let rc: i32 = 0;
  if (prefix > 0) { allRuns[2 * rc] = KEEP; allRuns[2 * rc + 1] = prefix; rc++; }
  for (let t: i32 = 0; t < segCount; t++) {
    allRuns[2 * rc] = segRuns[2 * t];
    allRuns[2 * rc + 1] = segRuns[2 * t + 1];
    rc++;
  }
  if (suffix > 0) { allRuns[2 * rc] = KEEP; allRuns[2 * rc + 1] = suffix; rc++; }

  const bodyLen: i32 = buildPatch(allRuns, rc, A, aBase, B, bBase);
  outBuf = out;
  return bodyLen;
}
