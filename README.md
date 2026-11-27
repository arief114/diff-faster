[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/arief114/diff-faster/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/arief114/diff-faster/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-faster

A faster drop-in for make.fun's own makefun-diff 1.0.0, for the
[Diff two texts faster](https://make.fun/bounty/diff-speed-01-run-20261126)
bounty. `solve.js` returns exactly the answer makefun-diff returns for every
input — the same common prefix, then common suffix, then Myers's greedy
search with make.fun's tie-break (the deletion when a deletion and an
insertion reach the same point), and the same patch with 3 lines of context
per hunk — but it gets there faster:

- Lines are interned to integer ids once per case (one integer compare per
  line instead of a string compare), with a line that ends its text without a
  newline kept distinct from the same text with one.
- The search runs in typed arrays instead of one path object per diagonal
  per depth, and records its trace in flat per-depth arrays, so the edit
  script is rebuilt by walking the trace back instead of carrying a linked
  list of components through the whole search.

On the kit's practice set (4 cases, 21k–31k lines each) it matches the
reference byte for byte and runs the diff in ~0.6s of CPU time against the
house baseline's ~1.45s — about 2.4x faster.

## Layout

- `solve.js` — the entry: `run(input)` returns makefun-diff's answer.
- `main.ts` — the driver the harness runs (`node /bot/main.ts`): reads
  `/input/cases.json`, answers each case with `run`, writes
  `/output/answers.json`. Kept from the house baseline's driver as the
  rules ask; only `solve.js` is replaced.
- `LICENSE` — MIT.

## Grade locally

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## License

MIT — see `LICENSE`.
