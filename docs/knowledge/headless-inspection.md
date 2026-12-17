---
type: Verification Guide
title: Headless inspection
description: Headless CLI and stdio repository API, conditional host discovery, and real-Git browser test bridge.
status: draft
sources:
  - id: cli
    resource: ../../crates/gitty-cli/src/main.rs
  - id: cli-tests
    resource: ../../crates/gitty-cli/src/main.rs
  - id: tui
    resource: ../../crates/gitty-cli/src/tui.rs
  - id: tui-theme
    resource: ../../crates/gitty-cli/src/tui/theme.rs
  - id: tui-settings
    resource: ../../crates/gitty-cli/src/tui/settings.rs
  - id: service
    resource: ../../crates/gitty-core/src/repository.rs
  - id: dto
    resource: ../../crates/gitty-core/src/dto.rs
  - id: tui-and-cli
    resource: ../tui-and-cli.md
  - id: matrix
    resource: agent-command-matrix.md
  - id: dispatcher
    resource: ../../crates/gitty-core/src/agent.rs
  - id: bridge
    resource: ../../scripts/e2e/viteBridge.mjs
  - id: harness
    resource: ../../scripts/e2e/harness.mjs
  - id: e2e
    resource: ../../tests/e2e/real-git.spec.ts
---

# Headless inspection

`gitty-cli` provides native-local one-shot status/history/stage/unstage/commit,
guarded JSON requests, doctor/capability discovery, and a version-1
line-delimited stdio API with structured errors and bounded concurrent dispatch.
Requests deserialize once into the DTOs behind the published schemas, including
nested unknown-field rejection; an explicit `null` for an optional field means
omitted, and malformed params fail with one `invalidRequest` error.[^dto]
Requests are strict UTF-8 and capped at 1 MiB. With
explicit `--accounts-file`, stdio supports provider token/device-OAuth and
account-backed operations; token input is JSON-only, OAuth does not open its
verification URL, and account access is disabled by default. SSH discovery uses
the shared validated API; WSL discovery is Windows-only and reports missing
`wsl.exe` structurally. Native mutations use a
nonblocking advisory lock in the Git common directory and fail with
`repositoryBusy` on contention; WSL/SSH cross-process locking is unsupported.
The CLI uses the standalone `gitty-core` and does not build the Tauri host.
Versioned events, clone progress, and opt-in prompt transport are supported;
dialogs and OS shell actions remain host-only. See the
[command matrix](agent-command-matrix.md)
for every registered desktop operation and its current headless disposition.[^matrix]

The [helper preview](../../src-tauri/BACKEND.md#read-only-helper-preview)
requires an explicit CLI mode and a matching version/profile handshake. It
allows one successful host-root open per process, watch, snapshot, history
and close. The [process tests](../../crates/gitty-cli/tests/remote_preview.rs)
exercise refusal, external commits and reconnect with two readers. The
ordinary stdio method registry is broader.[^cli][^dispatcher]

`gitty-cli tui` is a separate interactive frontend over the same engine, not
a stdio client. It browses one active native-local repository at a time,
loading pinned history pages and reading diffs on demand. Opening from a
path or recent list replaces the worker session only after the candidate's
initial snapshot loads. Drafts and unresolved push checks stay with their
worktree while the app runs. It requires a terminal; Git writes are enabled
on macOS and Linux. It uses typed in-process reviews and scoped askpass without
changing the one-shot or stdio contracts. TUI-local `tui.json` stores theme,
recent roots, profiles, and worktree-root profile assignments separately from
the desktop. The old theme-only file still loads; unreadable settings are
not overwritten and changes apply only in memory in that case.[^tui][^tui-theme][^tui-settings]

[TUI blame](../../crates/gitty-core/src/blame.rs) tolerates undecodable metadata
for display, keeping source text and attribution headers strict. Enter navigates
by the attributed commit ID, never by display text.[^tui][^tui-and-cli]

`npm run test:e2e` runs the rendered React workspace against a disposable real
Git fixture through a dev-only authenticated Vite bridge and CLI child process.
The Playwright slice verifies stage/commit, stale discard, partial-line staging,
stale hunk refusal, exact index/worktree bytes, and bridge rejections; the
environment test poisons inherited Git variables. Traces are disabled because
they retain authorization headers; this does not establish Tauri webview or
native runtime behavior.

For `serve --stdio`, EOF or broken output stops admission and discards queued
requests before shutdown cancels active clone/search/prompt work and closes
sessions. Cancellation/cleanup repeats every 25 ms while workers remain, catching
work admitted just before shutdown; already-started writes are not promised to
roll back.
See [verification boundaries](demo-and-native-verification.md).[^cli][^cli-tests][^service][^dispatcher][^bridge][^harness][^e2e]

[^cli]: CLI commands, protocol methods and lifecycle.
[^cli-tests]: Bounded queue discard after EOF and response correlation.
[^tui]: Terminal entry point, worker, navigation, and test-backend checks.
[^dto]: Shared request and response types.
[^matrix]: Desktop command dispositions by host.
[^tui-and-cli]: Blame controls and preview limits.
[^tui-theme]: Theme palettes and 256-colour fallback.
[^tui-settings]: Settings migration, profile assignments and round-trip tests.
[^service]: Repository session ownership and history cursors.
[^dispatcher]: Supported agent methods and per-request deadline boundary.
[^bridge]: Fixture authorization, method restrictions, and child protocol.
[^harness]: Disposable repository setup, isolated environment, and cleanup.
[^e2e]: Rendered mutation workflows and independent Git/file assertions.
