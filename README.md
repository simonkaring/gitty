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

¹ A plain commit list without a graph. ² Nor 20 s after the window got focus. ³ Gitty bug: search stops at old kernel commits whose metadata isn't UTF-8.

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

Same machine and method, in a 160×48 pseudo console; searches use the subject's first words, timed from Enter. ¹ Streams the current branch's log; Gitty's TUI lays out every branch first. ² gitui shows no total, so this is its first listed file. ³ The same Gitty search bug.

### Gitty on each OS

| | Windows 11 (VM) | macOS (M1 Pro) | Linux |
| --- | --- | --- | --- |
| Linux kernel repo: launch to usable graph | 10.9 s (19.7 s without commit-graph) | not measured yet | not measured yet |
| Linux kernel repo: status / search / commit detail | 458 ms / 1.50 s / 67 ms | not measured yet | not measured yet |
| 100k-commit repo: launch to usable graph | 2.01 s | not measured yet | not measured yet |
| Small repo: open / commit detail | not measured yet | 47 ms / 106 ms | not measured yet |

Single-machine results; see [how they were measured](docs/knowledge/performance-benchmarks.md) and [how to run them](docs/development.md#performance-benchmarks).

## Docs

[Development](docs/development.md) · [Backend contract](src-tauri/BACKEND.md) · [Knowledge index](docs/knowledge/index.md)
