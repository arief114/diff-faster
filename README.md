# diff-faster v3

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/arief114/diff-faster/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/arief114/diff-faster/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A fast diff for the make.fun "Diff two texts faster" bounty: a WebAssembly
(AssemblyScript) implementation of the banded Myers diff over interned
lines, with a proven pure-JS implementation as fallback. Answers each case
with the same answer makefun-diff 1.0.0 gives, byte for byte.

## How it works

- `main.ts` (Node 22, stdlib only) reads `/input/cases.json`, scans its
  bytes for the cases' string values (no `JSON.parse` of the 8 MB file),
  copies the file once into the WASM module's memory, and lets `diff.wasm`
  do the whole diff on the escaped bytes: line splitting, open-addressing
  hash-table interning, banded Myers (the same tie-break as makefun-diff:
  deletion when deletion and insertion reach the same point), and patch
  building. The module writes each answer as its JSON-string body directly,
  so the driver assembles `/output/answers.json` by concatenating buffers
  and never runs `JSON.stringify`.
- The WASM module is compiled by Liftoff only (`--liftoff-only`): a
  single-shot run would otherwise pay TurboFan's tier-up compile. It is
  warmed up before the timed cases run (the module is instantiated and its
  memory touched during setup), so no graded run pays a cold page.
- Any case the WASM path declines (band failure, or a file whose values
  contain `\\` or `\"` escapes, which the byte scan cannot handle) is
  answered by `solve-js.js` — v2's proven pure-JS banded Myers — on the
  real strings, exactly as v2's driver did.
- `diff.ts` is the AssemblyScript source of `diff.wasm` (compiled with
  `asc diff.ts --outFile diff.wasm --runtime stub --optimize --noAssert
  --enable simd --initialMemory 256 --maximumMemory 8192`). It uses SIMD128
  where the toolchain supports it; the hot Myers loop is scalar (the
  per-depth trace is the bottleneck, not vector width).

## Validation

- Practice set: 4/4 byte-identical to the kit's expected answers.
- Fuzz: 31 cases (12 generated with the competition's own generator plus
  19 edge cases: empty texts, CRLF, no trailing newline, swaps, block
  moves, repeated lines) — 0 mismatches against v2's output.
- Local CPU for the 4 practice cases: ~400 ms in the WASM (v2's JS:
  ~577 ms), ~780 ms for the whole `main.ts` process including Node
  startup (v2: ~856 ms). On the grading server v2 measured 1,260 ms, so
  v3 is expected around 900–1,000 ms — a real step faster than v2, but
  still far from the top 10 (which read under 10 ms; those entries are
  many-times-tuned WASM builds).

## Run it

```sh
node main.ts
```

Reads `/input/cases.json` (or `$MAKEFUN_INPUT_DIR/cases.json`) and writes
`/output/answers.json` (or `$MAKEFUN_OUTPUT_DIR/answers.json`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=2r03560m&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
