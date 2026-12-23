---
type: Engineering Programme
title: Engineering programme
description: Phase gates, implementation queue, compatibility evidence and batch verification.
status: draft
sources:
  - id: search
    resource: ../../crates/gitty-core/src/repository.rs
  - id: blame
    resource: ../../crates/gitty-core/src/blame.rs
  - id: tests
    resource: ../../crates/gitty-core/src/tests.rs
  - id: operations
    resource: ../../crates/gitty-core/src/operation_tests.rs
  - id: release
    resource: ../../.github/workflows/release.yml
  - id: checks
    resource: ../../.github/workflows/checks.yml
---

# Engineering programme

Phases 1–4 complete on Windows. macOS host checks passed on 2026-12-23; see
[platform verification](../agent-native-platform-verification.md#macos-host-checks-2026-12-23).
G5-01 has local evidence; live service and production installer acceptance
remain open.
Read [maintenance](maintenance.md) and inspect the checkout before starting.
Priority P0 precedes P1. Proposed needs evidence;
Ready has a bounded check; In progress has an owner; Implemented awaits review;
Verified requires executed acceptance checks and independent review in the
stated environment. Blocked needs a named prerequisite; Deferred is deliberate.
Every phase requires a fresh whole-phase audit (including security, performance,
compatibility, integration, tests and docs). Resolve critical/high findings and
fix or justify medium deferrals before advancing.

## Phase 1 queue

| ID | Priority / state | Depends on | Scope and acceptance |
| --- | --- | --- | --- |
| G1-01 | P0 Verified | Existing batch summaries | Search past bad author/message bytes, find both affected and unaffected commits by exact OID; keep filters, cancellation, caps and strict detail. |
| G1-02 | P1 Verified | Existing porcelain blame | Tolerate invalid display metadata without changing attribution, source bytes, binary refusal or limits.[^blame] |
| G1-09 | P1 Verified | Local Intl | [Date assertions](../../src/model/dates.test.ts) must check the exact local weekday and short date for fixed dates, including en-DK. |
| G1-10 | P1 Verified | Git ref fixtures | [Explicit fetch test](../../crates/gitty-core/src/remote_tests.rs) accepts only `origin/main` and its optional symbolic `origin/HEAD` alias. |
| G1-11 | P1 Verified | Python 3 | Both interactive rebase mock editors must reach their socket prompt, preserve cancel/save assertions and pass without extending timeouts. |
| G1-12 | P1 Verified | Windows test runner, G1-12a | Capture failing askpass phase and OS code under concurrency; isolate fixture configuration without hiding protected-config coverage. |
| G1-12a | P1 Verified | Blank Git read errors | Empty stderr from failed checked Git reads must report exit status or termination, never substitute captured stdout. |
| G1-03 | P0 Verified | Native mutation guard | Refuse replacement or redirection visible at preflight under a live native handle; preserve both indexes/worktrees and independent background-fetch and graph-job scheduling. |
| G1-04a | P1 Verified | Existing WSL transport | Exercise two invalid-byte names and a literal replacement character; require strict status/discard refusal and byte-exact explicit stage/unstage. |
| G1-04 | P1 Verified | G1-03, G1-04a | Design opaque path identity with collision fixtures (invalid bytes versus literal replacement, controls, whitespace); require byte-exact selected actions across hosts before enabling writes. |
| G1-05 | P1 Verified | G1-03, G1-04 | Local recovery design: bound retention/bytes, pin pre/post refs, index and discarded content; test restart, preview and refusal after newer edits before enabling restore. |
| G1-06 | P1 Verified | Existing reviewed push | Reproduce ambiguous disconnects; distinguish rejected vs unknown across clients, explicit endpoint lookup, no retry or remote undo. |
| G1-07 | P1 Verified | Disposable fixtures | Extend compatibility matrix below, record Git version/platform and assert unsupported writes preserve bytes. |
| G1-08 | P1 Verified | G1-07 | Map trust boundaries for config/hooks, credentials, arguments and filesystem; add malformed parser corpus, race tests and dependency/release integrity checks. Require evidence of refusal and no side effects. |

Keep system Git authoritative. [Mutation safeguards](git-mutation-safeguards.md)
already cover reviewed writes, native advisory locking, sequencer recovery and
merge-work stashes. A handle check under the cached common-directory lock does
not itself establish checkout identity.[^search]
There is no general discarded-file journal. WSL/SSH lack that native process lock.

## Compatibility evidence

Source coverage, not blanket support: bare reads, detached HEAD, linked worktrees,
shallow parents/deepening, hooks and signing failures have fixtures.[^tests]
Submodule conflict pointers and interrupted merge/rebase/cherry-pick have focused
coverage; nested work is outside discard review.[^operations] Windows Git
2.56.0.windows.4 ran SHA-256 history/status/diff with unchanged index, cone
sparse checkout staging without materializing or altering excluded content,
and promisor refusal at open with distinct committed/staged/working content
preserved.[^tests] Successful signed commits/tags, custom filters and LFS need dedicated
end-to-end evidence. `Service::open` explicitly rejects partial/promisor clones
to prevent implicit network reads (`unsupportedPartialClone`).[^search][^tests]
Non-UTF-8 paths remain unsupported.

For each batch record Windows, macOS, Linux and opt-in real WSL separately;
use [verification guidance](demo-and-native-verification.md). Include real SSH,
PTY/ConPTY, packaged GUI and installer checks where relevant. Windows TUI writes
remain gated in [tui.rs](../../crates/gitty-cli/src/tui.rs). The draft release
build matrix is not a test or signing gate.[^release]

## Batch 1 evidence

Base `6d6c212`, Windows, Git 2.56.0.windows.4. No macOS, Linux, WSL,
live SSH or packaged GUI run. Git plumbing fixtures reproduced raw `0xff`
author and subject bytes in both log and blame, even with successful strict
fsck. Git transcoded declared Latin-1 in that fixture. Do not equate replacement
display with lossless decoding, or a passing fixture with a kernel benchmark.

G1-01: `search_finds_commits_through_non_utf8_log_metadata` exercises exact
IDs across a malformed tip and all three text fields. Independent `cargo test
-p gitty-core --lib search` passed 10 tests. Six one-shot CLI queries checked
an undeclared bad author/subject, declared Latin-1, clean ancestor, no match
and full order. Git/security re-review withdrew a possible NUL framing issue:
Git rejected the object (`nulInCommit`); forced `--literally` input emitted
only the prefix before NUL plus one delimiter. That suffix is not searchable.

G1-02: Git/security review found no blocking parser issue. Independent test
verification flagged a medium gap: malformed metadata was covered only by
porcelain bytes. The real-Git regression now calls `Repository::blame` by raw
commit OID and checks lines, refs, object counts, index and working bytes.
Four focused tests passed and independent re-review closed the medium gap.
Low: exact 100,000-line boundary lacks a dedicated fixture;
the existing guard is unchanged.

G1-09: `npm test` initially failed on en-DK (`6 Nov` versus `Nov 6`).
Independent review confirmed the fixed calendar expectations. 549/549 tests and
`npm run build` passed. No runtime date change.

G1-10/11: the original Windows test binary also failed on the symbolic alias
and timed out on both editor prompts. The corrected fetch fixture passed and
was independently reviewed. A disposable `git config --edit` probe showed
`env python3` invoking a Windows Store stub (exit 255), `env python` invoking
Python 3.15 (exit 0). Both rebase tests passed independent execution and
review with the shared platform-specific mock launcher.

Final Windows gates: `npm run check:rust`, `cargo fmt --all -- --check` and
`npm run test:rust -- --no-fail-fast` (`RUST_TEST_THREADS=6`, 374 passed,
3 ignored) passed; WSL fixtures return early without a configured distro.
Core Clippy reported 12 warnings outside changed lines. Earlier runs had
three intermittent Git read/config errors and one CLI askpass exit 1; those
passed unchanged on rerun. G1-12 remained unresolved after Batch 1.

### Search timing check

Windows 11 build 26300, EPYC 9V74, 16 logical CPUs, 64 GiB, Rust 1.100.
Same **debug** [backend harness](../../crates/gitty-core/src/bench_tests.rs)
before/after, `GITTY_BENCH_ITERATIONS=3`, one warm-up, `merge` query, ms
median (range), no cold, UI or kernel timings:

| Fixture | Base | Candidate | Git launches |
| --- | --- | --- | --- |
| `bench:fixtures` large-history, 100,300 commits, 566 refs | 827 (824–862) | 817 (809–824) | 7 both |
| Bare linear 20k, no matches | 219 (215–219) | 222 (219–225) | 4 both |
| Same plus malformed matching tip | Encoding error | 269 (266–276) | 5 candidate |

Linear fixture: `fast-import` empty trees on main, committer `Test <t@example.org>`,
seconds 1700000000 + i, messages `row ` plus six-digit i from zero. Add a raw
tip with author `A` + `0xff` and subject `merge ` + `0xff` via `hash-object`.
No commit-graph written. Ran baseline then candidate after workspace tests;
earlier overlapping runs were confounded (large-history search 806 vs 2614 ms,
raw Git first 200 also 543 vs 1215 ms). Performance/architecture review
requested separate matched and unmatched measurements. Treat these as smoke
checks; the samples do not establish a speedup.

## Batch 2

G1-03 reproduced with the Batch 1 Windows CLI over `serve --stdio`: open
an unborn repository, rename it aside, initialize a second repository at the
old path, then stage `test.txt` through the old handle. The replacement index
received the entry. Guard scope is a live session. A
[portable review](../../crates/gitty-core/src/agent.rs) opens a fresh session;
it has no persistent filesystem ID. External swaps after preflight remain a race.

The fixed CLI returned `staleOperation`, with both indexes empty and no new
lock in the replacement. All three native stage regressions failed before the
fix and passed after it (same path, redirected gitfile and `core.worktree`),
including byte preservation and successful reopen.[^tests] Independent Git,
security and performance reviews prompted final checks just before graph
write and background fetch. Re-review accepted those checks and the direct
[fetch test](../../crates/gitty-core/src/remote_tests.rs) bypassing the entry
guard. Nested reviewed actions also recheck identity. Windows NTFS succeeded;
Ubuntu Git probes preserved CR, LF and CRLF path endings. These probes did
not run the Unix Rust implementation.

Windows debug CLI warm stage, Batch 1 / candidate / candidate / Batch 1:
**151.8 / 204.0 / 216.8 / 156.0 ms** median. Each run opened an unborn native
repo over stdio, staged one file twice to warm up, then timed seven changed
versions. Accept the extra Git discovery launch for correctness; profile
before optimizing. Ordinary `origin` fetch again passes its eight-process
ceiling: [remote selection](../../crates/gitty-core/src/remote.rs) skips
`check-ref-format` only for configured ASCII alphanumeric components.
`bad..remote` still fails Git validation.

G1-04 migration constraint: [status](../../crates/gitty-core/src/repository.rs)
decodes the whole NUL-framed response strictly. Preserve the existing string
contract until a versioned path identity can cover both rename endpoints,
[selection and deduplication](../../src/model/workflow.ts), fingerprints,
conflicts, [literal pathspec stdin and clean argv](../../crates/gitty-core/src/mutate.rs).
Use reversible byte IDs with separate display text; validate decoded paths and
limits on the execution host. Refuse unsupported transports rather than
reconstructing bytes from replacement characters.

G1-04a: independent execution and review confirmed the [WSL fixture](../../crates/gitty-core/src/wsl_tests.rs)
preserves `x` plus byte FF, FE and literal UTF-8 U+FFFD as distinct files.
Only the selected valid name entered the index; status and discard refused with
`unsupportedEncoding`. All seven then-existing Ubuntu WSL tests passed (Git 2.53.0).

G1-12a: independent review and execution confirmed [checked reads](../../crates/gitty-core/src/process.rs)
retain nonblank stderr and report exit status or termination otherwise,
without exposing stdout. G1-12 remained open after Batch 2. On Windows the [CLI helper](../../crates/gitty-cli/tests/helper_process.rs)
failed 2/10 six-thread suite runs, 7/127 paired with capabilities and 4/136
paired with stdio EOF, versus 0/700 isolated failures. Exit 1, empty output,
server reply written. A separate 150-round investigation did not reproduce;
capture only phase, I/O kind and OS code on failure. No retries added.
Concurrent Git setup also hit global config permission denial. Locking a
disposable global config reproduced it; `GIT_CONFIG_GLOBAL=NUL` bypassed it.
Local config denial and earlier silent exits remain unexplained.

Windows Git 2.56.0.windows.4: frontend build, Rust workspace check, formatting
and six-thread workspace tests passed (383 passed, 3 ignored). Core Clippy:
12 existing warnings. An earlier shared target ran stale tests; isolated
builds and named cases in the final run confirmed current coverage. No native
Linux/macOS, live SSH or packaged GUI run. Batch 3 took up G1-12 fixture
isolation and diagnostics, G1-07 native compatibility and G1-04 path design.

## Batch 3

G1-12: temporary instrumentation isolated the Windows askpass failure to
response read, `ConnectionReset` (10054). A concurrent child could inherit
the fixture's cloned socket. Borrowing it instead took paired failures from
6/220 to 0/220; 12 CLI helper tests and 15 core askpass tests passed. No
production tracing or retries. The [test launcher](../../scripts/test-rust.mjs)
isolates Windows Git config; the explicit protected-config test passed even
with a locked parent config. This does not explain every historical Git exit.

G1-04/05 are design gates. All eight real Ubuntu WSL tests passed in Batch 3
(Git 2.53.0), including exact selection of a tab path beside a newline path
and preservation of a trailing-space file alongside invalid bytes.
[Path identity](../path-identity.md) requires
cross-host byte transport and collision checks before enabling new writes.
The [recovery design](../local-recovery.md) now requires conditional writes
on both sides, durable publication and a non-creating preview lock. The
[disposable proof](../../scripts/check-local-recovery.mjs) passed on Windows,
including fresh-process preview and independent refusal after worktree, branch,
tip, raw-index and staged-entry changes. It never restores user content.

### G1-06 delivery evidence

On Windows Git 2.56.0.windows.4, a local `receive-pack` applied a push but
discarded its reply. The debug stdio CLI returned `mutationUnverified` after
one attempt; a divergent update returned `pushRejected` and left the remote
unchanged. Independent `rev-parse` checks verified both outcomes. Baseline
`15917a7` returned `git` for both. [Real-Git fixtures](../../crates/gitty-core/src/remote_tests.rs)
exercise the TUI's explicit lookup at the reviewed push endpoint. Desktop and
stdio give manual lookup guidance; the [pane tests](../../src/components/RepositoryPane.tagDelete.test.tsx)
use mocked IPC and cover both uncertain deletion and confirmed deletion
followed by failed refresh. No automated retry or remote rollback.

The [push path](../../crates/gitty-core/src/remote.rs) checks endpoint and
per-ref evidence. [Origin deletion](../../crates/gitty-core/src/branch_delete.rs)
rejects ambiguous batches. Git 2.37 and 2.45 source conditionally emits
`Done`; parser fixtures exercise failure without that footer. After credential
probes, recheck native identity and branch tip; tags use the validated object.
Without a probe the normal preflight applies. External changes between a
check and Git opening a path or ref remain possible.

Local bare remote, one empty commit per push, no account, one warm-up then
five samples per run: baseline/candidate/candidate/baseline medians **942.8 /
850.4 / 859.6 / 806.9 ms**. No speedup established. A matching provider
account adds a network dry run even when normal sign-in succeeds. This cost
avoids choosing a second credential after a possibly delivered update.

### G1-08 trust boundaries

- [Git process setup](../../crates/gitty-core/src/process.rs) uses explicit
  arguments and literal pathspecs. It strips native Git environment redirects
  but honors protected config selectors. Disabling fsmonitor and external
  diff does not sandbox Git: configuration, filters, hooks and helpers are
  trusted execution inputs. [WSL and SSH](native-and-wsl-boundaries.md)
  execute with the target host's tools and configuration.
- [Credentials](repository-cloning-and-accounts.md) stay out of review text.
  Sign-in probes cannot authorize a different destination or an automatic
  replay. Check the exact push endpoint; never infer delivery from stderr.
- [Filesystem preflight](git-mutation-safeguards.md) and locks address
  cooperating writers. A concurrent external rename after validation can
  still redirect Git, including replacement of a file by a directory during
  discard. [Dispatch fixtures](../../crates/gitty-core/src/agent_tests.rs)
  check rejected requests against real refs, locks, index and working bytes;
  [metadata parser tests](../../crates/gitty-core/src/mutate.rs) check
  malformed encodings separately. A queued linked-worktree test observes
  actual mutex contention before moving a ref.[^operations]
- [Release checks](../development.md#build-and-release) use commit-pinned
  actions, tag ancestry, version agreement, npm audit and locked resolution.
  `v0.1.0` passed locally; mismatched and suffixed tags failed. `cargo fetch
  --locked` passed. Updating transitive dev dependency semver to 6.3.2 cleared
  GHSA-rfgr-cjwv-66j6; `npm audit` reported zero vulnerabilities. Cargo lock
  checks are not a Rust advisory scan. No hosted release or signing run.[^release]

### Phase 1 audit

Independent security/Git, cross-client integration, architecture/performance
and test reviews covered all three batches from `6d6c212`. Re-review closed
the blocking findings: exact push confirmation and URL framing, tag-object
pinning, post-probe checks, strict deletion parsing and recovery design
ordering. A failed refresh cannot re-enable a confirmed or uncertain remote
tag deletion in the same dialog. The test verifier ran eight named dispatch,
contention, parser and probe regressions separately on Windows.

Windows checks: 557 frontend tests, TypeScript/Vite build, Rust workspace
check, formatting, two CLI packaging tests, local release gate checks and
the recovery proof passed. Clippy had ten existing warnings outside changed
lines. `RUST_TEST_THREADS=6 npm run test:rust -- --no-fail-fast` on Windows
with Git 2.56.0.windows.4: **400 passed, 3 ignored, 0 failed**. Separately,
all eight Ubuntu WSL tests and two porcelain regressions passed again after
strict confirmation. Native Linux/macOS, live SSH, provider
credentials and packaged desktop runtime remain untested here.

## Phase 2

- G2-01 P1 Verified after Phase 1: repeat [benchmarks](performance-benchmarks.md) by
  fixture, Git version and commit-graph state. Separate cold/warm, graph-ready
  vs complete, process memory/CPU, IPC, remote and multi-tab costs. Historical
  M1 Pro 100k fixture: 503 ms first 200, **not** full history. Profile before
  changing the existing spool, [incremental worker](../../src/graph/layout.worker.ts),
  batched reads, caches, Git engine or index.

[Windows results and decisions](../performance-experiments.md#windows-baseline--2026-12-16-g2-01):
on Git 2.56.0.windows.4, commit-graph off / on, 100,300 commits:
first page 902 / 389 ms, keyboard-ready desktop 2,664 / 2,278 ms, complete
native history 27.73 / 27.93 s (509 direct Git launches). Independent
measurement and security reviews required isolated raw Git reads, separate
first and warm counts, and nonzero exits on partial failures. Re-review
accepted the fixes; an independent reviewer checked the four fixtures, both
desktop series, graph equivalence and local remote samples. Another verifier
ran the release CLI remote fixture. Profile per-page process lifetime and
wide status hashing before changing production code.

Verification: a redirected Git environment left the sentinel index byte-for-byte
unchanged. A path containing a semicolon and space returned three rows with a
stash; a missing second repository failed the same run and preserved JSON.
Release CLI and benchmark desktop builds, 72 focused UI/model tests, two
Node tests, Rust check and formatting passed. Clippy reported ten existing
warnings. Fresh-process measurements used a disconnected WebView2 session;
OS-cold caches, physical presentation and live SSH are outside these results.

The six-thread Windows Rust workspace rerun passed (400 passed, 3 ignored).
An earlier `operations_switch_origin_creates_tracking_branch_and_preserves_existing_local`
run refused `origin/HEAD` with `staleOperation` instead of `invalidReference`.
It passed unchanged in isolation and in the full rerun; the cause remains
unconfirmed. The independent whole-phase audit found no remaining blockers.

Platform schedule: finish the phase sequence on Windows, then run native
Linux and macOS verification across all phases. Prior cross-platform results
remain historical evidence only.

On 2026-12-23, macOS arm64 host suites passed (frontend, Rust workspace,
real-Git Chromium E2E, TUI PTY smoke, TUI paging and backend benchmarks).
That run fixed the sidebar action menu on Shift+F10/ContextMenu, the E2E
temp-path realpath comparison, Playwright Unix teardown and a TUI PTY resize
race. The TUI terminal worker also switched to direct `posix_spawn` with
`POSIX_SPAWN_SETSID` for session isolation, cutting the 200k-commit paging
benchmark from 20.3 s to 17.4/16.9 s with flat spawn latency.
`.github/workflows/checks.yml` adds Linux frontend/headless checks and the TUI
PTY smoke for pushes and pull requests, but has not been observed on GitHub
Actions from this checkout.[^checks] Production packaged desktop acceptance,
signing/notarization, packaged desktop sign-in UI, live Azure DevOps accounts,
non-loopback SSH and Linux/WSL remain open; see
[host evidence](../agent-native-platform-verification.md#macos-host-checks-2026-12-23).

Also on 2026-12-23, a local macOS packaged build (Apple Development signature,
no notarization) produced a DMG-installed copy that opened a disposable
repository; the `aarch64-apple-darwin` CLI artifact passed `doctor`,
`capabilities`, special-path stage/commit and stdio checks. TUI prompt checks
covered `osxkeychain` credential reuse, a loopback `sshd` passphrase prompt, and
a visible terminal-pinentry signing failure with no state change; a cached
agent passphrase signed a commit. GUI `pinentry-mac` signed another TUI commit,
and bundled GCM 2.9.1 configured as the repository helper prompted through its
GUI and reused a stored credential. Live GitHub checks passed with both an
existing token and browser OAuth against a disposable private repository:
connect, repository discovery, account-scoped clone, PR list/create and
disconnect. A live GitLab browser OAuth check passed after the app registration
allowed the required scopes: private project discovery, clone, MR list/create
and disconnect. GitLab test projects were deleted (HTTP 202); the GitHub test
repository remains because the available tokens lack `delete_repo`. Azure
DevOps live sign-in was not completed; the user declined the work-account sign
in. See
[artifact and prompt evidence](../agent-native-platform-verification.md#macos-packaged-desktop-cli-artifact-and-prompt-checks-2026-12-23),
[GitHub token evidence](../agent-native-platform-verification.md#macos-live-github-provider-check-2026-12-23),
[GitHub OAuth evidence](../agent-native-platform-verification.md#macos-live-github-browser-oauth-check-2026-12-23)
and [GitLab OAuth evidence](../agent-native-platform-verification.md#macos-live-gitlab-browser-oauth-check-2026-12-23).

Packaged-desktop prompt checks on that host also passed for the native open and
clone-destination folder pickers, a disposable keychain access prompt (Deny
handled with a visible error), and automatic bundled GCM fallback for an app
Fetch against a loopback HTTPS fixture (prompt once, then reuse). These used an
isolated ad-hoc copy of the built bundle with a temporary `HOME`; real provider
hosts, allowing a keychain prompt and the packaged desktop sign-in UI remain
open. See
[packaged prompt evidence](../agent-native-platform-verification.md#macos-packaged-desktop-keychain-folder-picker-and-gcm-fallback-checks-2026-12-23).

## Phase 3

- G3-01 P1 Verified after Phase 2: compare [zero-install SSH](ssh-remote-repositories.md)
  with the [existing helper plan](../remote-hosting.md); prove negotiated
  restricted stdio, watch/reconnect and multi-client safety before remote writes.

The [transport comparison](../remote-hosting.md#g3-01-transport-decision)
keeps desktop SSH Git-only. The [stdio preview](../../src-tauri/BACKEND.md#read-only-helper-preview)
negotiates an exact profile/version before opening one host-selected root.
[Process tests](../../crates/gitty-cli/tests/remote_preview.rs) exercise
denied methods, changed root, watcher delivery to both clients before and
after reconnect, stale handles/cursors, and index, ref and file preservation.
Windows authenticated SSH loopback with two release helpers also observed both
commits across a forced disconnect. Warm snapshot medians on three commits
were 446.6 ms initially, 900.2 ms alongside workspace tests and 649.2 ms
on independent repeat. Both repeat runs drained prior notifications and
required 650 ms of quiet before the second commit. This proves
a read-only protocol on a trusted host, not deployment,
external-VM latency, transparent desktop reconnect or multi-writer safety.
Helper writes remain disabled. Live VM acceptance belongs to hosting Track A.

Windows checks before the final startup-option hardening: frontend build,
release CLI build, Rust workspace check, formatting and full Rust workspace
(403 passed, 3 ignored). CLI/core Clippy completed with existing warnings.
After hardening, the complete CLI suite passed (43 passed, 1 ignored),
including leading policy flags with and without ambient askpass. Formatting
and knowledge validation passed. Independent whole-phase review and targeted
re-review found no remaining blockers. Reserve `--remote-read-only` anywhere
in `serve` arguments to prevent accidental unrestricted startup; prefix a
same-named accounts file with `./` as documented in the backend contract.

## Phase 4

- G4-01 P1 Verified after Phase 3: offline review checkpoints must invalidate changed
  files; keep Git patches authoritative. Defer provider assistance until
  deterministic review works and transmission is explicitly authorized.

[Offline checkpoints](split-diff-review.md) compare exact Git patch digests
at preview time. No provider request, write token, extra Git process or
repository-wide scan is involved. Verify by reopening a marked file, editing
it externally, refreshing and checking both the mark and Git state.

Windows release microbenchmark (101 samples per size, in-memory non-NUL
buffers): NUL scan, SHA-256 and hex formatting medians were 45 µs at
64 KiB, 652 µs at 1 MiB and 2,596 µs at 4 MiB. This isolates digest
cost, excluding Git reads, parsing, storage and rendering. A separate
headless Chromium exercise of parse, validation, map update and synchronous
localStorage write at 256 entries (48,275 characters, 101 batches of 10)
measured 0.39 ms median per update, 0.47 ms p95, excluding React and disk flush.

Windows checks: build, 576 Vitest tests, Rust workspace check, formatting
and 23 focused Rust tests passed. Core Clippy completed with existing
warnings. Independent review identified a parent-switch render loop;
memoization and a stateful merge-parent regression fixed it. The final
inspector suite (16 tests), build and independent re-review passed.
Full Rust workspace: 405 passed, 3 ignored. All 17 real-Git Chromium tests
passed after bounded Windows fixture cleanup retries and an exact staged-row
assertion with optional Git locks disabled in the test observer. The original
failure showed index lock contention; the lock holder was not confirmed.

## Phase 5
- G5-01 P1 Blocked on live test projects and production packages after Phase 4:
  verify provider parity (Azure DevOps first), keyboard
  and workspace restoration, signed upgrade and rollback on each desktop OS.

- G5-01a P1 Implemented: exercise [provider contracts](repository-cloning-and-accounts.md)
  offline first, then verify real accounts in disposable provider projects.
  Start with Azure DevOps OAuth and PAT discovery, clone, list and explicit PR
  creation; record provider-specific limits and preserve unrelated Git state.
- G5-01b P1 Verified on Windows: restore [tab order and selection](repository-tab-ordering.md)
  across a restart, switch and reorder with the keyboard, check focus, lazy
  open, storage failure, unavailable repositories and fixture/demo isolation.
- G5-01c P1 Blocked on production package pairs and disposable target systems:
  exercise a signed N → N+1 → N desktop transition, verify trust,
  launch, retained workspace and unchanged Git bytes. Record package and
  platform limitations separately from [runtime checks](../agent-native-platform-verification.md).

Azure verification compared the Microsoft REST 7.1 profile, accounts and
repository list examples with the parsing code. The reduced three-repository
fixture in [repository discovery](../../crates/gitty-core/src/provider_repositories.rs)
includes the default repository shorthand that discovery accepted but PRs
previously rejected. Offline PR checks cover list/create construction, fake
auth headers and response limits across Azure DevOps, GitHub, GitLab and
Bitbucket. Bitbucket remains token-only and outside account discovery.
Live GitHub (token and browser OAuth) and GitLab (browser OAuth) checks passed
on 2026-12-23; live Azure DevOps OAuth/PAT, keychain permissions and
provider-side outcomes still need an authorized test account and disposable
project.

The [Windows rehearsal](../agent-native-platform-verification.md#windows-test-signed-desktop-rehearsal-2026-12-17)
passed with a private test CA. Both modified copies failed digest verification.
Native WebView2 restored tab IDs, order, active selection and review state
after portable upgrade and rollback. This does not satisfy package acceptance.

Windows 2026-12-17: frontend build, 582 Vitest tests, workspace check,
formatting, 27 focused Rust provider tests, release version agreement and
knowledge validation passed. The Rust workspace passed 412 tests with 3
ignored. The normal Windows release build passed (Gitty 0.1.0).
Core Clippy completed with existing warnings.
Review fixes covered pre-normalization control characters in provider URLs
and transient tab-storage read failure. The external-commit browser check
missed its 2 s deadline under concurrent builds and again on focused retry;
three subsequent focused runs passed unchanged. Cause not isolated.
The large working-set fixture also intermittently missed the last row.
The scenarios now require active watch and committed fixture state
respectively, retaining the deadline and adding Home/End focus checks.
Both passed twice in focused runs and all 17 Chromium real-Git scenarios
passed together. Independent whole-phase audits and targeted re-review
found no remaining code blockers for the Windows changes.

[^search]: `Service::mutate_inner` and `Repository::search_with`.
[^blame]: `Repository::blame` and porcelain parser tests.
[^tests]: Real-Git compatibility and search fixtures.
[^operations]: Graph operation and conflict regression fixtures.
[^release]: Tag-triggered build jobs.
[^checks]: Linux checks workflow for frontend, headless crates and the TUI PTY smoke.
