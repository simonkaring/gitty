---
type: Verification Guide
title: Real-Git browser agent testing
description: Fixture-bounded Playwright access to real Git mutations and its desktop verification limits.
status: draft
sources:
  - id: bridge
    resource: ../../scripts/e2e/viteBridge.mjs
  - id: harness
    resource: ../../scripts/e2e/harness.mjs
  - id: scenarios
    resource: ../../tests/e2e/real-git.spec.ts
  - id: config
    resource: ../../playwright.config.ts
  - id: environment
    resource: ../../scripts/e2e/environment.test.mjs
---

# Real-Git browser agent testing

The [review checkpoint scenario](../../tests/e2e/real-git.spec.ts) toggles
a mark by keyboard, reopens the patch, then verifies an external edit
clears the mark while Git state is preserved. Windows fixture release
allows up to five retries on transient removal failures after closing
handles; a persistent failure still fails teardown.[^bridge][^scenarios]

External-commit checks await an active watch response before writing and
retain the event-stream ordering assertion. The large-list test waits for
the committed fixture before scrolling, since its earlier untracked state
can have the same count. Home and End must focus the first and last file
without changing which path gets staged.[^scenarios]

The Playwright browser host is enabled only by the development build flag and the E2E server environment. Each browser session receives a bounded, registered fixture sandbox (`repo/`, `worktrees/`, `remotes/`, and `clones/`) and a fixture-specific bearer token. Invoke and event requests are same-origin checked and bound to that fixture; release blocks new fixture work, waits up to the request deadline for tracked requests, closes repository handles/watchers, then removes the canonical sandbox and registry entries. The bridge allows a fixed CLI method set, bounds request bodies, concurrent fixtures/requests/event queues, and protocol wait time, and rejects unregistered repositories, remotes, worktrees, and cross-fixture handles.

The test host forwards version-1 stdio `repository_changed`, `repository_clone`, `git_command`, and `events_dropped` frames to authenticated browser fetch streams. Subscription resolves only after the response headers establish the stream; the UI awaits that before starting the repository watcher. Reconnect and queue loss request a refresh of the fixture's open handles. Repository changes are routed through the handle's actual root and fixture owner; clone progress is routed only to the fixture owning its `operationId`. `git_command` has no handle in its DTO, so it is forwarded only when a single fixture is registered. Prompt listeners remain disabled. Test-host cloning accepts only a registered local bare remote and a destination under that fixture's `clones/`; progress and cancellation use the backend operation ID. Each registered root is paired with its exact expected Git common directory, including independent clones and their linked worktrees. Real repository mutations are checked with raw Git in the Playwright tests; mocked browser tests do not verify native backend behavior.

`playwright.config.ts` requests `gracefulShutdown` with `SIGTERM` and a 5 s
timeout.[^config] On Unix the harness starts Vite in its own process group;
without graceful shutdown Playwright force-kills the harness, a detached Vite
keeps the inherited output pipes open, and the run does not exit. The
[environment test](../../scripts/e2e/environment.test.mjs) compares resolved
`realpath` values for Git's `--show-toplevel` output so macOS `/var` to
`/private/var` does not fail.[^environment] The sidebar ref and folder action
buttons handle Shift+F10 and ContextMenu explicitly because macOS Chromium does
not synthesize a context menu event from Shift+F10; the macOS run on 2026-12-23
passed the environment test and 17/17 scenarios. No packaged Tauri runtime was
tested.

Run `npm run build`, `npm test`, and `npm run test:e2e` for the corresponding
frontend and real-Git coverage. E2E builds the extracted CLI first.[^harness] Verification on 2026-11-15: Windows frontend build passed, all 501 Vitest tests passed, and the full real-Git suite passed 15/15, including fixture-restricted clone, merge continuation, worktree removal, and teardown.

[^bridge]: Fixture admission, event routing and release.
[^harness]: CLI build and disposable repository setup.
[^scenarios]: Real-Git browser scenarios and teardown assertions.
[^config]: Playwright webServer graceful shutdown request for Unix teardown.
[^environment]: E2E environment isolation test and realpath comparison.
