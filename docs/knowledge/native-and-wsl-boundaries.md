---
type: Platform Boundary
title: Native and WSL boundaries
description: Where Git and filesystem work execute and which platform capabilities differ.
status: draft
sources:
  - id: process
    resource: ../../crates/gitty-core/src/process.rs
  - id: remote
    resource: ../../crates/gitty-core/src/remote.rs
  - id: provider-repositories
    resource: ../../crates/gitty-core/src/provider_repositories.rs
  - id: askpass
    resource: ../../crates/gitty-core/src/askpass.rs
  - id: bridge
    resource: ../../crates/gitty-core/src/bridge.rs
  - id: bridge-test
    resource: ../../crates/gitty-core/src/remote_tests.rs
  - id: wsl-tests
    resource: ../../crates/gitty-core/src/wsl_tests.rs
  - id: contract
    resource: ../../src-tauri/BACKEND.md
  - id: development
    resource: ../development.md
  - id: windows
    resource: ../../src-tauri/src/lib.rs
  - id: linux-window
    resource: ../../src-tauri/src/linux.rs
  - id: workspace
    resource: ../../src/components/NativeWorkspace.tsx
  - id: controls
    resource: ../../src/components/WindowControls.tsx
  - id: watcher
    resource: ../../crates/gitty-core/src/watcher.rs
---

# Native and WSL boundaries

Linux and Windows disable native window decorations and use app-header controls;
macOS retains its native overlay controls. Linux reads `gtk-decoration-layout`
on the GTK UI thread, exposes the current value through `app_window_button_layout`,
and emits `window-button-layout-changed` when GTK preferences change. The frontend
honors supported buttons on both sides, filtering duplicates and GTK-only menu
entries; malformed layouts fall back to minimize/maximize/close on the right.
Controls use Gitty styling, not the desktop GTK theme. Window APIs bypass demo
repository dispatch, so desktop demo mode keeps working controls. Linux edge/corner
handles invoke native resize dragging; Tauri's deep drag region handles moving and
double-click maximization without capturing interactive header elements.
Wayland/X11 GUI behavior requires separate runtime verification.[^windows][^linux-window][^workspace][^controls]
When no system-wide entry exists, Linux also writes a user `.desktop` file and
icon; the FreeDesktop `Exec` rule quotes the executable path so spaces and `%`
stay part of the path.[^linux-window]

Rust owns repository Git and filesystem work. Native Git uses explicit arguments
with `git -C`; WSL locations use `wsl.exe --distribution … --exec env … git -C …`
on Windows; SSH locations send an octal-encoded script in one fixed ASCII remote
envelope, because OpenSSH joins remote arguments before the login shell parses them
(see [SSH repository transport](ssh-remote-repositories.md)). Native
locations on `\\wsl…` UNC paths are refused by the process layer; the UI
must represent them as a distribution plus Linux path. Read and mutation
environments are distinct: preserve their targeted configuration and lock
policies rather than replacing them with a generic runner. Only the local
askpass and editor bridges are transport-specific: they exist for native and,
through WSL interop, for WSL, and are refused for SSH rather than forwarded.[^process][^contract]

Checked Git reads report the exit status or termination when stderr is blank;
never use stdout as the fallback because it can contain repository data.[^process]
The [mutation target check](git-mutation-safeguards.md) uses native directory
IDs only. On WSL, the real `wsl_non_utf8_paths_do_not_alias_the_replacement_character`
fixture checks that strict status and discard refusal coexist with literal
UTF-8 staging when distinct paths would display identically.[^wsl-tests]

Native macOS Git caches its PATH-selected executable once, bypassing only Apple's
`/usr/bin/git` shim via a validated `xcrun --find git` result; failures use plain
`git`. Custom wrappers and Windows/WSL/SSH Git selection remain intact. Captured
commands and stream finalization wake on exit/reader notifications, with 25 ms
deadline/cancellation/output checks rather than sleep-polling. Descendant-held
pipes remain deadline-bound; tree termination and reaping are retained. Unix exit
notifications use non-reaping `waitid(WNOWAIT)`: the zombie reserves PID/PGID until
the owner reaps under the same mutex used for group killing, which skips reaped
children. After abnormal termination, reader cleanup gets a bounded 250 ms grace;
only still-blocked readers are detached (escaped descendants may retain pipes).
Normal completion joins readers; Windows job handling is unchanged.[^process][^contract]

Only native sessions get a filesystem watcher (`notify`: FSEvents, inotify,
ReadDirectoryChangesW). Linux inotify watches one directory at a time, so the
work tree uses non-recursive watches: Git metadata is watched recursively and
working-tree directories are watched individually, with Git-ignored subtrees
such as `node_modules` or `target` pruned before descending and newly created or
moved directories added after the same ignore check. Other platforms keep
recursive watching. WSL and SSH report the watcher unsupported and keep polling;
a WSL path seen through `\\wsl$` would need Windows-side notification of a Linux
filesystem, which is not attempted. Watcher setup failure (such as Linux inotify
limits) also falls back to polling. Only the macOS FSEvents runtime path has been
exercised by real-repository tests; the Linux directory filter has a
real-repository unit test, while inotify runtime and Windows behavior remain
unverified at runtime.[^watcher]

WSL is a separate execution environment, not a Windows path alias. Distribution
browsing and operation detection require Linux tools; a typed path or changed
distribution discards a pending WSL folder listing; conflict filesystem access
uses a fixed Python 3 helper with pinned directory descriptors, shared with SSH
sessions. Native conflict access uses capability-rooted handles. Ignore/open/reveal
and interactive rebase editing have explicit WSL limitations — and are refused
outright over SSH, together with worktree move/remove — so consult the detailed
contract before extending platform support.[^contract] The WSL operation-metadata scan is one
`find` that must keep `test -e`/`cat` parity: symlinks followed, dangling links absent,
heavy Git-directory subtrees pruned, and exit 1 from entries vanishing under
concurrent Git tolerated. The basic empty/populated scan and snapshot were
exercised with real Ubuntu temporary repositories; symlink/race parity and
packaged GUI behavior still need runtime verification.[^contract][^wsl-tests]

Git authentication and provider API accounts are separate except for explicitly
selected account-based native HTTPS clones, which use operation-local, URL-scoped
authorization without helper fallback, and native HTTPS pushes to supported cloud
providers, where a connected account is tried only after a normal Git
dry run failed to sign in without prompts. WSL account-based cloning is refused;
URL clones, fetch/pull and all WSL/SSH pushes retain normal Git authentication.[^provider-repositories]
WSL retains its
distribution credential helpers; bundled native GCM is not injected there.
Explicit WSL fetch/pull/push can configure a scoped askpass bridge when the
Windows executable path translates for interop. If path translation fails or no
askpass registry is available, the helper-UI fallback (`credential.interactive=true`)
remains. Background fetch stays noninteractive. This is
implemented capability, not a claim of successful Windows/WSL runtime
verification.[^remote][^askpass][^development]
With the bridge, SSH batch mode is disabled so Git can invoke askpass for
passphrases; strict host-key checking remains enabled. Background and fallback
SSH behavior stays noninteractive.

Native interactive actions (fetch/pull/push, origin branch deletion, URL clone) also
hold a per-operation scoped askpass token, not the app token, so prompts end with
the operation. The loopback bridges bound pre-authentication input (256-byte
token, 4 KiB prompt), an absolute 10 s handshake deadline, and 16 concurrent
connections; helper scripts are removed on window close and recreated before use
if they disappear while the app runs.[^askpass][^bridge]
For captured mutations, only authenticated scoped bridge waits pause the 120-second
execution budget. Per-prompt 90-second deadlines and a hard 30-minute overall
command ceiling still apply; unbridged signing/helper waits are not paused.[^process][^askpass]
The per-command clock starts fresh and records the union of overlapping scoped
waits, never historical wait credit from a previous command or process launch.[^process]
Each scoped token carries an app-supplied `{repository, operation}` label that the
`git_askpass_prompt` payload forwards as `context` (null for an unlabelled token), so
the dialog shows provenance apart from Git's own, hook-influenceable prompt text.[^askpass]

Background fetch checks native session identity before its network work. The
fetch bypasses the Gitty mutation lock and read deadline: it updates tracking
refs and may auto-follow new tags without blocking local writes behind the network.
Explicit remote actions still use the lock.[^remote]
All fetches suppress FETCH_HEAD writes; pull separately pins a random private
retention ref so concurrent background tracking updates cannot change integration.[^remote]
Fetch (including background fetch and pull's fetch phase) force-updates only
remote-tracking refs to follow rewritten remote history; it does not force local
branches or pushes. WSL failure messages label credential advice as conditional,
since a Git rejection is not necessarily an authentication failure.[^remote]
Remote actions omit the display-only upstream count walk; fetch also skips
branch-merge configuration. Repository opening batches fixed `rev-parse`
discovery fields, and operation preflight reuses its state in the reviewed
fingerprint rather than reading it again. No state is cached across requests.[^process][^remote][^contract]

Inspect `command_inner`, `remote_action`, `wsl_executable_path`, and
`network_args_wsl` when changing transport/authentication. The
`wsl_network_bridge_uses_scoped_token_and_linux_executable_path` test checks
argument/token construction, not real interop execution.[^bridge-test]

The `allow_credential_helper_ui` comment now describes only the WSL fallback
branch (no registry, or `wslpath` translation failed).[^remote]

For runtime scope, use [demo and native verification](demo-and-native-verification.md).
The [backend contract](../../src-tauri/BACKEND.md#read-semantics) and
[desktop prerequisites](../development.md#desktop-prerequisites) remain the detailed references.

[^process]: Transport selection and environment isolation.
[^remote]: Explicit/background authentication branches and fallback handling.
[^provider-repositories]: Cloud repository discovery and native-only account credential scope.
[^askpass]: Executable translation and per-operation token lifecycle.
[^bridge]: Connection cap, handshake deadline, bounded lines, stale-helper cleanup and helper-script recreation.
[^bridge-test]: Construction-level WSL bridge regression.
[^wsl-tests]: Real Ubuntu temporary-repository scan, snapshot and mutation checks.
[^contract]: Filesystem, editor, and process-lifecycle platform limits.
[^development]: User-facing platform prerequisites.
[^watcher]: `Watchers::start` location gate, `unavailable` fallback, and Linux `watchable_directories` filtering.
[^windows]: Window decoration setup and layout IPC.
[^linux-window]: GTK button layout observation and Linux icons.
[^workspace]: Platform-gated header controls and layout subscription.
[^controls]: Button layout parsing, window actions, and native resize handles.
