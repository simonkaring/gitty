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

| Median of 3 runs | Gitty | GitCraft 0.4.1 | GitKraken 12.7 |
| --- | --- | --- | --- |
| First window, 100k-commit repo | 86 ms | 80 ms | 1.17 s |
| Memory, 100k-commit repo | 205 MiB | 318 MiB | 1,945 MiB |
| Memory, 2k-commit repo | 149 MiB | 301 MiB | 1,716 MiB |
| CPU at idle, 8–18 s after launch | 0.3% | 0.0% | 113% |

Windows 11 VM (AMD EPYC 9V74, 8 cores, 64 GB), Git 2.56, 2026-12-02. "First window" is when the app's window appears, not when the graph is ready. Memory is private bytes of the app and its child processes, including Gitty's WebView2. Each app used its normal profile, so restored tabs count too.

### Gitty on each OS

| | Windows 11 (VM) | macOS (M1 Pro) | Linux |
| --- | --- | --- | --- |
| 100k-commit repo: launch to usable graph | 2.01 s | not measured yet | not measured yet |
| 100k-commit repo: load 2,000 rows | 1.92 s | not measured yet | not measured yet |
| Small repo: open | not measured yet | 47 ms | not measured yet |
| Small repo: commit detail | not measured yet | 106 ms | not measured yet |

Single-machine results; see [how they were measured](docs/knowledge/performance-benchmarks.md) and [how to run them](docs/development.md#performance-benchmarks).

## Docs

[Development](docs/development.md) · [Backend contract](src-tauri/BACKEND.md) · [Knowledge index](docs/knowledge/index.md)
