# Terminal UI and CLI

Both are experimental. See the [README](../README.md) for setup.

## Terminal UI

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
bounded text read: 8 MiB of output and at most 100,000 lines. Undecodable
author and summary bytes display as replacement characters. File content must
still be UTF-8 text; attribution uses the original object ID.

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

## Command-line engine

Build and run `cargo run --manifest-path crates/gitty-cli/Cargo.toml -- capabilities --json`, `... -- doctor --json`, `... -- status --repo PATH --json`, or `... -- history --repo PATH --limit 50 --json`. Explicit writes are available as `stage --repo PATH --path FILE`, `unstage --repo PATH --path FILE`, and `commit --repo PATH --message-file FILE --json` (`-` reads the commit message from stdin). For other guarded operations, `request --repo PATH --method repository_discard --params-file request.json --json` accepts a bounded JSON params object; use `--params-file -` for stdin. Portable actions use `review` and `execute`; process-local worktree tokens remain in one `serve --stdio` session. Stdio emits versioned event lines for repository changes, Git activity, clone progress, and explicitly enabled prompts; clone progress includes `operationId`. Prompt listeners and system-account/keychain access require explicit `--allow-prompts` and `--accounts-file PATH` opt-ins. With `--accounts-file`, token connection and device OAuth are available only through JSON stdio requests: never put access tokens in CLI arguments; OAuth returns a verification URL and user code but does not open a browser. Polling is provider-rate-limited and each request is bounded; cancel with `provider_oauth_cancel`. Provider secrets are not emitted in activity or event logs. SSH test/directory discovery is available through validated core SSH calls; WSL discovery is advertised only on Windows and returns a structured error when `wsl.exe` is unavailable. These host discovery calls do not claim cross-process locking on WSL/SSH hosts. `--json` errors are structured `{error:{code,message}}`; commit messages and structured inputs are bounded before reading. The version-1 stdio protocol runs up to four requests concurrently with eight queued; match responses by ID. Handles and history cursors exist only for that process, and requests are capped at 1 MiB. See the [command matrix](knowledge/agent-command-matrix.md) for all Tauri operations and headless dispositions. The CLI uses standalone `gitty-core` and builds without Tauri, GTK, or frontend assets. Native Gitty writes use a nonblocking common-directory lock and fail with `repositoryBusy` if another Gitty process holds it; this does not coordinate WSL/SSH hosts or external Git.

`npm run build:cli` produces an optimized CLI executable for the current build host in `target/release`; it does not create a cross-platform installer.

For the extracted, desktop-independent CLI, `npm run package:cli` packages a release binary under the ignored `src-tauri/target/cli-artifacts` directory. Pass `-- --target RUST_TARGET` to cross-compile, or `-- --out-dir DIR` to select another output directory. The JSON manifest records target, package version, and SHA-256 (not a signature); verification only executes binaries matching the build host. Run `npm run package:cli:test` for argument and target-name checks, and see the [CLI and native platform checklist](agent-native-platform-verification.md) before claiming platform support.
