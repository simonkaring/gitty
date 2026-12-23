---
type: Verification Guide
title: Demo and native verification
description: Which checks exercise simulated IPC, real Git, or platform runtime behavior.
status: draft
sources:
  - id: dispatch
    resource: ../../src/model/native.ts
  - id: demo
    resource: ../../src/model/demoBackend.ts
  - id: scripts
    resource: ../../package.json
  - id: bridge
    resource: ../../scripts/e2e/viteBridge.mjs
  - id: e2e
    resource: ../../tests/e2e/real-git.spec.ts
  - id: development
    resource: ../development.md
  - id: rust-tests
    resource: ../../crates/gitty-core/src/tests.rs
  - id: wsl-tests
    resource: ../../crates/gitty-core/src/wsl_tests.rs
  - id: ssh-tests
    resource: ../../crates/gitty-core/src/ssh_tests.rs
  - id: ci
    resource: ../../.github/workflows/checks.yml
---

# Demo and native verification

The browser preview shares the workspace but routes `demo:` handles to an
in-memory backend. Handle-less calls use the current mode; session calls route
by handle even after a mode switch. Demo staging, discard, and new commits
operate on fixtures. Synthetic history/diffs and simulated remote responses
cannot establish native Git correctness.[^dispatch][^demo]

`npm run test:e2e` is a separate explicit host mode: the Vite development server
connects the rendered workspace to a harness-created local Git fixture through
an authenticated loopback bridge and the Rust CLI. Per-test repository sandboxes
and raw Git/file assertions verify the rendered workflows independently; see
[browser testing](browser-agent-testing.md) for the scenario and boundary details.
It does not exercise Tauri IPC,
native dialogs, packaged webviews, or other platforms.[^bridge][^e2e]

## Choose evidence for the boundary changed

| Boundary | Checks / entry points | What the evidence covers |
| --- | --- | --- |
| Frontend models and UI | `npm test`; `npm run build` | Vitest behavior and TypeScript/Vite compilation; inspect each test's mocks. |
| Native Git or IPC | Build frontend first for desktop checks, then `npm run check:rust`, `npm run test:rust`; Rust edits also need `cargo fmt --all -- --check` | Workspace compilation and Rust tests, including real temporary repositories; platform gates still apply. |
| Standalone engine/CLI | `npm run check:headless`; `npm run test:headless` | Core/CLI compilation and tests without frontend assets, Tauri or a webview. |
| Browser smoke | `src/components/*.smoke.mjs`, using the development guide's separate Playwright/Chromium setup | Mocked Tauri interactions; historical scripts may need current-UI updates. |
| Real-Git browser E2E | `npx playwright install chromium`, then `npm run test:e2e` | Rendered React app, restricted local bridge, Rust CLI and per-test disposable Git fixtures; not packaged Tauri coverage. |
| Windows/WSL | On Windows, set `GITTY_WSL_TEST_DISTRO` and run `cargo test -p gitty-core wsl_tests` | Real distribution tests only when enabled; without the variable they return immediately. |
| SSH transport | `npm run test:rust` on Unix runs `ssh_tests`, which substitute a shell double for the `ssh` client | Quoting, remote environment and stdin framing through a real shell; no authentication, host keys, network, Windows client or real remote host. Use the connect form's **Test connection** (`ssh_test`) for a real host and record its scope. |
| Packaged desktop | Build and exercise on the target platform using the development guide's procedures | Native GUI, authentication, process cleanup, and installation require their own observations. |
| Linux CI | `.github/workflows/checks.yml` on pushes and pull requests | Frontend tests/build, formatting, headless compiler/tests and the Linux TUI PTY smoke; it does not run packaged desktop or browser E2E suites. It had not been observed on GitHub Actions from this checkout.[^ci] |

On Windows, the [npm Rust test runner](../../scripts/test-rust.mjs) isolates
Git configuration from the host. Direct Cargo commands inherit it. The
[recovery proof](../local-recovery.md) uses real Git with synthetic data,
not an application restore command.

The [interactive rebase fixtures](../../crates/gitty-core/src/operation_tests.rs)
require a working Python 3 editor helper (`python` on Windows, `python3` on
Unix). A successful socket prompt tests the mock, not a packaged editor.

Commands and test scope come from the package scripts, development guide, and Rust
fixtures.[^scripts][^development][^rust-tests][^wsl-tests][^ssh-tests] A host test pass does not
establish Windows/WSL/Linux runtime support or signed-artifact readiness.
For latency diagnostics, `GITTY_TRACE_PROCESS=1` prints captured subprocess spawn
and total durations plus mutation-lock waits to the desktop terminal. It omits
arguments, stdin and environment values. Run WSL timing tests serially with
`--nocapture --test-threads=1`; elapsed times vary with machine load, while spawn
counts provide deterministic regression limits.[^development][^wsl-tests]
The latency change was checked on Windows with real Ubuntu temporary
repositories: open (including newline paths), status/content fingerprints,
stage/commit, fetch/pull/push, metadata scan/snapshot, lock refusal, and reset
freshness/untracked preservation passed. This does not cover live credentials,
packaged GUI behavior, all WSL distributions, or metadata symlink/race cases.[^wsl-tests]

For a docs-only patch, parse frontmatter, validate relative source/navigation
links and reserved index structure, and check whitespace; application tests
are unnecessary. See [maintenance](maintenance.md) for the documentation rules.

Report actual commands, platform, outcome, and skipped/conditional coverage.
Distinguish inspecting a test from running it. Do not copy historical test
counts into current evidence or mark concepts human-reviewed because an agent
wrote them. This pilot records source pointers, not a fresh application test run.

Related: [platform boundaries](native-and-wsl-boundaries.md) and
[mutation safeguards](git-mutation-safeguards.md).

[^dispatch]: Native/demo dispatch by handle and mode.
[^demo]: Simulated commands and unsupported operations.
[^scripts]: Current npm command definitions.
[^bridge]: Dev-only bridge authentication, origin checks, fixture allowlist and lifecycle.
[^e2e]: Rendered-app and independent raw-Git assertions.
[^development]: Setup, checks, smoke prerequisites, and runtime gaps.
[^rust-tests]: Real Git repository fixtures and platform-specific tests.
[^wsl-tests]: Conditional real-WSL test setup.
[^ssh-tests]: SSH shell-double suite and what it deliberately does not exercise.
[^ci]: Linux checks workflow for frontend, headless crates and the TUI PTY smoke.
