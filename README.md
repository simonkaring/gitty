# Gitty

**A little clarity for your Git history.**

Gitty is a graph-first Git client. Browse history, stage files, hunks or single lines, commit, branch, merge, rebase, stash, sync and resolve conflicts, all from one workspace. It comes as a desktop app (Tauri, React and Rust) and as a terminal UI.

![Gitty desktop app](docs/screenshots/desktop.png)

![Gitty terminal UI](docs/screenshots/tui.png)

## Desktop

You need:

- Node **22.12+** and npm
- Git **2.37+**
- Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform (macOS 14+, WebView2 on Windows, WebKitGTK 4.1 on Linux)

```sh
npm ci
npm run desktop          # run the app in development
npm run desktop:build    # build an installable app
```

Then choose **Open repository**, or pass a path when launching the app.

No Rust? `npm run dev` opens a browser demo with sample repositories at http://127.0.0.1:1420.

## Terminal UI

You need Rust and Git **2.37+**.

```sh
cargo run -p gitty-cli -- tui --repo /path/to/repo
```

Press `?` inside the TUI to see every key binding. Git writes from the TUI work on macOS and Linux; on Windows it is read-only for now.

## Learn more

- [Backend and Git behavior](src-tauri/BACKEND.md)
- [SSH repositories](docs/ssh-remote-repositories.md)
- [Performance notes](docs/performance-experiments.md)

## License

See [LICENSE](LICENSE).
