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

| | Gitty | GitCraft 0.4.1 | GitKraken 12.7 | GitHub Desktop 3.7 |
| --- | --- | --- | --- | --- |
| First window | 73–79 ms | 67–85 ms | 1.12–1.15 s | 544–572 ms |
| Memory, 2k-commit repo | 150 MiB | 312 MiB | 1,711 MiB | 664 MiB |
| Memory, 100k-commit repo | 208 MiB | 323 MiB | 1,928 MiB | 666 MiB |
| CPU at idle, 100k-commit repo | 0.2% | 0.0% | 115% | 0.0% |
| Linux kernel: history shown 40 s after launch | yes | no, still loading | yes | no graph |
| Linux kernel: memory 40 s after launch | 400 MiB | 3,706 MiB | 2,032 MiB | 675 MiB |

Medians of 3 runs, except the Linux kernel rows (one run). Windows 11 VM (AMD EPYC 9V74, 8 cores, 64 GB), Git 2.56, 2026-12-02. "First window" is when the window appears, not when history is ready, and idle CPU was sampled 8–18 s after launch. Memory is private bytes of the app and its child processes, including Gitty's WebView2. The Linux kernel repo is torvalds/linux (1.5 million commits).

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
