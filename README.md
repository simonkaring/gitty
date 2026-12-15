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

### Gitty vs GitKraken (macOS)

Gitty / GitKraken, medians of 3 runs:

| | small | 100k-commit repo | 10k-changes repo |
| --- | --- | --- | --- |
| First window | 350 ms / 4.17 s | 350 ms / 4.76 s | 348 ms / 4.31 s |
| Window stops changing¹ | 787 ms / 4.62 s | 1.48 s / 5.04 s | 1.21 s / 4.57 s |
| CPU time to settle | 1.80 s / 11.40 s | 4.40 s / 13.64 s | 4.89 s / 14.50 s |
| Memory, loaded | 155 / 1,017 MB | 222 / 1,277 MB | 157 / 1,087 MB |
| Memory after 30 s idle | 152 / 792 MB | 219 / 810 MB | 154 / 739 MB |
| Idle CPU | 1.6% / 5.5% | 1.8% / 9.6% | 1.6% / 7.4% |
| Processes | 7 / 12 | 7 / 11 | 6 / 11 |

Apple M1 Pro (16 GB), macOS 27.2.1, 2026-12-13, `npm run bench:apps --runs 3`. Both apps start on one repository and the process family is sampled; memory is the sum over live processes. Gitty 0.1.0 ran from an ad-hoc-signed copy with empty WebKit storage; GitKraken 12.7.1 used the user's own profile, so its restored tabs add startup work. Do not compare these times with the Windows table above: the OS, app version and capture path differ. ¹ Pixel-based: it cannot tell a finished graph from a static loading state.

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
| 100k-commit repo: launch to usable graph | 2.01 s | 1.48 s¹ | not measured yet |
| Small repo: open / commit detail | not measured yet | 25 ms / 10 ms | not measured yet |

Single-machine results; see [how they were measured](docs/knowledge/performance-benchmarks.md) and [how to run them](docs/development.md#performance-benchmarks). The macOS column of the first three rows is a new measurement (2026-12-13 and 2026-12-14), so read it against the tables above, not as a port of the Windows method.

¹ When the window stops changing: a pixel test, so it cannot tell a finished graph from a static loading state. Gitty's native reads alone took 0.78 s on the 100k-commit repo and 1.71 s on the Linux kernel.

### Other clients on the Linux kernel (published numbers)

The Gitty row comes from the run in this file, and the GitCraft memory figure from the Windows table above. The other rows come from their authors, on their own machines and clones, so they show the range, not a race:

| Client | What was measured | Result | Memory | Source |
| --- | --- | --- | --- | --- |
| Gitty 0.1.0 | Window stops changing, 2026-12-14, Apple M1 Pro | 3.18 s | 442 MB | [this file](#gitty-on-each-os) |
| GitKraken Desktop 11.5 | Opening the repo, 2025-10 | 1.7 s (9.9 s in 11.4) | – | [GitKraken blog](https://gitkraken.com/blog/gitkraken-desktop-11-5-we-fixed-what-mattered-most) |
| Git Revenge | First 100 graph rows / full history and layout, 2026-11, Windows i9 | 415 ms / 16.2 s | – | [Git Revenge post](https://risadams.com/blog/2026/11/05/introducing-git-revenge) |
| GitCraft 0.4.1 | Launch to usable graph | not measured | 326 MB, 30 min after launch (Windows) | [table above](#compared-with-other-git-clients-windows) |
| GitButler | Launch to usable graph | not measured | not measured | – |
| gitui | Reading the whole history, repo at over 900k commits | 24 s | 170 MB | [gitui README](https://github.com/gitui-org/gitui#3-benchmarks-top-) |
| lazygit | Reading the whole history, same run | 57 s | 2.6 GB | [gitui README](https://github.com/gitui-org/gitui#3-benchmarks-top-) |
| tig | Reading the whole history, same run | 4 min 20 s | 1.3 GB | [gitui README](https://github.com/gitui-org/gitui#3-benchmarks-top-) |

These rows are not comparable with each other: they use a different clone (the gitui run predates the repo's 1.5 million commits), a different OS and a different definition of "loaded". GitKraken's number and Git Revenge's 415 ms are vendor or author claims. Read them as the scale other clients report on this repository, not as a ranking. The measured comparison stays in the tables above.

GitCraft's time could not be read on Windows, because it draws its own window and the history was not timed there. GitButler publishes no Linux kernel number: its performance suite times `but status` and TUI startup on small synthetic changes only. gitoxide is a Git library, not a client, but it reports Linux kernel numbers for its plumbing: a full clone in 43 s on an M1 Pro against 115 s for `git` ([discussion](https://github.com/GitoxideLabs/gitoxide/discussions/579)), a walk of 1.0 million commits in 5.7 s ([discussion](https://github.com/GitoxideLabs/gitoxide/discussions/74)), and a checkout of v5.16 in 874 ms ([discussion](https://github.com/GitoxideLabs/gitoxide/discussions/349)). None of those is a launch-to-usable-graph time.

## Docs

[Development](docs/development.md) · [Backend contract](src-tauri/BACKEND.md) · [Knowledge index](docs/knowledge/index.md)
