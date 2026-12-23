---
type: Verification Guide
title: Performance benchmarks
description: Backend timing and macOS/Windows UI-client comparisons, with the limits of each measurement.
status: draft
sources:
  - id: fixtures
    resource: ../../scripts/bench/fixtures.mjs
  - id: backend
    resource: ../../scripts/bench/backend.mjs
  - id: harness
    resource: ../../crates/gitty-core/src/bench_tests.rs
  - id: apps
    resource: ../../scripts/bench/apps.mjs
  - id: probe
    resource: ../../scripts/bench/probe.swift
  - id: launch
    resource: ../../crates/gitty-core/src/bench_tests.rs
  - id: development
    resource: ../development.md
  - id: process
    resource: ../../crates/gitty-core/src/process.rs
  - id: windows
    resource: ../../scripts/bench/apps-windows.mjs
  - id: windows-probe
    resource: ../../scripts/bench/probe-windows.ps1
  - id: windows-history
    resource: ../../scripts/bench/history-windows.mjs
  - id: windows-history-build
    resource: ../../src-tauri/tauri.bench.conf.json
  - id: windows-history-test
    resource: ../../src/components/HistoryGraph.ui.test.tsx
  - id: clients
    resource: ../../scripts/bench/clients-windows.mjs
  - id: experiments
    resource: ../performance-experiments.md
  - id: tui-bench
    resource: ../../scripts/bench-tui.py
---

# Performance benchmarks

The [optimization decision log](../performance-experiments.md) tracks hypotheses,
per-change timings, reproduction commands and keep/revert decisions. Diff navigation
measures browser key dispatch through React commit; split-row construction measures
the model in Node. Neither measures native Git or time to displayed pixels.[^experiments]

`npm run bench:fixtures` builds synthetic repositories with `git fast-import`
(small, 100k-commit/566-ref history, 10,000 working entries and a 20,000-line diff) and, with
`--real`, clones git/git. Every fixture's `origin` fetches from itself, so
background fetches finish locally without changing what the apps draw.[^fixtures]

`npm run bench:backend` builds `gitty-core`'s ignored
`bench_tests::backend_benchmark` test in release mode. The comparison script
selects the core package for current revisions and the legacy desktop package
for older baseline worktrees. It calls the same `Service`/`Repository` methods as the
Tauri commands inside the per-request deadline, counts Git launches with the
test-only spawn counter, and records raw `git` floors for status and the first
200 history entries. It covers native reads only: no IPC, React rendering, WSL
or SSH.[^backend][^harness]
First invocations are retained separately from warm samples. The table shows
the last warm launch count; JSON retains each count, Git version and graph
status. Repository or scenario errors fail the run. Earlier scenarios
may already have warmed the filesystem. `--full-history` pages until there is
no cursor and verifies each count against a separate walk of the visible tips
and HEAD, excluding the stash index. This checks cardinality, not ordering.
Each page has its own request deadline; no UI accumulates the returned rows.
Raw Git comparisons use the native read environment and skip Gitty parsing.

The [Windows G2-01 measurements](../performance-experiments.md#windows-baseline--2026-12-16-g2-01)
separate fresh-process desktop readiness from backend page and full-walk
latency. On the synthetic 100,300-commit history, the graph helped the first
page but not the complete walk. Do not extrapolate to cold OS caches or SSH.

`tabOpenTotal` includes open plus the combined snapshot/history read, including
automatic paging to HEAD (up to 2,000 rows). `historyFirstPage` remains exactly the
standalone 200-row history request, so these scenarios measure different scopes.[^harness]
`snapshotHistoryRefresh` forces a fresh read with a near-top target without moving refs;
`commitEditEligibility` measures the deferred containment check separately from
`commitDetail`, so moving work off the rendering path is not reported as eliminating it.[^harness]

`npm run bench:apps` (macOS) quits both apps, launches each through
LaunchServices with the repository argument (`app_launch_path` for Gitty,
`-p` for GitKraken), and uses a Swift probe for window timing, pixel-based
visual completion, and process-family footprint and CPU (including reaped
children; WebKit/Electron helpers are found by macOS's responsible process).
By default Gitty runs from a re-identified copy so its WebKit tab storage is
empty; GitKraken uses the user's profile. Visual completion cannot distinguish
a finished graph from a static loading state.[^apps][^probe][^launch]

`npm run bench:apps:windows` compares release Gitty with any of GitCraft,
GitKraken (`-p <repo>`) and GitHub Desktop (`--cli-open=<repo>`) on the same
fixtures after warm-up, alternating forward and reversed app order. Apps start through the shell so
daemons they leave behind cannot hold the runner's output pipe open. It refuses
to stop apps that were already running and uses the current Windows profile. The probe records
first visible window, sampled on-screen settling (not graph readiness),
live descendant private/working-set bytes, and sampled idle CPU. It cannot
attribute detached or short-lived child processes; working sets can double-count
shared pages. Deep paging, refresh latency, and scrolling are out of scope.[^windows][^windows-probe]

On 2026-12-02, the Windows 11 Enterprise build 26300 Hyper-V VM (AMD EPYC
9V74, 8 cores / 16 logical processors, 64 GiB, Git 2.56) compared Gitty
(`gitty-bench.exe`), GitCraft 0.4.1 (portable ZIP), GitKraken 12.7.0 and GitHub
Desktop 3.7.1 on the three synthetic fixtures and a torvalds/linux clone
(1,509,232 commits on `master`, 960 refs, commit-graph written by fetch, origin
pointed at itself; 13 case-colliding paths show as changed on NTFS), three runs
each after warm-up. GitHub Desktop was onboarded without sign-in and had each
repository added once, so `--cli-open` opened it directly. Medians on
`large-history`: first window 76, 84, 1,120 and 544 ms; private memory 208, 323,
1,928 and 666 MiB; idle CPU 0.2%, 0.0%, 115% and 0.0% of one core. On linux the
18 s sample caught GitCraft mid-load (317 MiB in two runs, 3,980 MiB in one), so a
single 40 s check run with `PrintWindow` snapshots was recorded: GitKraken showed
the graph, GitCraft still showed "No commits yet" at 3,706 MiB and ~14 cores,
GitHub Desktop opened its Changes view, and Gitty's WebView2 snapshot was blank
(not evidence either way). Private memory there was 400, 3,706, 2,032 and 675
MiB. GitCraft's process tree had no WebView children; Gitty's included WebView2.
Visual settling was unavailable because another window partly covered the apps.
Competitors used the user's profiles and restored tabs.[^windows][^windows-probe]

`npm run bench:clients:windows` reads each client's own UI over a loopback-only
debug port and times history rows, an external ref update, a 10,000-entry change
count, a 20,000-line diff and commit search from launch, after the toolbar names
the repository under test. On 2026-12-03 (same VM, fresh linux clone without a
commit-graph) medians of three runs for Gitty, GitKraken 12.7.0 and GitHub
Desktop 3.7.1 were: history on `large-history` 1.61 / 5.62 / 0.79 s and on linux
13.77 / 17.76 / 0.90 s (GitHub Desktop renders a paged list, no graph); external
commit 0.97 / 0.87 s, GitHub Desktop not within 60 s and not within 20 s after
`focus-windows.ps1` confirmed real focus (3/3); change count 2.42 / 5.49 /
0.98 s; diff 1.76 / 6.48 / 1.06 s; search 500 commits back on `large-history`
1.49 / 2.04 s. On linux, GitKraken found it in 4.15 s; Gitty's search ended
with "Search couldn't finish: Non-UTF-8 Git paths or metadata cannot be
represented by the JSON contract" in all runs (old kernel commits; GitKraken
only searches commits it has loaded, so its deep searches return 0 results).
GitHub Desktop has no commit search. Diff scroll p95 frame gaps were 31 ms for
every app: the VM display's cadence, not a difference. Installed size: Gitty 45
MiB (executable plus bundled GCM; WebView2 is part of Windows), GitKraken 1,281,
GitHub Desktop 688, GitCraft 27 MiB. A 30-minute soak with all four apps on linux
at once measured private memory at 2 → 30 min of 640 → 652, 1,543 → 1,529, 660 →
672 and 321 → 326 MiB (GitCraft: 1,501 MiB at 1 min while loading) and CPU at
5 min of 0.0, 0.3, 0.0 and 0.0%. The 1-minute CPU sample predates the fix that
counts only processes alive in both snapshots and is not used. Screen-based
settling for GitCraft failed: the Windows session was disconnected (`query user`
showed `Disc`), so nothing was on screen to capture. GitHub Desktop's first
CDP connection after a cold start timed out in three warm-up launches.[^clients]

Between 2026-12-03 and 2026-12-08 the same runner, extended with pseudo-console and
OCR drivers, measured the terminal clients and GitCraft (medians of three runs).
Gitty's TUI / gitui 0.28.1: history 1.45 / 0.15 s on `large-history` and 13.2 /
0.20 s on linux (gitui streams HEAD's log); change list 2.17 / 0.63 s (gitui shows
no total, so its first listed file was timed); diff 1.49 / 0.15 s; search 500 back
on `large-history` 2.03 / 9.98 s; on linux the TUI shows the same non-UTF-8 search
error as the desktop app, and gitui had not found it after 2 min. The TUI does not
watch the repository: an external commit showed 1.4 s after pressing `r` (its
header's `↑1`), gitui showed it in 1.99 s. A 30-minute soak on linux held 499 and
82 MiB at 0.0–0.8% and 1.5–2.6% CPU; executables are 8 and 9 MiB. Rerun search
for the desktop apps with the shared first-words query: Gitty 1.36 s, GitKraken
1.89 s on `large-history`, GitKraken 4.38 s on linux.

GitCraft (natively drawn) only updates its window while the session is displayed:
with the session disconnected its window stayed on "No commits yet" while it used
~14 cores. It was measured with the session moved to the VM console (`tscon`) at
1920×1080; real clicks were blocked while an elevated window was in front
(integrity level), and `PrintWindow` returned stale frames for its GPU window, so
`window-ocr.ps1` copies the screen when the window is on top. Results: change list
2.19 s, diff 7.17 s. Its history was on screen but not timed: it opened about 280
commits below the newest on linux (the check then only knew the newest 80
subjects; now 1,000), and 300 graph lanes cut `large-history` messages to one word.
Refresh and search depend on that check and were not measured.[^clients]

On 2026-12-02, on the same VM and that day's linux clone, `bench:backend` (3 iterations)
measured median tab open 2.15 s, status 458 ms (raw Git 240 ms), first history
page 1.35 s (raw Git first 200: 1.20 s), 5,000 history rows 2.48 s, commit detail
67 ms and search 1.50 s. `bench:history:windows --repo <linux> --runs 2`
measured usable graph 19.67 s with commit-graph off and 10.89 s on, 2,000 rows
in 7.08 / 7.37 s, 31 ms p95 scroll frame gaps, and external ref update to the
new HEAD row in 18.08 / 7.67 s.[^backend][^windows-history]

`npm run bench:history:windows` uses a separately identified Gitty release
build and attaches to a fresh WebView2 via a temporary loopback endpoint. On a
disposable copy of `large-history` (or `--repo`) it measures graph layout/keyboard readiness,
older pages, tail navigation, scroll animation-frame gaps, and watcher-driven
publication of a new HEAD. Its A/B toggles Git's commit-graph before launch.
Raw results include per-page elapsed time and idle frame gaps at the same depth
as the scroll sample.
These measurements include automation overhead and exclude display presentation
and GitCraft. Rows may exist before the graph canvas has matching layout; the
readiness check requires both.[^windows-history][^windows-history-build][^windows-history-test]

`--workspace` instead measures one and two loaded tabs, then checks the
original selection on return. A separate native open/close registers the
second copy in Recents before the first memory sample. Fresh WebView profiles
do not reset native benchmark recents. CPU is a percentage of one logical core
for matching live PIDs and creation times in both snapshots; detached or
short-lived processes can be missed. Tauri IPC samples include command work;
JSON size is estimated by re-encoding the response, not measured wire bytes.
The [local remote benchmark](../../scripts/bench/remote.py) times real stdio
fetch and push against a disposable bare repository. It does not measure
network latency, sign-in or SSH repository sessions.[^clients][^windows-history]

On 2026-11-20, the Windows 11 Enterprise build 26300 Hyper-V VM (AMD EPYC
9V74, 4 guest cores / 8 logical processors, 32 GiB) ran Gitty's release history
benchmark on the 100,300-commit synthetic fixture. Three measured runs per
variant after one warm-up gave commit-graph-off → on medians of **2.44 → 2.01 s**
to keyboard readiness, **2.02 → 1.92 s** to page from 400 to 2,000 rows,
**31 → 31 ms** p95 scroll frame gap, and **1.61 → 1.23 s** from external ref
update to the new HEAD row. The results describe this fixture and VM, not
physical presentation, watcher debounce in isolation, or GitCraft.[^windows-history]

After batching spool writes and reducing client append work, a same-VM rerun
showed no consistent end-to-end gain to 2,000 rows (1.92 s off, 1.98 s on).
With the commit-graph on, paging to 10,000 took a median 5.92 s over three runs
after warm-up; median individual pages were 86–96 ms across depth bands. Idle
and deep-scroll p95 frame gaps both measured 31 ms. There was no pre-change
10,000-row baseline, and page durations include UI/IPC and automation overhead,
not just Git process time.[^windows-history]

Results are local observations for one machine and app version; record the
scope and date with any claim. See the development guide for invocation.[^development]

On macOS/M1 Pro (2026-11-03), five-iteration back-to-back native benchmarks using
the pre-change release binary and the exit-notification/macOS-shim change measured
small-repository `open` 140 → 47 ms, `state` 46 → 15 ms, first history page
154 → 61 ms, and commit detail 343 → 106 ms, with unchanged launch counts.
`GITTY_TRACE_PROCESS=1` records program-only spawn/total times (not arguments or
credentials); across both repositories, median captured Git time fell 35.1 →
11.7 ms. These are loaded-machine observations, not universal floors: git/git's
first page regressed 716 → 1578 ms while its raw Git floor also rose to 1558 ms,
so long-walk wall times do not isolate launch overhead.[^backend][^harness][^process]

On 2026-12-13 an Apple M1 Pro (macOS 27.2.1, Git 2.54, Node 26.15, HEAD
`b1bc647`) ran `bench:fixtures` without clones, `bench:backend` (5 iterations,
3 for 5,000 rows and search) and `scripts/bench-graph.mjs` (9 runs). Medians on
`small` / `large-history` / `wide-status`: `open` 25 / 40 / 24 ms,
`tabOpenTotal` 118 / 779 / 652 ms, `snapshotRefresh` 78 / 289 / 623 ms,
`status` 44 / 214 / 627 ms, `historyFirstPage` 35 / 503 / 29 ms,
`history5000` 110 / 700 / 63 ms, `commitDetail` 10 / 10 / 11 ms, `search`
33 / 547 / 19 ms, `rawGitFirst200` 20 / 492 / 16 ms. Graph layout:
`linear-100k` 22.3 ms, `fixture-100k-300open` 22.1 ms, `braided-50k-w16/64/256`
14.1–14.6 ms, `fixture-2k-small` 0.35 ms, paged 10,000 rows 6.4 and 7.3 ms. This
run has no Linux kernel or git/git clone and no app-level measurement; the
`bench:graph` baseline and candidate were the same unmodified file, so its printed
deltas are noise, including the 31.8% line on `buildEdgeIndex braided-50k-w64`
(0.82 → 1.08 ms). The numbers are not comparable with the 2026-11-03 macOS run
below: both used this machine's class of hardware, but the binary and Git setup
differ. The summary table lives in [the README](../../README.md#benchmarks).[^backend][^fixtures][^development]

On the same machine, 2026-12-14, `npm run bench:apps -- --apps
gitty,gitkraken,github-desktop,gitcraft --runs 3` compared Gitty 0.1.0
(isolated copy, empty WebKit storage), GitKraken 12.7.1 and GitHub Desktop
4.0.0 (user profiles) and GitCraft 0.4.2 (app bundle; `app.ron` set to the
repository under test and restored afterwards) on `small`, `large-history` and
`wide-status`, one warm-up each. First window / window stops changing / CPU
time to settle, medians: `small` 348 / 902 ms / 1.94 s (Gitty), 4.45 / 4.73 s /
11.50 s (GitKraken), 1.19 / 1.19 s / 3.16 s (GitHub Desktop), 510 / 861 ms /
0.97 s (GitCraft); `large-history` 358 / 995 ms / 2.36 s, 4.49 / 4.79 s /
13.43 s, 1.18 / 1.18 s / 3.13 s, 499 / 955 ms / 1.16 s; `wide-status` 366 /
1.93 s / 5.65 s, 4.56 / 4.87 s / 14.79 s, 1.19 / 1.19 s / 2.85 s, 452 / 452 ms
/ 1.12 s. Loaded and after-30-s-idle memory: 184/178, 991/746, 217/171, 149/149
MB (`small`); 215/211, 1,244/828, 229/173, 157/157 MB (`large-history`);
159/155, 1,085/743, 239/174, 122/122 MB (`wide-status`). Idle CPU 1.3 / 4.1 /
0.5 / 0.0%, 1.0 / 8.2 / 0.5 / 0.0%, 1.1 / 6.3 / 0.5 / 0.3%. Process counts
7/11/5/3, 7/11/5/3 and 6/11/5/2. Bundle sizes 129, 638, 1,155 and 46 MB.
Limits: GitHub Desktop recorded one window change (the window itself) in all
nine runs, so its completion time equals its first-window time and is not a
separate measurement; GitCraft lost the capture in one `wide-status` run
(SCStream error -3811), so that median uses two runs; one GitKraken `small`
sample read 13.2% idle CPU against a 4.1% median; pixel completion cannot
separate a finished graph from a loading state, and memory sums can
double-count shared pages. These numbers replace the 2026-12-13 Gitty/GitKraken
pair (first window 350 / 4.17 s, 350 / 4.76 s, 348 / 4.31 s), which used the
same method on a different day. ArezGit was not measured: its download page
offers Windows and Linux packages and macOS only as a waitlist. Not verified:
whether GitHub Desktop displayed the repository under test during those runs;
its window was checked by hand only before the run started.[^apps][^probe]

On 2026-12-14 the same machine ran `bench:fixtures --linux` (a `torvalds/linux`
clone, 1,510,575 commits, 962 refs, 6 GB), then `git commit-graph write
--reachable`, `bench:backend --repos <linux>` (5 iterations) and
`bench:apps --repos <linux> --apps gitty --runs 3`. Medians with the
commit-graph: `open` 53 ms, `tabOpenTotal` 1.71 s, `snapshotRefresh` 566 ms,
`status` 450 ms (raw Git 344 ms), `historyFirstPage` 1.16 s (raw Git first
200: 1.13 s), `history5000` 1.59 s, `commitDetail` 18 ms, `search` 1.24 s.
App: first window 344 ms, window stops changing (pixel-based) 3.18 s, CPU time
to settle 8.29 s, loaded memory 442 MB, 438 MB after 30 s idle, idle CPU 1.7%,
7 processes. Before the commit-graph, one `bench:backend` run measured
`tabOpenTotal` 10.91 s and `search` 10.36 s, while raw Git first 200 alone
took 10.12 s: on this clone the graph file, not Gitty, set that floor. These
rows answer the macOS column of the README's OS table; they are not a port of
the Windows VM method, which used a different clone, app version and window
readiness check.[^backend][^apps][^fixtures]

On 2026-12-23, an Apple M1 Pro (macOS 27.2.1, 16 GiB, arm64, Git 2.54.0, Rust
1.98.1, Node 26.15.0, checkout `9aa2769` plus local fixes) rebuilt the four
synthetic fixtures and repeated `bench:backend` (5 iterations, 3 for 5,000 rows
and search) without a commit-graph. Warm medians on `small` / `large-history` /
`wide-status` / `large-diff`: `open` 28 / 44 / 29 / 27 ms, `tabOpenTotal` 130 /
815 / 801 / 205 ms, `snapshotRefresh` 82 / 300 / 757 / 169 ms, `status` 49 / 200
/ 795 / 140 ms, `historyFirstPage` 40 / 553 / 34 / 28 ms, `history5000` 128 /
783 / 72 / 28 ms, `commitDetail` 11 / 12 / 13 / 12 ms, `search` 38 / 605 / 22 /
14 ms, `rawGitFirst200` 15 / 509 / 11 / 6 ms. These are local observations on a
fresh no-graph fixture set, not a speedup comparison against earlier macOS rows.

`scripts/bench-tui.py --generate` generates a 200,000-commit synthetic merge
fixture (empty trees, 2,000 merges) and runs the release `terminal_benchmark`;
peak RSS reads Linux `/proc/self/status` `VmHWM` and is `null` on macOS. On the
same macOS host on 2026-12-23, the pre-fix run opened in 1,030 ms, paged 2,000
pages in 20,310 ms (layout/render 877 ms), with 50k/100k/150k/200k checkpoints at
4.75/9.72/14.87/20.31 s. After the terminal worker switched from a
`pre_exec(setsid)` fork hook to direct `posix_spawn` with `POSIX_SPAWN_SETSID`,
two runs on newly generated fixtures measured 17,390 ms (open 1,055 ms,
layout/render 750 ms; checkpoints 4.22/8.52/12.95/17.39 s) and 16,860 ms with
`GITTY_TRACE_PROCESS=1` (open 913 ms, layout/render 733 ms; checkpoints
4.14/8.49/12.69/16.86 s). In the traced run the median `git` spawn was flat at
0.345/0.337/0.343 ms for the first/mid/last 100 launches. These are single-host
observations on empty-tree fixtures, not a general large-repository or
cross-platform speedup claim; the [TUI parity plan](../tui-parity-plan.md) and
[process launch](../../crates/gitty-core/src/process.rs) hold the details.[^tui-bench][^process]

The README also lists third-party numbers for the Linux kernel, collected rather
than measured here on 2026-12-14: GitKraken Desktop 11.5 opens the repo in 1.7 s
(9.9 s in 11.4, GitKraken's own blog, 2025-10); Git Revenge reports 415 ms to
the first 100 graph rows and 16.2 s to load and lay out all history on a
Windows i9, with 1,503,174 commits and a commit-graph (its author's post,
2026-11); the gitui README's RustBerlin talk table reports reading the whole
history in 24 s (gitui, 170 MB), 57 s (lazygit, 2.6 GB) and 4 min 20 s (tig,
1.3 GB) on a clone of over 900k commits. These differ in clone, OS, app version
and what "loaded" means, so they are not a ranking and are not comparable with
Gitty's rows. Do not restate them without their source and that limit.[^backend][^apps]

GitButler and GitCraft have no published Linux kernel timings and appear as
"not measured" in that table; GitCraft keeps its 326 MiB Windows figure for
30 minutes after launch. GitButler's
`crates/but/tests/performance` harness times `but status`, `but worktree new`
and TUI startup on synthetic changes (one 400 MiB binary, 240 edited files, a
fragmented object database), not a 1.5-million-commit repository. GitCraft has
now been measured on macOS as well; see the four-client run above. gitoxide is plumbing, and its Linux
kernel numbers cover clone, walk and checkout, not a client window: 43 s full
clone on an M1 Pro against 115 s for `git` (discussion #579, 2022-11), a
1,002,691-commit walk in 5.69 s uncached against 8.87 s for libgit2 (discussion
#74, 2021-04), and a v5.16 checkout in 874 ms on tmpfs with 10 cores
(discussion #349, 2022-03).

On 2026-12-14 `scripts/bench/tui.mjs` ran the same scenarios for terminal
clients on the same Apple M1 Pro (macOS 27.2.1, Git 2.54): Gitty TUI,
gitui 0.28, lazygit 0.68 and tig 2.6, each in a 160×48 pseudo terminal through
`scripts/bench/pty-bridge.py`, read with `scripts/bench/screen.mjs`. `script`
cannot be used: it needs a terminal on its own standard input. Medians of three
runs after a warm-up. History on screen on `large-history` (100k commits): 367 ms
Gitty TUI, 307 ms gitui, 1.20 s lazygit, 132 ms tig; on linux (1,510,572
commits): 2.36 s, 306 ms, 1.42 s and 453 ms. Refresh: lazygit 1.02 s by itself;
Gitty TUI 3.06 s and tig 1.02 s after their refresh key. Search 500 back on
`large-history`: Gitty TUI 3.44 s, gitui 3.27 s; on linux Gitty refused with
the non-UTF-8 contract error and gitui showed nothing within 30 s. That run
predates the [search change](history-search.md) that matches undecodable
metadata; the terminal benchmark has not been rerun. Resident
memory and idle CPU two minutes after launch on linux: Gitty TUI 271 MB / 0.1%,
gitui 88 MB / 0.9%, lazygit 674 MB / 0.4%, tig 1,790 MB / 105% — tig is still
reading the whole log there, which matches its published minutes-long number.
These numbers time the first screen, so they do not reproduce the published
whole-history reads of gitui, lazygit and tig; the README table says so per row.
RSS sums shared pages twice and the soak is two minutes, not thirty.

Related: [working changes at scale](working-changes-at-scale.md) and
[verification scope](demo-and-native-verification.md).

[^fixtures]: Fixture shapes and self-pointing `origin`.
[^backend]: Scenario table and result files.
[^harness]: `measure`, `bench_repository`, raw Git floors.
[^apps]: Launch, quit, isolated Gitty copy, memory and idle CPU sampling.
[^probe]: `related`, `usage` and `watch`.
[^launch]: `launch_path` and `app_launch_path`.
[^development]: Performance benchmarks section.
[^process]: `native_git_program`, `ChildWait`, and program-only trace output.
[^windows]: Warm-ups, alternating runs, medians, machine specs, executable hashes, and raw JSON.
[^windows-probe]: Windows window sampling, process snapshots, and owned-app cleanup.
[^windows-history]: Disposable fixture, WebView attachment, scripted interactions, and timing.
[^windows-history-build]: Release configuration with a distinct binary and app identifier.
[^windows-history-test]: Pending history rows and the canvas layout row count.
[^experiments]: Large-diff workloads, comparisons, checks and decisions.
[^tui-bench]: TUI 200k-commit paging benchmark script and macOS pre/post-fix runs.
[^clients]: Per-app UI checks, repository guard, focus fallback, soak sampling and installed size.
