[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/midorima66/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/midorima66/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# Diff two texts faster

Entry for [diff-speed-01-run-20261126 on make.fun](https://make.fun/bounty/diff-speed-01-run-20261126):
a faster drop-in for makefun-diff 1.0.0 that returns exactly its patch for
every input.

## How it works

`main.ts` (the kit's driver, unchanged) reads every case from
`/input/cases.json`, answers each with `run` from `solve.js`, and writes
`/output/answers.json`.

`solve.js` (Node 22, no dependencies) reproduces makefun-diff's rule exactly —
same line splitting, same common prefix/suffix trim, same Myers greedy edit
script (deletion wins every tie, no edge pruning, snakes follow every run of
equal lines), same hunks with 3 lines of context — but faster:

- **Line hashing** — every line is hashed to a small integer id once, so the
  search compares integers instead of strings.
- **Flat V-arrays** — Myers runs over one Int32Array per edit depth (values
  hold x+1, 0 means "no path") with no allocation inside the search loop,
  where the reference builds a linked list of path objects for every diagonal
  of every depth.
- **Backtracking** — the edit script is recovered by walking those arrays
  back from (n, m) to (0, 0), which reproduces the reference's path exactly.

Verified locally on the kit practice set: all 4 cases byte-identical to the
reference answers, ~2.2× faster than the house baseline on the same machine
(~0.75 s vs ~1.65 s per run), and 0 mismatches over 3,011 differential
fuzz cases against makefun-diff 1.0.0 (empty texts, missing trailing
newlines, `\r` inside lines, repeated lines).
