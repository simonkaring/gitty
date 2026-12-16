# Optimization goal and decision log

**Goal:** Reduce the cost of navigating large Git histories and reviewing large diffs. Try one change at a time against the last kept implementation. Keep a change when its target workload improves, the results justify the added complexity, and correctness checks pass. Revert inconclusive changes. Record the workload, baseline, result, scope and decision even for rejected experiments.

## Windows baseline — 2026-12-16 (G2-01)

Release application code at `37ff13d`, Windows x64 build 26300, AMD EPYC
9V74 VM, 16 logical processors, 64 GiB, Git 2.56.0.windows.4, Node 26.13.1.
See [reproduction commands](development.md#performance-benchmarks). No
production changes were compared. All times below are milliseconds.

### Native reads

Each cell is **commit-graph disabled / present**. Three warm samples per
state (median), after a separate first invocation. Ran off first, then wrote
and verified reachable graphs on the disposable repositories. This order
can favor the second run. Each complete count matched the reference walk on
every iteration. The 20,000-line fixture was rebuilt from its 11-commit base
after an interrupted write, without origin; `diff --numstat` confirmed
10,000 insertions and 10,000 deletions. Its row is a repository benchmark,
not diff rendering.

| Fixture (commits) | Tab open | Status | First ≤200 | Full history | Search |
|---|---:|---:|---:|---:|---:|
| Small (2,010) | 629 / 581 | 73 / 72 | 223 / 210 | 745 / 719 | 183 / 171 |
| Large history (100,300) | 1,588 / 1,109 | 338 / 321 | 902 / 389 | 27,729 / 27,925 | 865 / 496 |
| Wide status (1,000) | 3,353 / 3,369 | 2,922 / 2,913 | 206 / 207 | 411 / 400 | 117 / 111 |
| Large diff (11) | 629 / 620 | 127 / 128 | 202 / 204 | 206 / 201 | 99 / 101 |

First invocations on large history: tab open 1,891 / 1,205, first page
843 / 398, full walk 28,964 / 27,767. The OS cache was not flushed.
Warm raw `rev-list` for the first 200 IDs took 585 / 133; Gitty also reads
refs and metadata. The first 5,000 rows took 2,155 / 1,684. Full history
means 502 requests with 509 direct Git launches, not 100,300 rows rendered.
On 10,000 working changes, raw status took 821 / 829; Gitty's
[status](../crates/gitty-core/src/repository.rs) also fingerprints content.

### Desktop, IPC and remote actions

Built `gitty-bench.exe` with `src-tauri/tauri.bench.conf.json` (SHA-256
`8d7060c0172be28552faaa721360df73d077c59072f4d3250b5c269846c0258b`).
Both desktop scenarios alternated graph state, one warm-up then three runs
per state. Each started a fresh process and WebView2 profile on a mirror copy
of large history. Native benchmark recents persist. The Windows session was
disconnected: these are verified WebView DOM/canvas and keyboard responses,
not screen presentation or interactive display performance.

- Standard: first launch to keyboard response 2,699 / 2,419 (warm-up);
  measured medians 2,558 / 2,165 to laid-out rows, 2,664 / 2,278 to keyboard
  response. Paging 400 → 2,000 took another 2,017 / 2,115. External ref
  change to verified new HEAD took 1,765 / 1,350.
- Workspace: opening a pre-registered second copy took 2,041 / 1,534;
  returning to the first tab's saved selection took 128 / 102. Median
  process-family private MiB went from 203 to 283 off and 190 to 261 on.
  Short idle CPU samples went from 1.69% to 0.85% off and 1.69% to 1.41% on
  (one logical core; individual samples up to 11.52%). No CPU improvement
  inferred. Only processes present at both snapshots contribute CPU.
- After switching back, a trivial `app_launch_path` round trip took 1.8 / 1.8;
  `repository_history` took 712 / 289 including Git for 200 rows (~42.9 kB
  re-encoded JSON). Median of per-run medians, five calls after one warm-up.
  Different repository copies and workloads preclude subtracting backend
  timings to estimate serialization overhead.
- [Local transport](../scripts/bench/remote.py): persistent release CLI,
  isolated bare origin, graph disabled, one warm-up and five samples. No-op
  fetch 441, fetch one peer commit 505, push one local commit 851. Setup and
  independent ref checks excluded; no network, credentials or SSH.

**Decision:** keep the existing engine and graph worker. The commit-graph
helped early history on this fixture, not the complete walk. With identical
layout sources, `node --expose-gc scripts/bench-graph.mjs --runs 9` measured
28–31 ms for the synthetic 100k/300-open layout alone. Profile the per-page
[`cat-file --batch`](../crates/gitty-core/src/commit.rs) lifetime and wide
status fingerprinting separately before attempting changes. Launch counts
alone do not establish how much time a persistent process would save.

## History graph — 2026-11-20

**Kept both experiments:** index reserved lanes by commit ID, then avoid temporary parent sets/arrays for the common zero- or one-parent commit. On the synthetic 100,300-commit, 300-open-branch workload, median full layout fell from **461.0 to 44.3 ms** and median paged layout to 10,000 rows fell from **97.9 to 21.2 ms**. These are Node layout timings; they exclude Git, worker transfer and browser rendering. See the [graph experiment log](perf-graph-experiments.md) for isolated results, workload equivalence checks and the noise control. Reproduce the combined comparison with `node --expose-gc scripts/bench-graph.mjs --baseline ab3d690 --runs 31`.

## Diff review — 2026-11-20

Starting revision `ab3d690`, Windows 11 Enterprise build 26300, Node 26.13.1, headless Edge 157.0.4341.60. Numbers are local medians; lower is better.

| Experiment | Baseline → candidate | Decision |
| --- | --- | --- |
| D1. Size the split line-number gutter once per hunk-list/layout change; skip the scan in unified view. | ms per key update: unified **4.245 → 1.995**, split **7.030 → 4.930** | **Keep.** Both layouts benefit and the expensive scan now depends only on its inputs. |
| D2. Build paired rows in place using one cursor per side, instead of buffering additions/removals and flushing on every context line. | ms per model: sparse **1.564 → 1.060**, replacement **1.006 → 0.630** in isolated runs. | **Reverted after replication.** Initially promising, but the sparse result reversed on a rotated repeat. Full row data matched, including original selection indices. |
| D3. Preallocate one row slot per input line on top of D2; trim unused slots at the end of the hunk. | Sparse/replacement: D2 **1.060/0.630**; D3 **1.946/1.569**, repeat **2.309/0.802**, revert to D2 **4.877/2.195** ms. | **Reverted.** Changing machine load swamped the isolated timings. The rotated run favored preallocation, but the gain was inconsistent across runs; insufficient evidence for reserving surplus slots and tracking another counter. |

**D1 replication:** after restoring the original pairing code, removed the gutter change, measured, reapplied and measured again. Unified **4.615 → 2.008** and split **9.195 → 4.785** ms/key; the improvement repeated in both layouts.

**Load cross-check:** ran D2, the original, and D3 in one process, rotating timing order every batch. Sparse medians were **4.677 / 6.953 / 3.390** ms respectively; replacement medians were **2.574 / 7.736 / 2.369** ms. Some batches exceeded 30 ms per model. Repeating the rotated comparison produced **4.779 / 3.287 / 2.479** ms sparse and **2.217 / 2.679 / 2.453** ms replacement. D2 lost to the original on sparse input and D3 lost to D2 on replacements in that repeat. With this much variation, neither rewrite earned its place.

### Reproduce

- **D1:** `node src/components/split-diff.smoke.mjs --bench-navigation` with Playwright Chromium installed (`npx playwright install chromium`), or set `CHROMIUM_EXECUTABLE_PATH` to a Chromium executable. Run with the same harness on each revision. The Vite dev fixture uses 20,000 input lines. Two warm-up and seven measured batches alternate 40 ArrowDown/ArrowUp events between the same two visible lines; every key must commit the expected active row. Measures event dispatch through React commit in a browser, excluding paint, startup and Git.
- **D2/D3:** `node scripts/bench/diff-pairing.mjs` on Node with TypeScript stripping (tested on 26). Each deterministic shape has 20 hunks × 1,000 lines; sparse changes yield 19,820 rows, dense unequal replacements with metadata yield 10,420. Median of nine measured batches of 40 model builds after three warm-up batches. No React or DOM. For a rotated comparison, pass paths to additional `splitDiff.ts` source versions; the script deep-compares the row lists before timing. For example in PowerShell:

  ```powershell
  $baseline = Join-Path $env:TEMP "gitty-splitDiff-$([guid]::NewGuid()).mts"
  git show ab3d690:src/model/splitDiff.ts | Set-Content -Encoding utf8 $baseline
  node scripts/bench/diff-pairing.mjs $baseline
  ```

- **Correctness:** The Edge smoke test passed with D1 and D2 in place, including paired column alignment, six-digit line fixture, original staging indices, virtualized scrolling, wrapping and keyboard focus in both layouts. After restoring the original pairing code, two smoke runs raced font measurement or the scroll update. Replaced the fixed initial scroll delay with waits for the measured scrollbar and deep virtual window; both layouts passed with D1 alone. The row-model benchmark deep-compared both fixtures across all three implementations. These checks use synthetic diffs.
- **Tests:** `WorkingChanges.test.ts` and `splitDiff.test.ts` passed (67 tests), including a same-path diff refresh that widens the gutter from four to six digits. The full frontend run during the experiment had one unrelated failure: this host's `en-DK` locale formats the date as `6 Nov`, while `dates.test.ts` expects `Nov 6`.
