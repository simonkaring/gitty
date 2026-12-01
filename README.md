# Gitty

**A little clarity for your Git history.**

A graph-first Git client built with **Tauri 2, React 19, TypeScript, and Rust**. Switch between repository tabs, clone repositories, explore history, stage files, hunks, or selected lines, create or amend commits, sync branches, manage stashes, and resolve conflicts in a customizable workspace. The browser preview uses synthetic repositories. The experimental Playwright test host uses a disposable real Git repository; ordinary browser preview remains synthetic.

## The redesigned workspace

Neutral light and dark themes with a burnt-orange accent, locally bundled **Geist**, **Geist Mono**, and **JetBrains Mono**, and restrained motion (disabled under `prefers-reduced-motion`) give Gitty a consistent visual language. Code size is configurable, and the graph uses aligned 36px rows at 100% interface zoom.

The graph is the main workspace. Select a commit to inspect its files in the right panel, or select the **Working changes** graph entry to review files, stage changes, and compose a commit there. Selecting a file opens its diff in the center pane; close the diff to return to the graph. The repository action toolbar remains above the workspace. Sidebar and inspector widths persist; narrow windows keep both panes in the layout at reduced widths (only one side pane open at a time below 1000px) rather than overlaying the graph and its branch column. When working changes first appear, the graph scrolls their row into view. Search and reference scope sit in the sidebar, with date/path filters in a disclosure; when the sidebar is hidden, these controls move above the main pane. Native search supports the full set of filters; demo search is a simplified text search.

Use **Customize columns** to show, hide, and reorder branch/tag, graph, message, author, hash, and date columns; visibility and order persist. Column dividers support dragging and arrow-key resizing. **Cmd/Ctrl+K** opens the command palette for repository actions, navigation, themes, and workspace controls. The footer provides interface zoom (50–300%) and an **Activity** log of operations, errors, and reported native Git writes, with status and timing; the log is bounded and kept in memory for the app session. Credentials are redacted and conflict-resolution text content is never recorded (only its size).

## Run it

Use Node **22.12+** (Node 24 LTS recommended) and npm.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:1420**. The browser preview demonstrates the workspace without a Rust toolchain. Fonts and icons are bundled locally.

### Desktop

Install **Git 2.37+** and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform, including stable Rust/Cargo:

- **macOS:** macOS 14+ and Xcode Command Line Tools. The bundled credential manager includes the .NET 10 runtime, which requires macOS 14+. Native window controls overlay the app header.
- **Windows:** Microsoft C++ Build Tools and WebView2. Local Git execution does not require a POSIX shell; SSH repository hosts do.
- **Linux:** the distribution’s WebKitGTK 4.1 and other Tauri development libraries. See the prerequisites link for your distribution's setup. Window controls are integrated into the app header using Gitty's styling; their placement, order, and visibility follow GTK's system button layout, including changes while running. Drag the header to move the window, double-click it to maximize/restore, or drag an edge/corner to resize. There is no separate native titlebar.

```sh
npm run desktop                 # Native development window + Vite
npm run desktop:build           # Production app and platform bundles
npm run check:rust              # Cargo check (build the frontend first)
```

`src-tauri/tauri.conf.json` sets the app identity, window limits, a restrictive CSP (including Gravatar images when enabled), and platform icons. `app-icon.svg` is the editable source; regenerate assets with `npm run tauri -- icon app-icon.svg --output src-tauri/icons`. The titlebar mark in `src/components/AppMark.tsx` mirrors its branch geometry, so update both together. Pushing a `v*` tag that points at a commit on `main` runs `.github/workflows/release.yml`, which builds unsigned Windows, macOS (arm64 and x64), and Linux bundles into a draft GitHub release. Signed Windows installers and a notarized macOS DMG must be built, verified, and tested on their target platforms before treating the bundles as release-ready. No signing secrets belong in this repository.

## Explore a real repository

To open a repository directly, pass its path when launching the app: `/Applications/Gitty.app/Contents/MacOS/gitty ~/code/project` or `open -a Gitty --args ~/code/project` (use an absolute path with `open`). The path opens in a new tab alongside restored tabs, or focuses its existing tab; an invalid path shows the usual error in that tab.

### CLI and browser integration tests (experimental)

Run `cargo run -p gitty-cli -- tui --repo PATH` for the experimental terminal
UI (or `gitty-cli tui` from a repository). A header shows the branch,
ahead/behind counts, and working-change count. Terminals at least 110 columns
wide get side-by-side panes, previewing the selected commit or file diff as you
move. Use `↑`/`↓` or `j`/`k` to move (`g`/`G` for top and end), `Enter` to open
a commit or a full diff, `w` for working changes (`Tab` switches staged and
unstaged), `o` to open a local repository by path or choose a recent one,
`m` for sync, `r` to refresh, `Esc` to go back, and `q` or Ctrl-C to
quit. With the mouse, click a row or header tab to select it, double-click to
open, and scroll to move; the TUI captures the mouse, so hold Shift (Option in
some macOS terminals) to select text. The graph keeps each branch in its own
lane until it joins its parent, with a spacer row under each commit so lines run
unbroken from node to node: `●` is a commit, `○` a merge, `◇` a stash, and
`◉` HEAD; 💻 labels local branches and 🌐 labels remote-tracking branches.
The selected commit's line stays bright while other lines dim. The
centred toolbar under the header has Fetch (`f`), Pull (`l`), Push or Publish
(`p`), Stash (`z`, with `u` in the review to include untracked files) and Pop
(`Z`) buttons; each opens a review before anything runs. Diffs tint added and
removed lines, mark the changed words of an edited line, and pan long lines with
`←`/`→`. Settings (`,`) picks a theme, either the terminal's own palette or a
port of the desktop's built-in themes, previewed as you move. In Settings,
press `Tab` for **Commit Profiles**: use `n` to create a profile, `e` to edit,
`Delete` to remove, and `Enter` to assign the highlighted profile (or **Use Git
default**) to the current repository or worktree. The chosen identity appears
in the commit review and affects only TUI commits; it doesn't change Git config
or credentials. TUI settings and recent repositories are saved separately from
the desktop in `$XDG_CONFIG_HOME/gitty/tui.json` (falls back to `~/.config` or,
when `HOME` is unset on Windows, `%APPDATA%`). Themes
use exact colours when `COLORTERM` is `truecolor` or `24bit`, and the nearest
256 colours otherwise.

`B` opens local and remote branches, with ahead/behind counts relative to HEAD:
`Enter` reviews checkout, `n` creates from the selected branch, `e` renames a
local branch, and `d` deletes a local or origin branch. In history, `C` creates
from the selected commit. Checkout requires a clean worktree; deletion is
non-forced. `t` opens stashes: `Enter` inspects, `u` in the file list switches
tracked/untracked files, `a` applies, `P` pops, and `d` drops. Apply/pop reviews
offer `i` to restore the index. Enter on a stash graph row selects it in this list.
In history, `/` searches messages, authors, OIDs and refs; `n`/`N` jumps between
matches (loading older history as needed), and `Esc` cancels or clears search.
From history or branches, `M` reviews a merge into HEAD, `R` rebases HEAD onto
the selection, `y` cherry-picks it, and `T` creates a lightweight tag.
Merge reviews offer `a` to explicitly stash and restore local work; it starts
off. An operation header shows progress/conflicts; `F5`/`F6`/`F7` review
continue/skip/abort. These bindings also appear in help and accept overrides.
`I` uses the selected commit/branch as an interactive-rebase base (up to 100
linear commits): Space cycles pick/drop/reword/squash/fixup, `J`/`K` reorder,
and Enter opens the final review. Git's reword/squash prompts open the TUI
message editor: Ctrl-U clears, Enter inserts a newline, `F2` saves, and Esc
cancels the editor. Cancellation leaves Git's operation state available for
reviewed continuation or abort; no external editor takes over the terminal.
`X` lists conflicts; Enter inspects a file (also available from Working changes).
Tab cycles both sides/ours/theirs, using Git's operation-specific side labels.
`1`/`2` review taking the entire ours/theirs version, or its deletion if absent.
The engine rechecks the displayed conflict fingerprint before replacing and
staging the file. Resolve every file, then separately review continuation.
`b` in commit files or Working changes opens blame; Enter on a committed line
jumps to its commit in history. Commit-file blame uses that exact revision;
working-file blame uses current regular-file content and marks uncommitted
lines explicitly (including changes beyond the staged version). Blame is a
bounded text read: 8 MiB of output and at most 100,000 lines.

Press `?` for the current view's bindings and action names; use `F1` while
typing so `?` remains ordinary text. Help, the footer and keyboard dispatch
share one table. Add an optional `keys` field to `tui.json`, then restart:

```json
{"keys": {"stage": "x", "commit": "Ctrl-s"}}
```

Map the action names shown in help to printable ASCII keys or `Enter`, `Tab`,
`BackTab`, `Backspace`, `Delete`, `Esc`, `Up`, `Down`, `Left`, `Right`, `Home`,
`End`, `PageUp`, `PageDown`, `Space`, `F1`–`F12`, or `Ctrl-a`–`Ctrl-z`.
Names are case-sensitive; space-separated keys are aliases (`"stage": "s x"`).
An override replaces that action's default keys. Keys may be reused in separate
views, but overlapping bindings are rejected. Editor actions require non-text
keys. `Esc`, Ctrl-C and credential-prompt controls stay fixed. Remapped writes
still open the same review screens.

Alternatively, `"keys": "vim"` retains arrows and `j`/`k`, adds `h`/`l` for
diff panning and Ctrl-U/Ctrl-D for paging, and moves History to `H` and Pull to
`L` to avoid conflicts. Invalid presets, action names, keys or conflicts show
a notice and use defaults; Gitty does not overwrite the invalid settings file.

For a paging/RSS benchmark, set `GITTY_TUI_BENCH_REPO` and run
`python3 scripts/bench-tui.py`, or generate a new 200k-commit merge fixture with
`python3 scripts/bench-tui.py --generate /path/to/new-fixture`.
The benchmark is read-only on an existing repository and uses a release build;
`GITTY_TUI_BENCH_OUT` optionally saves its JSON report. Peak RSS is the test/TUI
process's Linux `VmHWM`, excluding Git children; it is unavailable elsewhere.

TUI Git writes are enabled on macOS and Linux; Windows builds can browse
repositories and manage profiles but can't write to Git yet.
Use `s` to review staging or unstaging a file, or `S` for every file in the
current list. In a working diff, `n`/`N` moves between hunks and `s` reviews
the hunk at the cursor (the top row); `v` toggles line selection, extended with
`↑`/`↓` within that hunk. `d` reviews discarding an unstaged file in the list
or an entire hunk in the diff; deleting an untracked file also requires `D`
in the review before `Enter`. Use `c` then `F2` to review and commit the index;
`F3` toggles amend when HEAD is eligible, preserving your message draft.
Use `f`/`l`/`p`/`b` in the remote view to review
fetch, fast-forward-only pull, push, or publish. Use `v` to verify an uncertain
push. Sync uses configured remotes, credential helpers, SSH agents, and
operation-scoped credential prompts. The TUI does not open Gitty SSH/WSL
repository sessions or support force-push.
Run `cargo build -p gitty-cli && python3 scripts/test-tui.py` for the
pseudo-terminal smoke test (macOS and Linux).

Build and run `cargo run --manifest-path crates/gitty-cli/Cargo.toml -- capabilities --json`, `... -- doctor --json`, `... -- status --repo PATH --json`, or `... -- history --repo PATH --limit 50 --json`. Explicit writes are available as `stage --repo PATH --path FILE`, `unstage --repo PATH --path FILE`, and `commit --repo PATH --message-file FILE --json` (`-` reads the commit message from stdin). For other guarded operations, `request --repo PATH --method repository_discard --params-file request.json --json` accepts a bounded JSON params object; use `--params-file -` for stdin. Portable actions use `review` and `execute`; process-local worktree tokens remain in one `serve --stdio` session. Stdio emits versioned event lines for repository changes, Git activity, clone progress, and explicitly enabled prompts; clone progress includes `operationId`. Prompt listeners and system-account/keychain access require explicit `--allow-prompts` and `--accounts-file PATH` opt-ins. With `--accounts-file`, token connection and device OAuth are available only through JSON stdio requests: never put access tokens in CLI arguments; OAuth returns a verification URL and user code but does not open a browser. Polling is provider-rate-limited and each request is bounded; cancel with `provider_oauth_cancel`. Provider secrets are not emitted in activity or event logs. SSH test/directory discovery is available through validated core SSH calls; WSL discovery is advertised only on Windows and returns a structured error when `wsl.exe` is unavailable. These host discovery calls do not claim cross-process locking on WSL/SSH hosts. `--json` errors are structured `{error:{code,message}}`; commit messages and structured inputs are bounded before reading. The version-1 stdio protocol runs up to four requests concurrently with eight queued; match responses by ID. Handles and history cursors exist only for that process, and requests are capped at 1 MiB. See the [command matrix](docs/knowledge/agent-command-matrix.md) for all Tauri operations and headless dispositions. The CLI uses standalone `gitty-core` and builds without Tauri, GTK, or frontend assets. Native Gitty writes use a nonblocking common-directory lock and fail with `repositoryBusy` if another Gitty process holds it; this does not coordinate WSL/SSH hosts or external Git.

`npm run build:cli` produces an optimized CLI executable for the current build host in `target/release`; it does not create a cross-platform installer.

For the extracted, desktop-independent CLI, `npm run package:cli` packages a release binary under the ignored `src-tauri/target/cli-artifacts` directory. Pass `-- --target RUST_TARGET` to cross-compile, or `-- --out-dir DIR` to select another output directory. The JSON manifest records target, package version, and SHA-256 (not a signature); verification only executes binaries matching the build host. Run `npm run package:cli:test` for argument and target-name checks, and see the [CLI and native platform checklist](docs/agent-native-platform-verification.md) before claiming platform support.

Install Chromium once with `npx playwright install chromium`, then run `npm run test:e2e`. The harness strips inherited Git overrides, creates isolated temporary repositories and home/config, and launches Vite with the CLI stdio backend. Each test gets its own fixture and browser context; authenticated release closes its handles/watchers before removing its sandbox. The dev-only bridge restricts repository roots, worktrees, clones, and local bare remotes to that fixture. Tracing is disabled because Playwright traces retain authorization headers; screenshots and bounded backend diagnostics remain. Tests exercise rendered workflows and verify effects using raw Git and file bytes. This is browser/host coverage, not Tauri webview verification. `npm run dev:e2e` starts the harness for interactive exploration; never expose it beyond loopback. See [browser testing boundaries](docs/knowledge/browser-agent-testing.md).

Run `npm run desktop`, choose **Open repository**, then use the native folder picker, a recent location, **Open over SSH**, or the clone form. **Open over SSH** runs Git on another machine (for example a home PC over Tailscale) with your own `ssh` configuration: give an alias and optional user/port, then browse remote folders or type the absolute repository path, and **Test connection**. It uses the same graph, staging, commit, conflict and fetch/push workflow; opening/revealing files, `.gitignore` appends, worktree move/remove, cloning into that host, and interactive rebase editing are refused with a reason, and conflict editing needs `python3` there. Gitty never answers a password prompt or accepts a host key; trust the host once with `ssh <alias>` first.

A clone targets a selected native folder or the currently browsed WSL folder, reports progress, can be cancelled, and opens the completed repository in a new tab. Clones are full, use the remote's default branch, do not initialize submodules, and copy local-source objects instead of hardlinking them. On Windows, the picker also offers WSL distribution discovery and Linux-directory browsing, and a folder chosen under `\\wsl.localhost\<distribution>\` (or `\\wsl$\`) opens through that distribution's Git. WSL Git runs inside the selected distribution; its conflict editor filesystem helper also requires Python 3. Windows/WSL runtime validation is still pending.

**Clone → Connected accounts** browses repositories accessible to connected GitHub.com, GitLab.com, and Azure DevOps Services accounts. Connect or manage accounts through **Settings → Integrations**, select an account and repository, choose a folder on this computer, then clone. Private repositories are included when the account has access. GitHub/GitLab lists offer **Load more repositories**; the name/namespace filter searches loaded entries. Azure discovers organizations and filters repositories by project, with manual organization-name entry when discovery is unavailable. **Repository URL** still supports URL/path and WSL cloning with configured Git credentials. The account chosen for cloning applies only to the clone.

- **Repository identity:** native/WSL location, current branch or detached HEAD, linked worktree, shallow, and bare states.
- **Worktrees:** the left sidebar lists the main and linked worktrees, their branches/detached state, and locked or stale registrations. Click to open or focus a tab; **+** creates a worktree at a new absolute destination, optionally on a new branch. A linked worktree’s **…** dialog offers move, remove, and lock/unlock with an optional reason. Close its tab before moving/removing; unlock it explicitly first. Normal removal refuses local changes; **Force remove** needs a fresh review and explicit data-loss acknowledgement and can delete uncommitted, untracked, and ignored files. Branches are retained. In the graph and the sidebar's local branches, a branch checked out in another worktree shows a tree icon. **Prune stale worktrees…** previews metadata cleanup with expiry **now** (including recently missing folders), retaining locked registrations and never deleting working folders. Moves update recent locations; move/removal/prune require fresh reviews. Worktree management is desktop-only; Windows/WSL runtime verification is pending.
- **Live graph:** local branches, remote-tracking branches, commit-pointing tags, and HEAD; 200-commit cursor pages with original parent relationships. A branch pill selects its tip with one click/Enter/Space; right-click or **Shift+F10** opens its action menu. Remote information reflects locally stored refs, including those updated by background fetch.
- **Speed up history:** available in **Cmd/Ctrl+K → Speed up history** for any open repository, including bare, linked-worktree, WSL, and SSH sessions. When the first history page takes at least 300 ms and no commit-graph exists, a dismissible bottom-left suggestion offers the same action; dismissals persist per repository. This explicit action writes a split commit-graph with changed-path filters, shows progress without blocking ordinary writes, and reloads history on completion. Closing its tab or window cancels the local process/transport. It changes only object-store acceleration metadata, never refs, the index, or working files. `core.commitGraph=false` and shallow repositories produce a clear refusal; no maintenance runs automatically. Existing split layers are reused and may retain their previous filter coverage. The browser demo simulates this action.
- **Working changes:** when there are changes, a distinct graph entry attached to HEAD opens the right-side file list and commit composer. It groups staged, unstaged, untracked, and conflicted paths. A partially staged file can appear in both staged and unstaged lists. Right-click a file (or press **Shift+F10**) for stage/unstage, discard, copy path or name, open, reveal in the file manager, and add to `.gitignore`; **Discard all** reviews the Unstaged list before reverting supported changes.
- **Real changes:** lazy file lists and Git-produced unified/side-by-side diffs, including rename/binary/mode metadata and explicit preview limits. Split diffs align replacement blocks in equal **Before / After** columns, with dedicated line-number and selection gutters. Both sides scroll horizontally together while the gutters stay fixed; wrapped lines retain row alignment. Large diffs (up to the backend's preview limit) stay responsive because only the rows near the viewport are rendered. Root commits compare against the empty tree; merge commits offer a parent selector.
- **Image previews:** click an image in the right inspector to see the available **Before / After** versions in the center pane. SVGs also offer **View source diff**. The desktop webview decodes the image (including common formats such as PNG, JPEG, GIF, WebP, BMP, and ICO); newer formats such as AVIF depend on the platform. Each version is limited to 16 MiB.
- **Compare commits:** select a commit as base and another as target, then swap direction if needed. The heading explains how the base tree becomes the target tree.
- **Search/filter:** messages, authors/emails, full/prefix hashes, and reference labels across reachable history; optional branch, date, and literal-path scope. A full-height results list shows subjects, authors, dates, SHAs, and references, with literal text highlights. Select a result to inspect it without paging history, or use **Show in graph** to locate it. **Results / Graph** switches between the list and highlighted matches with nonmatching ancestry retained. Arrow keys and Home/End navigate results. Results are capped at 500 and explicitly labeled when truncated. A newer search cancels the one in flight, and search re-runs only when history (refs/HEAD) changes, not on working-tree edits.
- **Refresh:** local (native) repositories refresh when their files, refs, index or operation state change, using a filesystem watcher (FSEvents, inotify or ReadDirectoryChangesW) that coalesces bursts and ignores object-store writes and Git-ignored paths; a 60-second poll backs it up. WSL repositories, and native ones whose watcher cannot start (for example an inotify limit), poll every five seconds instead; SSH repositories every 30 seconds. All refresh on window focus and manually, and only the visible, active tab refreshes. Coherence checks reject mixed history snapshots; selection and the viewport's commit/pixel anchor are preserved where available.
- **Background fetch:** approximately every five minutes while a tab is active and the app is visible. Fetch updates the selected remote's remote-tracking branches and graph, including rewritten remote history; It also adds new tags that point into fetched history, without changing or removing existing local tags. It does not move local branches, merge, pull, push, or prune. Fetches requiring new credentials fail without showing an unsolicited prompt.

## Repository tabs and action toolbar

Use **+** or **Open repository…** to add a native or WSL repository tab. Opening the same worktree again focuses its existing tab; different linked worktrees remain separate. Tabs show the branch, uncommitted-change indicator, and operation status. Drag a tab left or right to reorder it, or use **Alt+Left/Right** on a focused tab. Reordering keeps the active repository selected, and repository tab order restores on restart. Left/Right/Home/End navigate the focused tab strip.

Each open tab retains its graph selection, scroll position, search filters, and commit draft while switching. Open locations and the active tab restore on restart; commit drafts also persist per worktree. Restored tabs load lazily: only the active tab opens a repository session at startup, and every other tab shows its folder name until you first select it (its branch and change indicators appear after that), so startup work and idle processes don't grow with the number of saved tabs. A tab that has been opened stays loaded for the rest of the run. Inactive tabs pause routine polling and refresh when activated. You can switch repositories while an operation runs; its result belongs to its original tab. A running operation keeps that tab open until completion.

The toolbar beneath the tabs stays available while inspecting history or working changes:

- **Pull:** fast-forward-only by default. Its dropdown also offers **Fetch only**, **Pull (merge)**, and **Pull (rebase)**. Fast-forward and merge pulls preserve local changes when Git can carry them safely and refuse overwrites. Rebase pulls require no tracked staged or unstaged changes; untracked files may remain if they do not obstruct incoming changes. Gitty never automatically stashes. Conflicts between commits use the operation banner and editor.
- **Push / Publish…:** push the current branch to its configured upstream (a branch that tracks a differently named upstream, such as `feature` tracking `origin/main`, asks you to choose the destination explicitly), or select a remote and destination branch to publish and set upstream. Push targets one branch and does not force updates. A local branch's action menu offers **Push \<branch\> to origin** when that branch has commits ahead of its same-name origin branch, even when the branch is not checked out; the push names that branch explicitly and leaves the checked-out branch alone. A non-current local branch with no upstream (for example one created for a worktree) offers **Publish \<branch\> to origin** instead, which pushes it to the same name and sets its upstream.
- **Branch:** create or switch a branch. When commits are selected, the menu also offers the ordered cherry-pick workflow.
- **Stash / Pop:** **Stash** in the toolbar saves all tracked changes immediately with a generated message; **Pop** applies and removes the stash at the selected graph entry, or the newest stash when the selection is not a stash. **Stash…** in the graph's Repository actions opens the full dialog: save tracked changes with an optional message and optional untracked files, then browse/apply/pop/drop stashes. **Restore staged changes** is enabled by default when applying or popping; uncheck it for worktree-only restoration. Pop retains the stash when application conflicts. Stashes also appear in the graph as a dashed **stash** entry whose context menu offers **Pop stash…** and **Drop stash…**, and in the sidebar's **Stashes** section (which can be hidden or reordered like other sections).
- **Refresh:** update local repository state. Ahead/behind counts reflect locally known remote-tracking refs; fetching updates that information.
- **Git identity…:** the avatar badge shows the effective Git config identity. Hover it or focus the button for the name, email, and sources. Click to inspect the repository-local settings and explicitly apply a saved profile. Linked worktrees share that local identity, including for commits made outside Gitty.

URL clones and explicit fetch/pull/push allow browser sign-in through Git credential helpers, with native HTTPS/SSH prompts as a fallback. Connected-account clones instead use only the selected account's stored credentials. Background fetch never opens sign-in or password prompts. Gitty bundles a checksum-pinned portable Git Credential Manager (GCM), appended as an HTTPS fallback after existing helpers; an existing GCM configuration or an explicitly empty helper setting is respected. Gitty never changes global Git configuration. SSH uses your SSH agent. WSL uses its distribution's credential helpers (including Windows GCM configured through interop); native bundled GCM is not injected into Linux Git. Explicit WSL fetch/pull/push can also use the app's askpass bridge when Windows interop can translate and run the Gitty executable; otherwise helper sign-in remains available. Credential prompts name the repository and operation that is asking and label Git's own prompt text separately. Windows/WSL runtime verification is still pending. Embedded HTTP(S) credentials are rejected for clone. Auto-fetch runs only for the focused tab: on open, on tab or window focus, and at most every five minutes.

**Settings → Integrations** connects GitHub.com, GitLab.com and Azure DevOps work/school accounts through browser device authorization. A manual access-token fallback also supports Bitbucket Cloud and Azure DevOps personal accounts. Provider accounts authorize repository browsing, explicitly selected native HTTPS clones, and Gitty's pull-request APIs. Native pushes over HTTPS to GitHub.com, GitLab.com or Azure DevOps (branch push and publish, tag push and delete, and origin branch deletion) use normal Git authentication first. When it cannot sign in without asking, Gitty tries each connected account of that provider with a hook-free dry run, a GitHub account whose no-reply email matches the effective Git `user.email` first, and pushes with the first one the provider accepts; the success message names it. If none is accepted, the push runs again with normal sign-in prompts, and the result says why each account couldn't push (for example, no write access or an organization that hasn't approved Gitty). The provider enforces write access and branch rules. Commit profiles only set the commit author; they never choose the account that pushes. With **Settings → Commit profiles → Offer GitHub no-reply emails from connected accounts** turned on (off by default), the profile editor can fill in a connected GitHub account's name and no-reply email. Tokens live in the OS credential store; only account metadata is stored in app data. Self-hosted account browsing and Bitbucket account-based cloning are not supported. See the [authentication contract](src-tauri/BACKEND.md#remote-tracking-and-authentication) for account storage and provider behavior.

History reads, search, and inspection remain read-only. The **Working changes** graph entry opens staging and commit controls; graph and sidebar action controls provide explicit branch operations. The backend uses installed Git with separate read/write contracts and explicit arguments. SSH encodes arguments before the remote login shell parses them and requires POSIX `sh`; tracked-content digests additionally use `mktemp`, `cat`, `rm` and `rmdir` on the host. Missing objects, unsupported encodings, partial/promisor clones, and process limits return explicit errors.

Automatic refresh stops once the selection and viewport anchor are loaded, with a bounded margin around their previous depth rather than reloading every previously loaded row. A commit orphaned by reset/rebase remains inspectable without blocking write completion on a full-history scan. Initial open and HEAD movement seek the current commit through up to 2,000 rows; older history remains available through paging or **HEAD** reveal. Starting a new history walk expires older walk cursors explicitly. Fetch/pull do not overwrite `FETCH_HEAD`; pull integrates its own pinned fetched OID even if background tracking refs move.

For network Git actions, Gitty deliberately overrides custom `core.sshCommand` with its strict-host-key SSH policy (and noninteractive background mode). Put compatible keys, agents and host aliases in `~/.ssh/config`; arbitrary custom SSH command wrappers are not supported. For SSH repository sessions, different textual aliases for the same host/path do not share the app's mutation lock.

## Stage, review, and commit

1. Open a desktop repository with working changes and select the **Working changes** entry at the top of its graph.
2. Select an unstaged or untracked file in the right panel to inspect its diff in the center pane, then use its **+** control or **Stage all**.
3. Review the **Staged** group. Use **−** or **Unstage all** to remove changes from the index without changing working files.
4. Choose **Commit as** (or **Manage profiles…** to save a name and email), enter a summary and optional description, then choose **Commit staged changes**. To replace HEAD instead, enable **Amend last commit** and review the last commit's message before submitting. Gitty refreshes status and history after either operation.

A partially staged file appears in both lists. File-level controls stage its remaining working changes or unstage its indexed changes. Renames are handled as both source and destination where required.

Large working-file groups render only rows near the viewport, including wrapped paths and partially staged labels. Use **ArrowUp/Down** or **Home/End** from a file button to navigate a large group, then **Enter/Space** to open its diff. Working-file previews avoid calculating line statistics for every other changed file.

Discarding throws away unstaged work and cannot be undone. Right-click an unstaged or untracked file and choose **Discard changes…**, or use **Discard all** to review the whole Unstaged list. A confirmation names the files first. Supported tracked changes return to their staged content (so a partially staged file keeps its staged half) and untracked files are deleted from disk. Directory/nested-repository entries, intent-to-add, renames/copies, conflicts, and operations in progress are refused. Staged-only files are never discarded; unstage them first. If anything changed in the working tree after the confirmation opened, Gitty refuses and asks you to review again rather than discard something you have not seen. **Open file** and **Reveal** are desktop-only and Open refuses directories, executables and program or launcher files; neither is available for WSL repositories, and the browser demo disables them.

For modified regular text files, use **Stage hunk** in an unstaged diff or **Unstage hunk** in a staged diff. Both unified and side-by-side views support complete hunks and individual changed lines. Toggle the added/removed lines you want within a hunk (or focus the diff, move between lines with the arrow keys, Home/End, and in side-by-side view Left/Right for the side, then press Space or Enter), then choose **Stage selected lines** or **Unstage selected lines**; with no selection, the button acts on the complete hunk. The backend validates the displayed diff fingerprint and builds the patch from Git's original bytes; stale previews require a fresh selection. Only the index changes, preserving working files and other staged edits. Gitty serializes its own writes; Git's index locks and patch validation also apply when external Git processes are active.

Discard also refuses submodules because the parent repository cannot review nested edits reliably, and tracked restores explicitly disable submodule recursion.

Hunk and line actions currently fall back to whole-file controls for new/deleted files, renames, binary files, mode changes, symlinks/submodules, and truncated or oversized previews. The browser demo supports whole-file staging and unstaging, simulated discard, and new commits; hunk/line staging and amend require a real desktop repository.

Commit drafts and profile selections persist per repository/worktree and survive failed operations. Saved profiles live in Gitty's local settings; selecting one in **Commit as** affects Gitty commits without changing Git config. Use the toolbar’s **Git identity… → Apply to repository** to write that profile to the repository-local `user.name` and `user.email`, shared by linked worktrees and used by external Git clients. Gitty displays the effective identity separately when another setting overrides the local one. The default composer choice uses Git's configured identity. Amending preserves the original author and uses the selected profile as committer. Configured hooks and signing are honored. Failed or uncertain writes trigger a refresh; Gitty does not automatically retry a commit. Bare repositories, unresolved conflicts, and in-progress Git operations produce explicit errors. A failed refresh blocks further writes in the composer until repository state can be refreshed.

Amend supports message-only rewrites and staged changes. It never includes unstaged content. HEAD, its symbolic ref, and the working-state fingerprint are revalidated under Gitty's mutation lock immediately before Git runs, so changes already visible at preflight reject a stale review. This serializes Gitty sessions, not external Git: an external process can still race before `git commit` acquires Git's own index/ref locks.

The commit inspector can also edit the **HEAD** commit's message in place (click the title or description). Only HEAD on a checked-out branch is offered, with no operation or conflicts in progress and no known remote-tracking ref containing it; other commits stay on interactive rebase. This runs a message-only amend (`--only`, no paths), so staged, partially staged and working-tree changes are untouched, and it refuses a commit that a remote-tracking ref already contains. Those refs are local data from your last fetch, not proof of what the remote has. A reason is shown when editing is unavailable, and the draft is kept if HEAD, the branch or eligibility changes while you edit. The demo workspace does not support it.

Commit details appear before the separate message-edit eligibility check finishes. Editing stays disabled until that check succeeds. Automatic HEAD-following pauses while the message editor is open, so an external commit keeps your draft on its original target and disables stale saves.

The browser demo does not modify repository files. Its history and diffs are synthetic; staging, discard, and new commits update only the in-memory sample repository and reset when the page reloads.

## Branches, drag/drop, and conflicts

- Use **New branch…** or **Switch branch…**, or open a reference/commit's action menu with its button, right-click, or **Shift+F10**. A local branch with commits ahead of its same-name origin branch can be pushed from its menu without switching; eligibility uses locally known ahead metadata and the action is disabled while the repository is busy. Local and matching origin branches can be deleted from the shared menu; nested branch names appear in collapsible folders, while tags stay flat. Sidebar reference buttons navigate on click and switch a local branch on double-click.
- Deletion requires a fresh confirmation naming the exact branch and origin push destination. Local deletion uses Git's safe `-d` behavior first; an unmerged failure offers a separate explicit confirmation for local `-D`. Origin deletion is pinned to the locally reviewed branch OID and push URL, and uses a force-with-lease so a branch moved on the server is preserved. Partial and uncertain outcomes remain visible per target; working files and staged changes are not part of branch deletion.
- Local branch folders (such as `feat/`) and folders under `origin/` have their own action menu (button, right-click, or **Shift+F10**) to delete every branch inside them, including nested folders. Review lists each branch and its reviewed tip; the checked-out branch is skipped. Branches Git refuses as unmerged are listed afterwards behind one separate force confirmation for just those local branches. Origin deletions go out as one leased push, and each branch reports its own outcome. Other remotes' folders, the top-level remote folder, and tags are not offered.
- Double-click a local or origin branch in the sidebar or graph to switch to its local branch (creating a tracking branch when needed). If its same-named local branch is already checked out and differs from origin or has tracked working changes, double-clicking origin opens **Reset branch** confirmation. The action menu of a local branch or its origin branch also offers **Reset *branch* to origin/*branch***, for keyboard access and for branches that are not checked out. The dialog shows the locally fetched destination, commits removed from the local branch, and (for the checked-out branch) changed tracked files. Confirming on the checked-out branch discards staged and unstaged tracked changes; untracked and ignored files are preserved, with obstructing files causing refusal. Resetting any other branch moves only that branch; HEAD and working files are untouched, and Git refuses a branch checked out in another worktree. No fetch or push is performed, and changed repository state requires a new review. Reset is available in the desktop app.
- The same menus offer **Pull *branch* from origin (fast-forward only)** for a branch that is not checked out: Gitty fetches that origin branch and fast-forwards the local branch without switching, and Git refuses diverged or worktree-checked-out branches. On the checked-out branch, the origin menu offers the usual pull modes.
- Drag local or remote-tracking branch **A onto local branch B** in the graph or sidebar to review merging **A into B**. Remote branches are sources only; drops onto remote refs are refused. After confirmation, Gitty switches to B if needed and merges into it. Right-click a local or remote branch (or press **Shift+F10** on its badge) to merge it into the current local branch. Drag a commit subject onto the **outlined current branch** to review a cherry-pick. Dropping opens the action dialog; execution follows an explicit review.
- **Merge commit messages:** the merge dialog defaults to **Always create a merge commit**, with a dedicated editable message prefilled with the source and destination branches and shown in the review. The message is retained through conflict resolution. Uncheck this option to allow fast-forward merges, which create no new commit.
- **Merge with local work:** enable **Stash local changes during merge** to save staged, unstaged and untracked work before merging, then restore it with its staging state after a clean merge. Ignored files stay in place. If the merge or restoration needs attention, a named **Gitty merge work** stash is retained. Finish or abort the merge, then recover it from **Stash…** with **Restore staged changes** enabled; inspect any partially restored work before applying again.
- Other actions include rebasing the current branch onto a selected source, editing up to 100 recent linear commits with a reviewed interactive rebase (reorder/drop/reword/squash/fixup), ordered multi-commit cherry-picks, comparison, and lightweight/annotated tags. A tag's menu offers **Push tag to origin** (never overwrites a different tag of the same name on origin) and **Delete tag…**, optionally also on origin while origin's tag still matches. Fetch and pull bring in new tags that point into fetched history; existing local tags are never changed or removed. Merge commits require an explicit cherry-pick mainline parent.
- The operation banner provides **Continue**, **Skip** where applicable, **Abort**, and conflict links. The built-in conflict editor shows full base/current/incoming versions, editable results, block acceptance, and whole-file/deletion choices. On Unix and WSL, symlink conflicts allow exact side selection or deletion; external edits are detected before saving.
- **Create pull request…** can list open requests (with a notice when the provider has more than the backend returned) and create one directly through a matching connected GitHub.com, GitLab.com, Azure DevOps, or Bitbucket Cloud account; HTTPS and SSH remotes (including scp-style `git@host:path`) for those hosts are recognized, host aliases and self-hosted instances are not. The dialog also offers a provider browser form where supported. Choose a local source branch and remote; use the toolbar's **Push / Publish…** first when needed. Creating a request never pushes your branch automatically.

Branch creation and merges preserve local changes when Git can safely carry them and refuse overwrites. Branch switching offers an explicit carry-changes workflow; overlapping tracked edits can require a three-way merge and conflict resolution. Other new graph actions require a clean index/worktree, including no untracked files. Gitty never automatically stashes or forces a switch. Interactive rebase requires a native checkout and an ancestor base; WSL interactive editing is still unsupported. Submodule conflicts with two gitlink sides permit an index-only pointer selection without changing the nested worktree. Rebase ranges containing merge commits and directory/file conflicts have explicit limitations. See the [backend contract](src-tauri/BACKEND.md) for current operation semantics.

## Settings and themes

Open the gear button or **Cmd/Ctrl+,** from either workspace, including the native welcome screen.

- **Presets:** Gitty Light/Dark, Gruvbox Light/Dark, Dracula, Nord, Catppuccin Latte/Mocha, Material Google Light/Dark, Apple Light/Dark. Every preset keeps text, accent and diff colors at WCAG AA (4.5:1) on its surfaces; where a palette's own red, green or accent is too dim to read as text, the text uses a lighter or darker tone of it and the original hue stays on fills and graph lanes.
- **System appearance:** choose separate light and dark themes, or use one fixed theme.
- **Design family:** the Material Google themes restyle shapes, typography (bundled **Roboto**), elevation, state layers, press ripples and the layout (sidebar, history and inspector float as separate rounded tonal panes on the surface, with tonal ref chips and secondary-container selection), not just colors. The Apple themes use the macOS/iOS system typeface (`-apple-system`/SF with system fallbacks), a translucent vibrancy sidebar with 28px inset rows and rounded 7px selection fills, neutral section headers, SF in place of mono for badges, counts, filter controls, ref pills and the working-file list (hashes, diffs and commit fields stay Git-shaped mono where useful), a translucent unified titlebar/toolbar with pill-style tabs, 34px history rows with thin 1.75px lane lines, filled ref pills, pill buttons, vibrancy menus, sheets and toasts with an accent-filled menu highlight, an inspector of inset grouped lists with per-author hue avatars, and a System Settings-style preferences window (fixed size, tinted icon tiles, label-left/control-right grouped rows), a custom 1.8px-stroke icon set drawn as one consistent family across the whole app, a single rounded accent selection rect behind the selected history row, grouped command pills for pull/push/stash/pop, and an inspector of inset metadata cards with SF type. The built-in themes use hue-tinted tonal surfaces, the history graph takes its lanes, HEAD ring and selection from the theme, and Material draws every node as a per-author shaped avatar (circle, cookie, squircle or diamond) with plain dots for merges, regardless of the author-avatar setting, and labels each calendar day in the history with a divider ("Today", "Yesterday", weekday, date) and its loaded commit count. Custom themes can pick the Gitty default, Material or Apple family in the editor, and **Generate Material palette** builds a full light or dark palette from any seed color. The family is saved in exported theme JSON.
- **Custom themes:** duplicate a preset, edit UI/diff/graph colors with a live preview and contrast feedback, then save a named theme. Import/export versioned local JSON; edits can be reset or canceled.
- **Editor preferences:** bundled code font, code size, line wrapping, and default unified/side-by-side diffs.
- **Author avatars:** Initials (no network requests) by default; opt in to Gravatar images in the history author column, commit details, and Git identity badge via Settings → Appearance. Enable **Show author avatars as graph nodes** to replace commit dots with author-column-sized avatars and branch-colored borders; graph avatar nodes are off by default. Material themes always draw them, so the checkbox shows checked and locked there. Graph lanes widen to fit the avatars. Merge nodes use a double border, and the working-tree marker remains square. Gravatar requests send a SHA-256 hash of the email associated with each avatar (and your IP address) to gravatar.com; missing images fall back to initials and are not re-requested for ten minutes.
- **Commit profiles:** add, edit, or delete saved name/email identities for the desktop commit composer.
- **Workspace reset:** restore pane sizes. Resizing and settings persist across reloads and native/demo switching within the app.
- **About / shortcuts:** enter or exit the demo workspace in the desktop app. Switching is disabled while an operation runs or theme edits are unsaved. The footer’s **Commands** button opens the command palette; **Cmd/Ctrl+K** works throughout the workspace and welcome screen.

## Explore the demo

- **Three repositories:** use the titlebar’s **+** button and choose `gitty`, `orbit-design`, or `little-api` from the recent-repository list. They run through the same tabbed workspace as desktop repositories.
- **Interactive graph:** canvas paths and nodes underneath accessible, virtualized HTML commit rows. Click a row to inspect it; double-click or press Enter to reopen a closed inspector.
- **History with difficult topology:** 1,685 commits, 2,279 parent edges, nested branch synchronization, shared ancestors, multi-parent merges, and octopus merges. Local branches, remotes, and tags jump to their target commits.
- **Progressive history:** load 200-commit pages. Search and parent/reference navigation reveal older targets while retaining the existing graph positions and scroll anchor where available.
- **Simplified whole-history search:** match subjects, author names, and SHAs across the synthetic history, returning up to 500 matches in the shared results view. Select to inspect, or choose **Show in graph** to reveal it; unmatched graph rows fade rather than disappearing. Native email/reference search and branch/date/path filtering are not simulated.
- **Simulated working changes:** stage or unstage whole files, discard sample changes, and create commits from the in-memory index. Cloning, hunk/line staging, amend, pull/push, and graph mutations require a desktop repository.
- **Commit inspector:** author/date, full copyable SHA, navigable parents, and changed files. Selecting a file opens its illustrative unified or side-by-side diff in the center pane, with correct line numbers and added/deleted/context lines. File status covers additions, modifications, and deletions.
- **Adjustable workspace:** collapse either side pane; resize the inspector by dragging its divider or using arrow keys while it is focused. Inspector width and light/dark preference persist locally. Small windows use overlay panes.
- **Keyboard and accessibility:** labeled listbox/options with a single Tab stop and Left/Right roving focus across the selected row's branch badges, pick checkbox and actions button (Enter/Space activate, Shift+F10 opens a badge's branch menu, Escape returns to the row), selected and positional metadata, visible focus, semantic buttons, keyboard-accessible tabs and divider, toolbar and context menus that focus their first item and support Arrow/Home/End navigation (Escape closes, Tab leaves), unique element ids when several repository tabs are mounted, native modal focus containment, and reduced-motion support.

### Shortcuts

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
npm run test:e2e                 # Rendered browser + isolated real Git
```

For slow desktop operations, set `$env:GITTY_TRACE_PROCESS="1"` in PowerShell
before `npm run desktop`. The terminal prints each captured process's launch and
total time plus mutation-lock waits, without arguments, stdin, or environment
values. Remove the variable to disable tracing. On Windows, real WSL timing and
safety tests can be run against temporary repositories with
`$env:GITTY_WSL_TEST_DISTRO="Ubuntu"; cargo test -p gitty-core wsl_tests -- --nocapture --test-threads=1`.

### Performance benchmarks

The [optimization decision log](docs/performance-experiments.md) records per-change
baselines, measurements, reproduction commands, and keep/revert decisions.

```sh
npm run bench:fixtures -- --real   # Synthetic repositories (+ a git/git clone, ~300 MB)
npm run bench:backend              # Release-mode timings of Gitty's native reads
npm run bench:apps                 # macOS: Gitty vs GitKraken launch, memory, idle CPU
npm run bench:apps:windows -- --gitty "target/release/gitty.exe" --gitcraft "C:/path/to/gitcraft.exe"
```

Fixtures, the compiled probe and JSON results go to `$TMPDIR/gitty-bench` (override with `GITTY_BENCH_DIR` or `--dir`). `bench:backend` runs the ignored `bench_tests::backend_benchmark` Rust test and reports median wall time and Git processes launched for opening a tab, the five-second refresh snapshot, status, history pages, commit detail/files and search, next to raw `git` floors. `bench:apps` **quits running Gitty and GitKraken instances**, launches each with the repository path (Gitty from `target/release/bundle/macos` when built with `npm run tauri -- build --bundles app`, otherwise `/Applications`), and records first-window time, when the window stops visibly changing, process-family memory footprint and idle CPU including child `git` processes. It needs Screen Recording permission for the terminal. Visual completion is pixel-based and cannot tell a finished graph from a static loading state; check the per-run `changes` in the JSON. Both apps keep their own restored tabs, which affects their startup work (Gitty only opens the active restored tab; the rest load when first selected).

On Windows, generate the same fixtures with `npm run bench:fixtures`, build Gitty with `npm run desktop:build -- --no-bundle`, and extract `gitcraft.exe` from the [GitCraft Windows release ZIP](https://github.com/Vancete/gitcraft/releases). Pass executables, not installers. Close both apps first; the runner refuses to close existing instances. Use an unlocked desktop, leave the app in the foreground, and preferably use a dedicated Windows test account: the runner uses the current user's app profiles and does not reset them. Turn off avatars and automatic fetch in both apps and close unrelated restored tabs. Use `--repos` to select a comma-separated set of fixture paths or `--dir` to use a different fixture/output root.

`bench:apps:windows` runs one warm-up per app/repo, then alternates app order and writes per-run JSON under `results` plus a median table. It records first visible window, pixel settling during a fixed observation period (not verified graph readiness), private and working-set bytes for the live process tree, and idle CPU relative to one logical core. An unobservable or unchanging window gives no settling result; working-set sums can double-count shared pages, and process snapshots miss short-lived or detached children. It does not measure deep paging, refresh latency, or scrolling. `--help` lists timing options.

To measure **Gitty's usable history graph on Windows**, rather than window creation:

```powershell
npm run bench:fixtures
npm run desktop:build -- --no-bundle --config src-tauri/tauri.bench.conf.json
npm run bench:history:windows -- --runs 3 --rows 2000 --commit-graph both
```

Use an unlocked desktop and keep the benchmark window visible. The separate `gitty-bench.exe` uses a benchmark app identifier and a fresh WebView2 profile for each run. The runner attaches Playwright to that WebView's temporary loopback-only debug port; it doesn't open a debug port in the regular app. It uses disposable copies of `large-history` and ignores user/system Git configuration. It measures launch to a laid-out graph row and keyboard selection, loading pages and jumping to their tail, deep scroll frame gaps, and external branch update to the new HEAD in the graph. `--commit-graph both` alternates Git commit-graph off/on; index construction is outside the timed measurements. Results include raw samples under `results` (`--dir` overrides the fixture/output root). This uses real Git and the desktop binary, not screen capture; DOM and animation-frame timings don't measure monitor presentation. It is Gitty-only.

SSH transport tests use a `ssh` double that joins the remote arguments as OpenSSH does and runs the result through a real shell (Unix only, `crates/gitty-core/src/ssh_tests.rs`); they do not exercise authentication, host keys or a real network. `ssh_test` in the connect form is the manual check for a real host. Testing is local-only for now; pushes and pull requests do not trigger GitHub Actions checks. Run `npm run build` before the Rust checks so the frontend assets are available. For native compilation, run `npm run tauri -- build --no-bundle` on the target platform. Local checks validate the host platform; Windows and Linux runtime behavior require testing on those platforms. Automated cross-platform checks can be introduced in Azure DevOps when needed. The signed-release GitHub workflow has been removed while the app is validated locally.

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

## Scope and next steps

Repository tabs, native/WSL cloning, file/hunk/line staging, commits and amend, inline HEAD message editing, branch creation/switching, merge/rebase/interactive rebase/cherry-pick, tags, stashes, background fetch, explicit fetch/pull/push, regular-file and narrowly scoped symlink/submodule conflict resolution, provider pull-request APIs, the command palette, activity log, history column customization, zoom, and settings/custom themes are implemented. The browser demo uses the shared workspace with synthetic history, diffs, and simulated file staging/discard/commits. Directory/file conflicts, merge-preserving rebase, and WSL interactive rebase editing remain unsupported. Opening an existing repository on another machine over SSH is implemented (graph, working changes, staging, commits, operations, fetch/push, conflict editing) with explicit refusals for local-desktop actions, cloning into that host, and interactive rebase editing. See [SSH repository transport](docs/ssh-remote-repositories.md) for the delivered line and the tests behind it; a real tailnet host still needs manual verification. Windows/WSL interactive authentication, native GUI runtime checks, Linux rendering, screen-reader auditing, and signed/notarized artifact installation still need platform verification.

The demo snapshot remains materialized once per repository. Native history uses a pinned Git walk with bounded read-ahead and a temporary replay spool, batched metadata reads, and lazy diffs. Canvas and DOM rendering are viewport bounded; an interval index accelerates edge visibility queries. Lane layout and edge-index construction run in a Web Worker and append loaded history pages without replaying earlier lane reservations. Subsequent pages transfer only new nodes/edges, resolved parent endpoints, and a typed edge index. Viewport drawing still occurs on the main thread; large-history browser interaction profiling remains open.

Start with the [backend contract](src-tauri/BACKEND.md) for current native behavior and the [authentication contract](src-tauri/BACKEND.md#remote-tracking-and-authentication) for provider behavior.
