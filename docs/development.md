# Development

The short setup is in the [README quick start](../README.md#quick-start).

## Desktop prerequisites

Install **Git 2.37+** and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform, including stable Rust/Cargo:

- **macOS:** macOS 14+ and Xcode Command Line Tools. The bundled credential manager includes the .NET 10 runtime, which requires macOS 14+. Native window controls overlay the app header.
- **Windows:** Microsoft C++ Build Tools and WebView2. Local Git execution does not require a POSIX shell; SSH repository hosts do.
- **Linux:** the distribution’s WebKitGTK 4.1 and other Tauri development libraries. See the prerequisites link for your distribution's setup. Window controls are integrated into the app header using Gitty's styling; their placement, order, and visibility follow GTK's system button layout, including changes while running. Drag the header to move the window, double-click it to maximize/restore, or drag an edge/corner to resize. There is no separate native titlebar.

## Build and release

```sh
npm run desktop                 # Native development window + Vite
npm run desktop:build           # Production app and platform bundles
npm run check:rust              # Cargo check (build the frontend first)
```

`src-tauri/tauri.conf.json` sets the app identity, window limits, a restrictive CSP (including Gravatar images when enabled), and platform icons. `app-icon.svg` is the editable source; regenerate assets with `npm run tauri -- icon app-icon.svg --output src-tauri/icons`. The titlebar mark in `src/components/AppMark.tsx` mirrors its branch geometry, so update both together. Pushing a `v*` tag that points at a commit on `main` runs `.github/workflows/release.yml`, which builds unsigned Windows, macOS (arm64 and x64), and Linux bundles into a draft GitHub release. Signed Windows installers and a notarized macOS DMG must be built, verified, and tested on their target platforms before treating the bundles as release-ready. No signing secrets belong in this repository.

The draft release gate checks ancestry and requires `v` plus the exact version
in the frontend, Tauri config and desktop Cargo manifest. Run
`python3 scripts/check-release.py v0.1.0` with the intended tag (Python 3.11+).
Actions are pinned by commit; verify the upstream tag, peeling annotated tags
to commits, when updating them. High or critical npm advisories block the
draft. Builds use `npm ci` and locked Cargo resolution; the separate CLI
packager also builds with `--locked`. These checks do not sign artifacts.

## Checks

```sh
npm test                        # Frontend model, workflow, graph, diff and UI tests
npm run test:watch
npm run build                   # Strict TypeScript check + production Vite build
npm run preview                 # Serve the production build
npm audit
npm run check:rust              # Requires Rust/Cargo
npm run test:rust               # Real temporary repository integration tests
cargo fmt --all -- --check
npm run check:headless           # Engine + CLI only; no frontend/display required
npm run test:headless
node scripts/check-local-recovery.mjs # Disposable restart/preview design proof
npm run test:e2e                 # Rendered browser + isolated real Git
```

The interactive rebase tests use a Python 3 mock editor. Make sure `python`
on Windows or `python3` on Unix launches a working interpreter on `PATH`.
A Windows Store execution alias alone can cause an editor prompt timeout.

On Windows the npm Rust test commands isolate global and system Git configuration
for their child processes. Tests for protected config supply their own selectors.
Use direct Cargo invocation when deliberately testing inherited configuration.

For slow desktop operations, set `$env:GITTY_TRACE_PROCESS="1"` in PowerShell
before `npm run desktop`. The terminal prints each captured process's launch and
total time plus mutation-lock waits, without arguments, stdin, or environment
values. Remove the variable to disable tracing. On Windows, real WSL timing and
safety tests can be run against temporary repositories with
`$env:GITTY_WSL_TEST_DISTRO="Ubuntu"; cargo test -p gitty-core wsl_tests -- --nocapture --test-threads=1`.

## End-to-end browser tests

Install Chromium once with `npx playwright install chromium`, then run `npm run test:e2e`. The harness strips inherited Git overrides, creates isolated temporary repositories and home/config, and launches Vite with the CLI stdio backend. Each test gets its own fixture and browser context; authenticated release closes its handles/watchers before removing its sandbox. The dev-only bridge restricts repository roots, worktrees, clones, and local bare remotes to that fixture. Tracing is disabled because Playwright traces retain authorization headers; screenshots and bounded backend diagnostics remain. Tests exercise rendered workflows and verify effects using raw Git and file bytes. This is browser/host coverage, not Tauri webview verification. `npm run dev:e2e` starts the harness for interactive exploration; never expose it beyond loopback. See [browser testing boundaries](knowledge/browser-agent-testing.md).

## Performance benchmarks

The [optimization decision log](performance-experiments.md) records per-change
baselines, measurements, reproduction commands, and keep/revert decisions.

```sh
npm run bench:fixtures -- --real   # Synthetic repositories (+ a git/git clone, ~300 MB)
npm run bench:backend              # Release-mode timings of Gitty's native reads
npm run bench:apps                 # macOS: Gitty vs GitKraken launch, memory, idle CPU
npm run bench:apps -- --apps gitty,gitkraken,github-desktop,gitcraft --runs 3   # all four UI clients
npm run bench:tui -- --gitty-tui target/release/gitty-cli   # macOS/Linux: terminal clients, same scenarios
npm run bench:apps:windows -- --gitty "target/release/gitty.exe" --gitcraft "C:/path/to/gitcraft.exe" --gitkraken "%LOCALAPPDATA%/gitkraken/app-12.7.0/gitkraken.exe"
```

Fixtures, the compiled probe and JSON results go to `$TMPDIR/gitty-bench` (override with `GITTY_BENCH_DIR` or `--dir`). `bench:backend` runs the ignored `bench_tests::backend_benchmark` Rust test and reports median wall time and Git processes launched for opening a tab, the five-second refresh snapshot, status, history pages, commit detail/files and search, next to raw `git` floors. `bench:apps` **quits running instances of the compared apps**, launches each with the repository path (Gitty from `target/release/bundle/macos` when built with `npm run tauri -- build --bundles app`, otherwise `/Applications`), and records first-window time, when the window stops visibly changing, process-family memory footprint and idle CPU including child `git` processes. `--apps` takes any of `gitty`, `gitkraken`, `github-desktop` and `gitcraft`; pass `--github-desktop` or `--gitcraft` when they are not in `/Applications`. GitHub Desktop must be onboarded once and each repository added once in its own window first; a bare path argument to an unlisted repository opens its "Add Local Repository" sheet instead of the repository. GitCraft restores every tab it had open, so the runner backs up `~/Library/Application Support/gitcraft/app.ron`, sets it to the repository under test before each launch, and restores the file at the end. It needs Screen Recording permission for the terminal. Visual completion is pixel-based and cannot tell a finished graph from a static loading state; check the per-run `changes` in the JSON. The apps keep their own restored tabs and account state, which affects their startup work (Gitty only opens the active restored tab; the rest load when first selected).

On Windows, generate the same fixtures with `npm run bench:fixtures`, build Gitty with `npm run desktop:build -- --no-bundle`, and extract `gitcraft.exe` from the [GitCraft Windows release ZIP](https://github.com/Vancete/gitcraft/releases). Compare with any of `--gitcraft`, `--gitkraken` (opened with `-p <repo>`) and `--github-desktop` (opened with `--cli-open=<repo>`). Pass executables, not installers; for Squirrel-installed apps such as GitKraken pass the versioned `app-*` executable, not the launcher. Set `GITTY_BENCH_SNAPSHOTS` to a folder to save each app's window after observation, to check it opened the repository. GitHub Desktop must be onboarded once and each repository added once (otherwise `--cli-open` shows an "Add local repository" dialog). Building `gitty-bench.exe` (below) replaces `target/release/gitty.exe`; either works as `--gitty`. Close every compared app first; the runner refuses to close existing instances. Use an unlocked desktop, leave the app in the foreground, and preferably use a dedicated Windows test account: the runner uses the current user's app profiles and does not reset them. Turn off avatars and automatic fetch in both apps and close unrelated restored tabs. Use `--repos` to select a comma-separated set of fixture paths or `--dir` to use a different fixture/output root.

`bench:apps:windows` runs one warm-up per app/repo, then alternates app order and writes per-run JSON under `results` plus a median table. It records first visible window, pixel settling during a fixed observation period (not verified graph readiness), private and working-set bytes for the live process tree, and idle CPU relative to one logical core. An unobservable or unchanging window gives no settling result; working-set sums can double-count shared pages, and process snapshots miss short-lived or detached children. It does not measure deep paging, refresh latency, or scrolling. `--help` lists timing options.

To measure **Gitty's usable history graph on Windows**, rather than window creation:

```powershell
npm run bench:fixtures
npm run desktop:build -- --no-bundle --config src-tauri/tauri.bench.conf.json
npm run bench:history:windows -- --runs 3 --rows 2000 --commit-graph both
```

Use an unlocked desktop and keep the benchmark window visible. The separate `gitty-bench.exe` uses a benchmark app identifier and a fresh WebView2 profile for each run. The runner attaches Playwright to that WebView's temporary loopback-only debug port; it doesn't open a debug port in the regular app. It uses disposable copies of `large-history` (or any repository passed with `--repo`, such as a torvalds/linux clone; each run copies it in full) and ignores user/system Git configuration. It measures launch to a laid-out graph row and keyboard selection, loading pages and jumping to their tail, deep scroll frame gaps, and external branch update to the new HEAD in the graph. `--commit-graph both` alternates Git commit-graph off/on; index construction is outside the timed measurements. Results include raw samples under `results` (`--dir` overrides the fixture/output root). This uses real Git and the desktop binary, not screen capture; DOM and animation-frame timings don't measure monitor presentation. It is Gitty-only.

For the Windows phase baseline, use disposable fixtures in a fresh PowerShell
session. Clear inherited Git redirects before changing fixture configuration:

```powershell
Get-ChildItem Env:GIT_* | Remove-Item
$env:GIT_CONFIG_GLOBAL = 'NUL'
$env:GIT_CONFIG_NOSYSTEM = '1'
$dir = Join-Path $env:TEMP 'gitty-bench'
$repo = Join-Path $dir 'repos\large-history'
git -C $repo config --local core.commitGraph false
npm run bench:backend -- --dir $dir --repos $repo --full-history --iterations 3
git -C $repo config --local core.commitGraph true
git -C $repo commit-graph write --reachable
npm run bench:backend -- --dir $dir --repos $repo --full-history --iterations 3
npm run bench:history:windows -- --dir $dir --workspace --runs 3 --commit-graph both
npm run build:cli
python scripts/bench/remote.py
```

`--full-history` times separate 200-row requests to cursor exhaustion and checks
the count against a separate Git walk after timing. The first sample of each
scenario is separate from the warm median; this does not flush filesystem caches.
`--workspace` replaces paging and scroll measurements with two disposable copies,
Tauri command round trips, one- and two-tab process snapshots and switching back
to the prior selection. The second copy is opened once via IPC before the UI
opens it from Recents. `remote.py` uses isolated local, peer and bare repositories
and verifies the refs after each timed stdio action. It excludes network latency.

To compare **what users wait for across clients**, generate fixtures with `npm run bench:fixtures -- --linux` (adds `large-diff` and a torvalds/linux clone) and run:

```powershell
npm run bench:clients:windows -- --gitkraken "%LOCALAPPDATA%/gitkraken/app-12.7.0/gitkraken.exe" --github-desktop "%LOCALAPPDATA%/GitHubDesktop/app-3.7.1/GitHubDesktop.exe" --gitcraft "C:/path/to/gitcraft.exe" --gitty-tui target/release/gitty-cli.exe --gitui "C:/path/to/gitui.exe" --runs 3
```

It reads what each app shows, through one of three drivers:

- **Web UIs** (Gitty, GitKraken, GitHub Desktop) over a loopback-only debug port: Gitty's WebView2 with a fresh profile per launch, Electron apps with `--remote-debugging-port`, keeping the user's profile. Checks wait for the toolbar to name the repository under test.
- **Natively drawn windows** (GitCraft) through `window-ocr.ps1`: `PrintWindow` plus Windows OCR, about 0.5 s per reading, with clicks and keypresses posted to the window. GitCraft starts with only the repository under test as its saved tab (its session file is restored afterwards), maximized and topmost. Its GPU-presented window only updates while the Windows session is displayed, so run it from a connected, unlocked desktop, or move the session to the VM console with a non-elevated `Start-Process tscon -ArgumentList '<session> /dest:console' -Verb RunAs` (and set a usable resolution, such as 1920×1080, there). Close elevated windows such as an admin terminal or Task Manager first: while one is in front, Windows blocks the benchmark's injected clicks and keys.
- **Terminal apps** (Gitty's TUI, gitui) in a 160×48 pseudo console through `conpty-windows.ps1`, read through a small virtual screen. Keys wait for the first frame. gitui opens on its Status tab, so it gets `2` for history.

From launch, it times: history on screen (`history`, on `large-history` and `linux`, within 5 minutes; text-read apps count it when three of the newest commit subjects are visible), an external ref update being shown (`refresh`; the test commit is dated just after its parent so date-sorted lists show it beside HEAD; GUI apps that miss it for 60 s get real focus through `focus-windows.ps1` and 20 s more, terminal apps their refresh key; the Gitty TUI doesn't scroll to HEAD, so its header's `↑1` counts), the 10,000-entry change count (`wide-status`; gitui shows no total, so its first listed file counts), the 20,000-line diff and, for web UIs, its scroll frame gaps (`diff`), and a commit 500 back found by each app's search for the subject's first words (`search`; for text-read apps, from Enter until the commit shows on a row other than the typed query). `soak` opens every app on the same repository at once and samples process-tree memory and 10 s CPU at fixed minutes; `disk` sums installed size.

`bench:tui` runs the same scenarios for **terminal clients** on macOS and Linux, with no desktop and no screen capture: Gitty's TUI, gitui, lazygit and tig each get a 160×48 pseudo terminal through `scripts/bench/pty-bridge.py`, and every check reads that terminal's screen with the same parser the Windows runner uses (`scripts/bench/screen.mjs`). `script` is not used because it needs a terminal on its own standard input, which a benchmark pipe is not. Pass the clients with `--gitty-tui`, `--gitui`, `--lazygit` and `--tig`; `--repos` picks the fixtures (default `linux,large-history`), and history runs on each of them. History on screen counts when three of the newest commit subjects are visible, which is the scenario published terminal numbers describe ("reading the whole history"). Search sends the client's find key, a commit subject from 500 commits back, then Enter. Refresh watches for a branch update written by another process and falls back to the client's refresh key, so both numbers are reported. Memory is resident bytes summed over the client's live process tree from `ps`, so shared pages can be counted twice; `--soak-minutes` defaults to 2. lazygit has no find-a-commit search (its `/` filters the list) and gitui does not watch the repository, so those cells read `n/a`. Results and raw samples go to `results/tui-*.json`. GitHub Desktop must be onboarded and have each fixture added once. On a VM display, frame gaps sit at its ~31 ms refresh cadence for every app.

## Other test notes

SSH transport tests use a `ssh` double that joins the remote arguments as OpenSSH does and runs the result through a real shell (Unix only, `crates/gitty-core/src/ssh_tests.rs`); they do not exercise authentication, host keys or a real network. `ssh_test` in the connect form is the manual check for a real host. `.github/workflows/checks.yml` runs frontend tests/build, formatting, headless compiler/tests and the Linux TUI PTY smoke on pushes and pull requests; it was not observed on GitHub Actions from this checkout and does not cover packaged desktop or browser E2E suites. Run `npm run build` before the Rust workspace checks so the frontend assets are available. For native compilation, run `npm run tauri -- build --no-bundle` on the target platform. Local checks validate the host platform; Windows and Linux runtime behavior require testing on those platforms. The tag-triggered `.github/workflows/release.yml` builds unsigned draft bundles; signing remains manual.

These browser smoke suites use mocked Tauri IPC and require an existing Playwright/Chromium installation; their UI expectations may need updating for the current workspace:

```sh
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/tabs.smoke.mjs
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/hunks.smoke.mjs
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/graph-avatars.smoke.mjs
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/search.smoke.mjs
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/split-diff.smoke.mjs
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/working-files.smoke.mjs
PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/integrations.smoke.mjs
```

The working-files fixture also runs in WebKit, which is closer to the macOS/Linux desktop webview; set `SMOKE_BROWSER=webkit` (install the engine once with `npx playwright install webkit`). It defaults to Chromium, where `CHROMIUM_EXECUTABLE_PATH` can point at a system Chrome:

```sh
SMOKE_BROWSER=webkit PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node src/components/working-files.smoke.mjs
```

## Project map

```text
src/
  App.tsx                       Native/demo mode, Git activity events, credential/editor prompts
  styles.css                    Typography, themes, responsive workspace
  components/
    HistoryGraph.tsx             Canvas renderer + virtualized accessible rows
    NativeWorkspace.tsx          Persistent native repository tabs (mounted on first activation) and shared shell
    lazyDialogs.tsx              Code-split dialogs, settings, conflict editor and repository browser
    RepositoryPane.tsx           Per-tab sessions, search, paging, coherent refresh
    RepositoryToolbar.tsx        Pull/push, branch, stash and refresh controls
    NativeSidebar.tsx            References, history search and filters
    NativeInspector.tsx          Commit files, parent selection, commit comparisons
    WorkingChanges.tsx           Right-side file staging, shared diff viewer, commit composer
    WorkspaceControls.tsx        Shared navigation, branding, pane resizing
    Welcome.tsx                  Native/recent/WSL opening and clone form
    RepositoryBrowser.tsx        Connected-account repository discovery and selection
    CommandPalette.tsx           Searchable workspace and repository commands
    HistoryColumnMenu.tsx        History column visibility and ordering
    OperationDialog.tsx          Reviewed graph operations and interactive rebase plans
    BranchDeleteDialog.tsx       Confirmed local/origin branch deletion
    BranchFolderMenu.tsx         Sidebar branch-folder actions
    BranchFolderDeleteDialog.tsx Confirmed deletion of every branch in a folder
    ConflictEditor.tsx           Full conflict versions and guarded resolution
    PullRequestDialog.tsx        Provider API requests and browser forms
    ActivityLogDialog.tsx        Session operation log, errors and Git command details
    Settings.tsx                 Themes, editor preferences, identities and avatars
    IntegrationsSettings.tsx     Provider account authorization
    AuthorAvatar.tsx             Initials and optional Gravatar images
    ErrorBoundary.tsx            Contains render errors per pane/app with a Retry remount
  graph/
    layout.ts                    Pure renderer-independent appendable lane layout
    branchColor.ts               Name-based branch palette and first-parent color ownership
    layout.worker.ts             Off-main-thread layout for loaded history pages
    useGraphLayout.ts            Worker lifecycle and stale-page handoff
    layout.test.ts               DAG, lane, append-stability, clipping invariants
  model/
    types.ts                     Commit/ref/file models and provider boundary
    repository.ts                Native/WSL IPC data contract
    native.ts                    Typed data helpers and coherent snapshot loading
    workflow.ts                  Write/refresh lifecycle, explicit paths, saved drafts
    clone.ts                     Clone request, progress and cancellation state
    operations.ts                Graph action and conflict IPC contracts
    remote.ts                    Sync and stash IPC contracts
    operationFlow.ts             Graph-write lifecycle and refresh handling
    remoteFlow.ts                Remote/stash write lifecycle
    autoFetch.ts                 Active/visible-tab fetch scheduling
    tabs.ts                      Repository tab reducer and persistence
    activity.ts                  Bounded in-memory activity store and redaction
    dates.ts                     Range-checked commit-second date formatting
    settings.tsx                 Preferences, theme application and persistence
    themes.ts                    Built-in themes and custom-theme validation
    scale.ts                     Native webview and browser-preview zoom
    gravatar.ts                  Email hashing and avatar URL/cache helpers
    demoBackend.ts               Simulated IPC for the shared browser workspace
    demoWorkflow.ts              Synthetic working files, status and diff fixtures
    demo.ts                      Deterministic synthetic history/provider
    diff.ts                      Small LCS diff for synthetic text fixtures
    diff.test.ts                 Diff reconstruction and line-number invariants
crates/gitty-core/
  src/lib.rs                     Shared engine modules; no Tauri or webview dependency
  src/agent.rs                   Headless host policies, guarded dispatch and portable reviews
  src/protocol.rs                Typed request/response schemas and method registry
  src/events.rs                  Bounded versioned event delivery
  src/repository.rs              Sessions, streaming history, status, search, metadata
  src/diff.rs                    Git change lists and structured patches
  src/mutate.rs                  Staging, unstaging, commits, write preflight checks
  src/operations.rs              Branches, merges, rebases, cherry-picks and tags
  src/conflicts.rs               Fingerprinted conflict reads and resolutions
  src/clone.rs                   Safe cancellable native/WSL repository cloning
  src/hunk.rs                    Byte-preserving, fingerprint-checked hunk/line staging
  src/remote.rs                  Local sync metadata and explicit fetch/pull/push
  src/stash.rs                   Stash management with stable object identities
  src/identity.rs                Repository-local and effective Git identity
  src/bridge.rs                  Shared loopback bridge limits (connection cap, deadlines, stale helper cleanup)
  src/askpass.rs                 Scoped native/WSL credential prompt bridge
  src/editor.rs                  Native Git message/sequence editor bridges
  src/credentials.rs             Bundled credential-manager configuration
  src/provider_accounts.rs       Account metadata and OS credential storage
  src/provider_oauth.rs          Provider device authorization and token refresh
  src/provider_pr.rs             Provider pull-request APIs
  src/provider_repositories.rs   Repository discovery and scoped clone credentials
  src/worktree_files.rs          Guarded discard, ignore, open and reveal actions
  src/process.rs                 Bounded process execution and encoded SSH envelopes
  src/stream.rs                  Backpressured Git streams and lifecycle cleanup
  src/watcher.rs                 Native filesystem watcher and `repository_changed` events
  src/wsl.rs                     Windows distribution discovery and Linux browsing
  src/ssh.rs                     SSH connection test and failure mapping
crates/gitty-cli/
  src/main.rs                    Console commands and bounded stdio transport
  tests/helper_process.rs        Real-binary lifecycle, helpers and concurrency checks
src-tauri/
  src/lib.rs                     Desktop command registration and blocking-worker dispatch
  src/main.rs                    Desktop launch and shared helper-mode entry point
  src/askpass_adapter.rs          Tauri credential-prompt events and replies
  src/editor_adapter.rs           Tauri editor-prompt events and replies
  capabilities/default.json     Minimal main-window permissions
  tauri.conf.json                Tauri 2 app/build/bundle configuration
src-tauri/BACKEND.md              Current native Git and IPC contracts
docs/ssh-remote-repositories.md   SSH transport design, delivered scope, and remaining refusals
scripts/prepare-gcm.mjs           Checksum-pinned credential-manager preparation
```
