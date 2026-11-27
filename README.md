# diff-faster v2 — Diff two texts faster

[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/arief114/diff-faster/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/arief114/diff-faster/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A fast drop-in for makefun-diff 1.0.0, built for the make.fun bounty
"Diff two texts faster, 27 November 2026". `run(input)` returns exactly what
makefun-diff 1.0.0's `diffPatch` returns for the same input — the same edit
script, the same tie-break, the same patch, byte for byte.

## How it is fast

The graded cases are ~97% equal, so the reference's edit script is a long
keep run interrupted by small change clusters. Version 1 ran Myers's greedy
search over the whole middle region, which costs O(D²) where D is the whole
edit distance (~3,800). Version 2 instead:

1. **A driver that never parses JSON.** `main.ts` scans the input file's bytes
   for the cases' string values and hands each one to `run()` as a byte range.
   `solve.js` works on the JSON-escaped text directly: a line is its escaped
   content up to the escaped `\n`, and line equality in escaped form is the
   same as in real form. The only escapes the generator's alphabet can
   produce are `\n` and `\r`; any file containing a `\\` or `\"` escape falls
   back to the house driver's `JSON.parse` path, and the patch is unescaped
   once at the end.
2. **A banded Myers search.** The reference path's diagonal k = x − y stays
   close to the diagonal the texts end on (measured on the practice set: k
   in [−320, +16] while D is ~3,800), so the search only visits diagonals in
   a band around [min(0, N−M), max(0, N−M)] widened by a slack of 128, which
   costs O(D · band) instead of O(D²). The per-depth trace arrays are sized
   to the band too, not to the whole diagonal range, so the search never pays
   to zero-fill diagonals it never visits. The band only ever clips diagonals
   the reference path never reaches, so the search finds the same path the full
   search finds, with the same tie-break (the deletion when a deletion and an
   insertion reach the same point). After the search the path's diagonal range
   is checked: if it ever came near the band's edge the band is widened and
   the search rerun, and if widening does not clear it the case falls back to
   the proven whole-text algorithm, so correctness never depends on the band.
3. **The proven path stays.** For plain `{ old, new }` string inputs, and for
   any case the fast path declines, version 1's algorithm runs unchanged:
   line interning plus a typed-array Myers with the reference's exact
   tie-break (the deletion when a deletion and an insertion reach the same
   point).

## Validation

- Practice set: 4/4 answers byte-identical to the reference.
- Fresh generator seeds: 60 cases (15 fresh seed sets), byte-identical.
- Fuzz: 3,000 adversarial small cases (CRLF texts, bare endings, quotes,
  backslashes, tabs, empty and identical texts), all byte-identical to the
  reference. Final fuzz run: 3,060 cases, 0 failures.

## Layout

- `solve.js` — the entry: `run(input)` plus the fast path and the fallback.
- `main.ts` — the driver the harness runs: reads `/input/cases.json`,
  answers each case with `run()`, writes `/output/answers.json`.
- `LICENSE` — MIT.

---

Built with [make.fun](https://make.fun) — build your own bounty entry with
referral code `2r03560m`: https://make.fun/r/2r03560m
