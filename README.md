# Gitty

**A little clarity for your Git history.** A graph-first desktop Git client for macOS, Windows and Linux.

## Quick start

```sh
npm ci
npm run dev       # browser demo at http://127.0.0.1:1420
npm run desktop   # desktop app
cargo run -p gitty-cli -- tui --repo .   # terminal UI
```

The demo needs only Node 22.12+. The desktop app needs Git 2.37+ and the [Tauri prerequisites](docs/development.md#desktop-prerequisites); the TUI needs Git and Rust.

## Screenshots

![Gitty's history graph](docs/screenshots/graph-dark.png)

| Apple Dark | Material Dark | Working changes |
| --- | --- | --- |
| ![Apple Dark theme](docs/screenshots/apple-dark.png) | ![Material Dark theme](docs/screenshots/material-dark.png) | ![Working changes with a side-by-side diff](docs/screenshots/working-changes.png) |

The terminal UI:

![Gitty's terminal UI](docs/screenshots/tui.png)

## Features

- History graph with drag-and-drop merge and cherry-pick
- Stage files, hunks or single lines
- Reviewed merge, rebase, cherry-pick, reset and conflict resolution
- Tabs, worktrees, WSL and SSH repositories
- GitHub, GitLab, Azure DevOps and Bitbucket accounts and pull requests
- Themes, including Apple and Material designs
- Terminal UI and CLI

Full details: [features](docs/features.md) · [terminal UI and CLI](docs/tui-and-cli.md)

## Benchmarks

### The scenarios

Every comparison below asks the same questions. Each client is read from its own window, or from a 160×48 terminal for the terminal clients, so the start and end of each measurement are the same.

| Scenario | Starts | Ends | Repositories |
| --- | --- | --- | --- |
| History on screen | the client is launched | three of the newest commit subjects are visible | 100k-commit repo, Linux kernel |
| Refresh | another process moves the branch | that commit is visible | 100k-commit repo, Linux kernel |
| 10,000 changed files | launch | the change count is shown | wide-status |
| 20,000-line diff | the file is opened | the diff is on screen | large-diff |
| Find a commit | the search key is pressed | a commit 500 back is shown | 100k-commit repo, Linux kernel |
| Memory and CPU | launch | process tree while idle, 30 minutes after launch for a desktop app, 2 minutes for a terminal | Linux kernel |
| Installed size | – | – | – |

Times are medians of 3 runs after a warm-up, on the machine named under each table. A number the client never shows is reported as not shown, never as a guess. "History on screen" is the first screen of commits, not a full read of the history: a client that streams its log can show that screen in a fraction of a second and still take minutes to read everything, as the tig row below shows.

### Compared with other Git clients (Windows)

| | Gitty | GitKraken 12.7 | GitHub Desktop 3.7 | GitCraft 0.4.1 |
| --- | --- | --- | --- | --- |
| History on screen, 100k-commit repo | 1.61 s | 5.62 s | 0.79 s¹ | – |
| History on screen, Linux kernel | 13.8 s | 17.8 s | 0.90 s¹ | – |
| Commit made outside the app appears | 0.97 s | 0.87 s | not within 60 s² | – |
| 10,000 changed files listed | 2.42 s | 5.49 s | 0.98 s | 2.19 s |
| 20,000-line diff on screen | 1.76 s | 6.48 s | 1.06 s | 7.17 s |
| Find a commit 500 back, 100k-commit repo | 1.36 s | 1.89 s | no commit search | – |
| Find a commit 500 back, Linux kernel | fails³ | 4.38 s | no commit search | – |
| First window | 73–79 ms | 1.12–1.15 s | 544–572 ms | 67–85 ms |
| Memory after 30 min, Linux kernel | 652 MiB | 1,529 MiB | 672 MiB | 326 MiB |
| CPU 5 min after launch, Linux kernel | 0.0% | 0.3% | 0.0% | 0.0% |
| Installed size | 45 MiB | 1,281 MiB | 688 MiB | 27 MiB |

Times are from launch, medians of 3 runs, read from each app's own interface; GitCraft draws natively, so it was read with OCR. Its history was on screen in every run but couldn't be timed here: it opens hundreds of commits down and, on the 100k-commit repo, truncates messages to one word, so the history, outside-commit and search rows are – for it. Memory and CPU come from a 30-minute run with all four apps open on the Linux kernel at once; none grew while idle. Windows 11 VM (AMD EPYC 9V74, 8 cores, 64 GB), Git 2.56, 2026-12-03 to 2026-12-08. The Linux kernel repo is torvalds/linux (1.5 million commits).

¹ A plain commit list without a graph. ² Nor 20 s after the window got focus. ³ In this run, non-UTF-8 commit metadata stopped search. Search now tolerates undecodable metadata; the kernel benchmark has not been rerun.

### Terminal UIs (Windows)

| | Gitty TUI | gitui 0.28 |
| --- | --- | --- |
| History on screen, 100k-commit repo | 1.45 s | 0.15 s¹ |
| History on screen, Linux kernel | 13.2 s | 0.20 s¹ |
| Commit made outside the app appears | only after pressing `r` (1.4 s) | 1.99 s |
| 10,000 changed files listed | 2.17 s | 0.63 s² |
| 20,000-line diff on screen | 1.49 s | 0.15 s |
| Find a commit 500 back, 100k-commit repo | 2.03 s | 9.98 s |
| Find a commit 500 back, Linux kernel | fails³ | not within 2 min |
| Memory after 30 min, Linux kernel | 499 MiB | 82 MiB |
| CPU while idle | 0.0–0.8% | 1.5–2.6% |
| Size | 8 MiB | 9 MiB |

Same machine and method, in a 160×48 pseudo console; searches use the subject's first words, timed from Enter. ¹ Streams the current branch's log; Gitty's TUI lays out every branch first. ² gitui shows no total, so this is its first listed file. ³ The same historical search failure.

### Terminal clients (macOS, measured here)

| | Gitty TUI | gitui 0.28 | lazygit 0.68 | tig 2.6 |
| --- | --- | --- | --- | --- |
| History on screen, 100k-commit repo | 367 ms | 307 ms | 1.20 s | 132 ms |
| History on screen, Linux kernel | 2.36 s | 306 ms | 1.42 s | 453 ms |
| Refresh, 100k-commit repo | after `r`: 510 ms | not measured¹ | 1.11 s by itself | after `R`: 354 ms |
| Refresh, Linux kernel | after `r`: 3.06 s | not measured¹ | 1.02 s by itself | after `R`: 1.02 s |
| Find a commit 500 back, 100k-commit repo | 3.44 s | 3.27 s | not measured² | not measured² |
| Find a commit 500 back, Linux kernel | fails³ | not shown⁴ | not measured² | not measured² |
| Memory after 2 min, Linux kernel | 271 MB | 88 MB | 674 MB | 1,790 MB |
| Idle CPU, Linux kernel | 0.1% | 0.9% | 0.4% | 105%⁵ |
| Installed size | 6.1 MB | 9.0 MB | 20 MB | 0.7 MB |

Apple M1 Pro (16 GB), macOS 27.2.1, Git 2.54, 2026-12-14, `npm run bench:tui --runs 3`. All four clients run the same scenarios on the same repositories, read from the terminal's screen, so these numbers can be compared with each other. Memory is the sum of resident bytes over the client's live process tree, so shared pages can be counted twice. ¹ gitui only refreshes when told to, and its key was not measured here. ² lazygit's `/` filters the list and tig's `/` jumps between matches; neither has a find-a-commit search this runner can time the same way. ³ In this run, non-UTF-8 commit metadata stopped search ("Non-UTF-8 Git paths or metadata cannot be represented by the JSON contract"). Search now tolerates undecodable metadata; this benchmark has not been rerun. ⁴ Not shown within 30 s. ⁵ tig keeps reading the whole log: at 2 minutes its process tree still uses about one core and passes 1.7 GB, which is why its published row below takes minutes.

### UI clients (macOS)

Medians of 3 runs, each app started on the same repository:

| Repository | Metric | Gitty 0.1.0 | GitKraken 12.7.1 | GitHub Desktop 4.0.0 | GitCraft 0.4.2 |
| --- | --- | --- | --- | --- | --- |
| small | First window | 348 ms | 4.45 s | 1.19 s | 510 ms |
| | Window stops changing¹ | 902 ms | 4.73 s | 1.19 s² | 861 ms |
| | CPU time to settle | 1.94 s | 11.50 s | 3.16 s | 971 ms |
| | Memory, loaded | 184 MB | 991 MB | 217 MB | 149 MB |
| | Memory after 30 s idle | 178 MB | 746 MB | 171 MB | 149 MB |
| | Idle CPU | 1.3% | 4.1% | 0.5% | 0.0% |
| | Processes | 7 | 11 | 5 | 3 |
| 100k-commit repo | First window | 358 ms | 4.49 s | 1.18 s | 499 ms |
| | Window stops changing¹ | 995 ms | 4.79 s | 1.18 s² | 955 ms |
| | CPU time to settle | 2.36 s | 13.43 s | 3.13 s | 1.16 s |
| | Memory, loaded | 215 MB | 1,244 MB | 229 MB | 157 MB |
| | Memory after 30 s idle | 211 MB | 828 MB | 173 MB | 157 MB |
| | Idle CPU | 1.0% | 8.2% | 0.5% | 0.0% |
| | Processes | 7 | 11 | 5 | 3 |
| 10k-changes repo | First window | 366 ms | 4.56 s | 1.19 s | 452 ms |
| | Window stops changing¹ | 1.93 s | 4.87 s | 1.19 s² | 452 ms³ |
| | CPU time to settle | 5.65 s | 14.79 s | 2.85 s | 1.12 s |
| | Memory, loaded | 159 MB | 1,085 MB | 239 MB | 122 MB |
| | Memory after 30 s idle | 155 MB | 743 MB | 174 MB | 122 MB |
| | Idle CPU | 1.1% | 6.3% | 0.5% | 0.3% |
| | Processes | 6 | 11 | 5 | 2 |

Apple M1 Pro (16 GB), macOS 27.2.1, Git 2.54, 2026-12-14, `npm run bench:apps --apps gitty,gitkraken,github-desktop,gitcraft --runs 3`. All four apps start on one repository through `open -a`, and the live processes of each app are sampled; memory is the sum over those processes, which can count shared pages twice. Gitty ran from an ad-hoc-signed copy with empty WebKit storage; GitKraken and GitHub Desktop used the user's own profile, so their restored tabs and account state add startup work. App bundle size: Gitty 129 MB, GitKraken 638 MB, GitHub Desktop 1,155 MB, GitCraft 46 MB. Do not compare these times with the Windows table above: the OS, app version and capture path differ.

¹ A pixel test: it cannot tell a finished graph from a static loading state. ² GitHub Desktop showed one change (its window) and then nothing in all nine runs, so this value equals its first-window time and is not a separate completion time. It opens on its Changes view, not on a graph. ³ One of the three runs lost its screen capture, so this value is the median of two runs.

ArezGit is not in this table: it publishes Windows and Linux packages, and its download page offers macOS only as a waitlist, so it cannot run on this machine. Gitty, GitKraken and GitHub Desktop draw their interface in a browser view, and GitCraft draws it itself; all four were read the same way, from the window's pixels.

### Gitty native reads (macOS)

| | small | 100k-commit repo | 10k changes | 20k-line diff |
| --- | --- | --- | --- | --- |
| Open a tab | 118 ms | 779 ms | 652 ms | 185 ms |
| Refresh the snapshot | 78 ms | 289 ms | 623 ms | 154 ms |
| Status | 44 ms | 214 ms | 627 ms | 128 ms |
| First history page (200) | 35 ms | 503 ms | 29 ms | 24 ms |
| 5,000 history rows | 110 ms | 700 ms | 63 ms | 23 ms |
| Commit detail | 10 ms | 10 ms | 11 ms | 9.8 ms |
| Commit search | 33 ms | 547 ms | 19 ms | 12 ms |
| Raw `git` first 200 | 20 ms | 492 ms | 16 ms | 12 ms |

On the 1.5 million commit `torvalds/linux` clone, with a commit-graph:

| | Linux kernel (1.5M commits) |
| --- | --- |
| Open a tab | 1.71 s |
| Refresh the snapshot | 566 ms |
| Status | 450 ms |
| First history page (200) | 1.16 s |
| 5,000 history rows | 1.59 s |
| Commit detail | 18 ms |
| Commit search | 1.24 s |
| Raw `git` first 200 | 1.13 s |

| Graph layout (Node) | 100k commits | 50k braided | 2k commits |
| --- | --- | --- | --- |
| Lay out all rows | 22.1 ms | 14.1–14.6 ms | 0.35 ms |
| Append + index 10,000 rows | 6.4 ms | 7.3 ms | – |

Medians of 5 runs (3 for 5,000 rows and search), `npm run bench:backend` and `scripts/bench-graph.mjs`, Apple M1 Pro, macOS 27.2.1, Git 2.54, 2026-12-13. The Linux column is a `torvalds/linux` clone (1,510,575 commits) with a commit-graph, measured 2026-12-14; without a commit-graph the same run took 10.91 s to open a tab and 10.36 s to search, because raw `git` alone took 10.12 s. These are native Git reads only: no IPC, rendering, WSL or SSH. Raw `git` is the same information straight from Git, so the gap is Gitty's own work. No git/git clone was used.

### Gitty on each OS

| | Windows 11 (VM) | macOS (M1 Pro) | Linux |
| --- | --- | --- | --- |
| Linux kernel repo: launch to usable graph | 10.9 s (19.7 s without commit-graph) | 3.18 s¹ | not measured yet |
| Linux kernel repo: status / search / commit detail | 458 ms / 1.50 s / 67 ms | 450 ms / 1.24 s / 18 ms | not measured yet |
| 100k-commit repo: launch to usable graph | 2.01 s | 995 ms¹ | not measured yet |
| Small repo: open / commit detail | not measured yet | 25 ms / 10 ms | not measured yet |

Single-machine results; see [how they were measured](docs/knowledge/performance-benchmarks.md) and [how to run them](docs/development.md#performance-benchmarks). The macOS column of the first three rows is a new measurement (2026-12-13 and 2026-12-14), so read it against the tables above, not as a port of the Windows method.

¹ When the window stops changing: a pixel test, so it cannot tell a finished graph from a static loading state. Gitty's native reads alone took 0.78 s on the 100k-commit repo and 1.71 s on the Linux kernel.

### Published numbers next to ours

Each row pairs the number a client publishes with the closest number measured here. They are not the same measurement: the published terminal numbers read the whole history, ours time the first screen. Where a client has no published number, the row says so.

| Client | Their scenario | Published | Closest measurement here | Source |
| --- | --- | --- | --- | --- |
| Gitty | Window stops changing, macOS | 3.18 s | TUI, history on screen on the Linux kernel: 2.36 s | [this file](#gitty-on-each-os) |
| GitKraken Desktop 11.5 | Opening the repo, 2025-10 | 1.7 s (9.9 s in 11.4) | Windows, history on screen on the Linux kernel: 17.8 s | [GitKraken blog](https://gitkraken.com/blog/gitkraken-desktop-11-5-we-fixed-what-mattered-most) |
| Git Revenge | First 100 graph rows / full history and layout, 2026-11, Windows i9 | 415 ms / 16.2 s | not measured | [Git Revenge post](https://risadams.com/blog/2026/11/05/introducing-git-revenge) |
| gitui | Reading the whole history, repo at over 900k commits | 24 s | Linux kernel: 306 ms to the first screen, 88 MB at 2 min | [gitui README](https://github.com/gitui-org/gitui#3-benchmarks-top-) |
| lazygit | Reading the whole history, same run | 57 s | Linux kernel: 1.42 s to the first screen, 674 MB at 2 min | [gitui README](https://github.com/gitui-org/gitui#3-benchmarks-top-) |
| tig | Reading the whole history, same run | 4 min 20 s | Linux kernel: 453 ms to the first screen, then 105% CPU and 1.7 GB at 2 min | [gitui README](https://github.com/gitui-org/gitui#3-benchmarks-top-) |
| GitCraft 0.4.1 | nothing published | – | Windows: 326 MB after 30 min on the Linux kernel; macOS: 149 MB loaded, 861 ms to a settled window | [tables above](#compared-with-other-git-clients-windows) |
| GitButler | nothing published | – | not measured | – |
| ArezGit | nothing published | – | not measured: no macOS build | [downloads page](https://arezgit.com/downloads) |

GitKraken's and Git Revenge's numbers are vendor or author claims on their own machines. The gitui run behind the three terminal rows used an older, smaller clone, so its times and memory are not a scale for ours. Read the table as two different methods side by side, not as a race.

GitCraft's own time could not be read on Windows, because it draws its own window and the history was not timed there; on macOS its window did stop changing, so the table above has its times. GitButler publishes no Linux kernel number: its performance suite times `but status` and TUI startup on small synthetic changes only. gitoxide is a Git library, not a client, but it reports Linux kernel numbers for its plumbing: a full clone in 43 s on an M1 Pro against 115 s for `git` ([discussion](https://github.com/GitoxideLabs/gitoxide/discussions/579)), a walk of 1.0 million commits in 5.7 s ([discussion](https://github.com/GitoxideLabs/gitoxide/discussions/74)), and a checkout of v5.16 in 874 ms ([discussion](https://github.com/GitoxideLabs/gitoxide/discussions/349)). None of those is a launch-to-usable-graph time.

## Docs

[Development](docs/development.md) · [Backend contract](src-tauri/BACKEND.md) · [Knowledge index](docs/knowledge/index.md)
