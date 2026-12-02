# Gitty

**A little clarity for your Git history.** A graph-first desktop Git client for macOS, Windows and Linux.

![Gitty's history graph](docs/screenshots/graph-dark.png)

| Apple Dark | Material Dark | Working changes |
| --- | --- | --- |
| ![Apple Dark theme](docs/screenshots/apple-dark.png) | ![Material Dark theme](docs/screenshots/material-dark.png) | ![Working changes with a side-by-side diff](docs/screenshots/working-changes.png) |

## Features

- History graph with drag-and-drop merge and cherry-pick
- Stage files, hunks or single lines
- Reviewed merge, rebase, cherry-pick, reset and conflict resolution
- Tabs, worktrees, WSL and SSH repositories
- GitHub, GitLab, Azure DevOps and Bitbucket accounts and pull requests
- Themes, including Apple and Material designs
- Terminal UI and CLI

Full details: [features](docs/features.md) · [terminal UI and CLI](docs/tui-and-cli.md)

## Quick start

```sh
npm ci
npm run dev       # browser demo at http://127.0.0.1:1420
npm run desktop   # desktop app
```

The demo needs only Node 22.12+. The desktop app also needs Git 2.37+ and the [Tauri prerequisites](docs/development.md#desktop-prerequisites).

## Benchmarks

| Scenario | Result |
| --- | --- |
| 100k-commit history: launch to usable graph | 2.01 s |
| 100k-commit history: load 2,000 rows | 1.92 s |
| Scrolling, p95 frame gap | 31 ms |
| Small repository: open | 47 ms |
| Small repository: commit detail | 106 ms |

Gitty-only results on one machine each (Windows 11 VM, macOS M1 Pro). See [how they were measured](docs/knowledge/performance-benchmarks.md).

## Docs

[Development](docs/development.md) · [Backend contract](src-tauri/BACKEND.md) · [Knowledge index](docs/knowledge/index.md)
