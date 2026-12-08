---
type: Verification Guide
title: Performance benchmarks
description: Backend timing and macOS/Windows app comparisons, with the limits of each measurement.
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
---

# Performance benchmarks

The [optimization decision log](../performance-experiments.md) tracks hypotheses,
per-change timings, reproduction commands and keep/revert decisions. Diff navigation
measures browser key dispatch through React commit; split-row construction measures
the model in Node. Neither measures native Git or time to displayed pixels.[^experiments]

`npm run bench:fixtures` writes deterministic repositories with `git fast-import`
(small, 100k-commit/566-ref history, and 10,000 working entries) and, with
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
`tabOpenTotal` includes open plus the combined snapshot/history read, including
automatic paging to HEAD (up to 2,000 rows). `historyFirstPage` remains exactly the
standalone 200-row history request, so these scenarios measure different scopes.[^harness]
`snapshotHistoryRefresh` measures changed refs while retaining a near-top target;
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
[^clients]: Per-app UI checks, repository guard, focus fallback, soak sampling and installed size.
