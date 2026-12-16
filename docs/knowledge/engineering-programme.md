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
---

# Engineering programme

Phase 1 open. Start with [maintenance](maintenance.md), inspect the checkout and
reproduce the next issue. Priority P0 precedes P1. Proposed needs evidence;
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
| G1-12 | P1 Ready | Windows test runner, G1-12a | Capture failing askpass phase and OS code under concurrency; isolate fixture configuration without hiding protected-config coverage. |
| G1-12a | P1 Verified | Blank Git read errors | Empty stderr from failed checked Git reads must report exit status or termination, never substitute captured stdout. |
| G1-03 | P0 Verified | Native mutation guard | Refuse replacement or redirection visible at preflight under a live native handle; preserve both indexes/worktrees and independent background-fetch and graph-job scheduling. |
| G1-04a | P1 Verified | Existing WSL transport | Exercise two invalid-byte names and a literal replacement character; require strict status/discard refusal and byte-exact explicit stage/unstage. |
| G1-04 | P1 Ready | G1-03, G1-04a | Design opaque path identity with collision fixtures (invalid bytes versus literal replacement, controls, whitespace); require byte-exact selected actions across hosts before enabling writes. |
| G1-05 | P1 Proposed | G1-03, G1-04 | Local recovery design: bound retention/bytes, pin pre/post refs, index and discarded content; test restart, preview and refusal after newer edits before enabling restore. |
| G1-06 | P1 Proposed | Existing reviewed push | Reproduce ambiguous disconnects; distinguish rejected vs unknown across clients, explicit endpoint lookup, no retry or remote undo. |
| G1-07 | P1 Ready | Disposable fixtures | Extend compatibility matrix below, record Git version/platform and assert unsupported writes preserve bytes. |
| G1-08 | P1 Proposed | G1-07 | Map trust boundaries for config/hooks, credentials, arguments and filesystem; add malformed parser corpus, race tests and dependency/release integrity checks. Require evidence of refusal and no side effects. |

Keep system Git authoritative. [Mutation safeguards](git-mutation-safeguards.md)
already cover reviewed writes, native advisory locking, sequencer recovery and
merge-work stashes. A handle check under the cached common-directory lock does
not itself establish checkout identity.[^search]
There is no general discarded-file journal. WSL/SSH lack that native process lock.

## Compatibility evidence

Source coverage, not blanket support: bare reads, detached HEAD, linked worktrees,
shallow parents/deepening, hooks and signing failures have fixtures.[^tests]
Submodule conflict pointers and interrupted merge/rebase/cherry-pick have focused
coverage; nested work is outside discard review.[^operations] SHA-256 has
[batch parser](../../crates/gitty-core/src/commit.rs) and
[SSH double](../../crates/gitty-core/src/ssh_tests.rs) coverage. Successful
signed commits/tags, custom filters, LFS and sparse checkout need dedicated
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
passed unchanged on rerun, cause unresolved (G1-12). Next: G1-03 first,
then G1-12. Stay in Phase 1.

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
Only the valid name enters the index; status and discard refuse with
`unsupportedEncoding`. All seven opt-in Ubuntu WSL tests passed (Git 2.53.0).

G1-12a: independent review and execution confirmed [checked reads](../../crates/gitty-core/src/process.rs)
retain nonblank stderr and report exit status or termination otherwise,
without exposing stdout. G1-12 remains open. On Windows the [CLI helper](../../crates/gitty-cli/tests/helper_process.rs)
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
Linux/macOS, live SSH or packaged GUI run. Next: G1-12 fixture isolation and
diagnostics, G1-07 native compatibility and G1-04 path design. Phase 1 stays open.

## Later gates (Deferred)

- G2-01 P1 after Phase 1: repeat [benchmarks](performance-benchmarks.md) by
  fixture, Git version and commit-graph state. Separate cold/warm, graph-ready
  vs complete, process memory/CPU, IPC, remote and multi-tab costs. Historical
  M1 Pro 100k fixture: 503 ms first 200, **not** full history. Profile before
  changing the existing spool, [incremental worker](../../src/graph/layout.worker.ts),
  batched reads, caches, Git engine or index.
- G3-01 P1 after Phase 2: compare [zero-install SSH](ssh-remote-repositories.md)
  with the [existing helper plan](../remote-hosting.md); prove negotiated
  restricted stdio, watch/reconnect and multi-client safety before remote writes.
- G4-01 P1 after Phase 3: offline review checkpoints must invalidate changed
  files; keep Git patches authoritative. Defer provider assistance until
  deterministic review works and transmission is explicitly authorized.
- G5-01 P1 after Phase 4: verify provider parity (Azure DevOps first), keyboard
  and workspace restoration, signed upgrade and rollback on each desktop OS.

[^search]: `Service::mutate_inner` and `Repository::search_with`.
[^blame]: `Repository::blame` and porcelain parser tests.
[^tests]: Real-Git compatibility and search fixtures.
[^operations]: Graph operation and conflict regression fixtures.
[^release]: Tag-triggered build jobs.
