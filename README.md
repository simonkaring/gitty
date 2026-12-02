# Gitty

**A little clarity for your Git history.**

Gitty is a fast, graph-first desktop Git client for macOS, Windows and Linux, built with Tauri 2, Rust and React.

![Gitty's history graph in the Gitty Dark theme](docs/screenshots/graph-dark.png)

## Features

- **The graph is the workspace.** Select a commit to inspect it and its files in place. History loads page by page, so very large repositories stay responsive. [More](docs/features.md#workspace)
- **Stage exactly what you mean.** Stage whole files, hunks or single lines, in unified or side-by-side diffs. Commit, amend, or edit the HEAD message inline. [More](docs/features.md#stage-review-and-commit)
- **Every write is reviewed first.** Merge, rebase (including interactive), cherry-pick, reset, tag and branch deletion each show you what will happen before Git runs. A built-in editor resolves conflicts. [More](docs/features.md#branches-dragdrop-and-conflicts)
- **Drag and drop.** Drop a branch onto another to merge it, or drop a commit onto the current branch to cherry-pick it.
- **Tabs and worktrees.** Keep several repositories and worktrees open. Each tab remembers its selection, filters and commit draft. [More](docs/features.md#repository-tabs-and-action-toolbar)
- **Works where your code lives.** Open local, WSL and SSH repositories, and clone from GitHub, GitLab or Azure DevOps with a connected account. [More](docs/features.md#opening-repositories)
- **Pull requests.** Create pull requests on GitHub, GitLab, Azure DevOps or Bitbucket without leaving the app.
- **Search everything.** Search messages, authors, hashes and refs across the whole history, with branch, date and path filters.
- **Make it yours.** Use built-in themes (Gitty, Apple, Material, Gruvbox, Dracula, Nord, Catppuccin), build custom themes, reorder columns, and run any command from the palette with **Cmd/Ctrl+K**. [More](docs/features.md#settings-and-themes)
- **Terminal UI too.** An experimental TUI and CLI share the same Git engine. [More](docs/tui-and-cli.md)

## Screenshots

| Apple Dark | Material Dark |
| --- | --- |
| ![Apple Dark theme](docs/screenshots/apple-dark.png) | ![Material Dark theme](docs/screenshots/material-dark.png) |

![Working changes with a side-by-side diff](docs/screenshots/working-changes.png)

## Quick start

### Try the demo (no Rust needed)

You need Node **22.12+** (Node 24 LTS recommended).

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:1420**. The demo runs on synthetic repositories, and changes stay in memory.

### Desktop

Install **Git 2.37+** and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform, including stable Rust, then:

```sh
npm ci
npm run desktop          # development window
npm run desktop:build    # production app and installers
```

<details>
<summary>Platform notes</summary>

- **macOS:** macOS 14+ and Xcode Command Line Tools. The bundled credential manager includes the .NET 10 runtime, which requires macOS 14+. Native window controls overlay the app header.
- **Windows:** Microsoft C++ Build Tools and WebView2. Local Git execution does not require a POSIX shell; SSH repository hosts do.
- **Linux:** the distribution’s WebKitGTK 4.1 and other Tauri development libraries. See the prerequisites link for your distribution's setup. Window controls are integrated into the app header using Gitty's styling; their placement, order, and visibility follow GTK's system button layout, including changes while running. Drag the header to move the window, double-click it to maximize/restore, or drag an edge/corner to resize. There is no separate native titlebar.

</details>

### Open a repository

Choose **Open repository**, then pick a folder, a recent location, **Open over SSH**, or clone one. You can also pass a path at launch, such as `open -a Gitty --args ~/code/project` on macOS.

### Terminal UI

```sh
cargo run -p gitty-cli -- tui --repo PATH
```

Press `?` for key bindings. See [Terminal UI and CLI](docs/tui-and-cli.md).

## Benchmarks

Measured with Gitty's own benchmark scripts. They are single-machine results, not comparisons with other Git clients.

| Scenario | Result |
| --- | --- |
| 100,300-commit history: launch to a usable graph | 2.01 s |
| Same history: load 2,000 rows | 1.92 s |
| Same history: p95 scroll frame gap | 31 ms |
| Branch moved outside Gitty: new HEAD shown in the graph | 1.23 s |
| Small repository: open | 47 ms |
| Small repository: first history page | 61 ms |
| Small repository: commit detail | 106 ms |

The history rows ran on a Windows 11 Hyper-V VM (AMD EPYC 9V74, 8 logical CPUs) on 2026-11-20, as the median of three runs with Git's commit-graph enabled. The small-repository rows ran on a macOS M1 Pro on 2026-11-03. Methods, caveats and how to reproduce them are in [performance benchmarks](docs/knowledge/performance-benchmarks.md) and [development](docs/development.md#performance-benchmarks).

## Keyboard shortcuts

| Key                                 | Action                                |
| ----------------------------------- | ------------------------------------- |
| `/`                                 | Focus history search                  |
| `Cmd/Ctrl K`                        | Command palette                       |
| `↑` / `↓` in history                | Previous / next commit                |
| `Page Up` / `Page Down` in history  | Move one visible page                 |
| `Home` / `End` in history           | First / last loaded commit            |
| `Enter` in history                  | Open commit inspector                 |
| `Esc`                               | Dismiss menu or dialog                |
| `Cmd/Ctrl ,`                        | Open settings                         |
| `Shift F10` in history              | Open selected commit actions          |
| `←` / `→` on inspector divider      | Resize by 20 px                       |
| `Home` / `End` on inspector divider | Minimum / maximum width               |

The `/` shortcut is disabled while editing an input. Use the **HEAD** button to reveal the current tip. Sidebar reference names navigate and double-clicking a local branch starts switching to it. Graph branch pills select their tip; use right-click or **Shift+F10** for actions. `All branches` intentionally keeps the complete graph visible.

## Documentation

- [Features](docs/features.md): the full behavior reference
- [Terminal UI and CLI](docs/tui-and-cli.md)
- [Development](docs/development.md): checks, tests, benchmarks, release and project map
- [Backend contract](src-tauri/BACKEND.md): native Git and IPC behavior
- [Knowledge index](docs/knowledge/index.md): design notes and verification guides
