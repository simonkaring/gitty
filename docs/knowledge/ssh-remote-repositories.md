---
type: Platform Boundary
title: SSH repository transport
description: How a repository on another machine is opened, which actions run remotely, and what stays refused.
status: draft
sources:
  - id: dto
    resource: ../../crates/gitty-core/src/dto.rs
  - id: process
    resource: ../../crates/gitty-core/src/process.rs
  - id: repository
    resource: ../../crates/gitty-core/src/repository.rs
  - id: operations
    resource: ../../crates/gitty-core/src/operations.rs
  - id: mutate
    resource: ../../crates/gitty-core/src/mutate.rs
  - id: conflicts
    resource: ../../crates/gitty-core/src/conflicts.rs
  - id: ssh
    resource: ../../crates/gitty-core/src/ssh.rs
  - id: ssh-tests
    resource: ../../crates/gitty-core/src/ssh_tests.rs
  - id: contract
    resource: ../../src-tauri/BACKEND.md
  - id: plan
    resource: ../../docs/ssh-remote-repositories.md
  - id: frontend
    resource: ../../src/model/ssh.ts
  - id: welcome
    resource: ../../src/components/Welcome.tsx
  - id: welcome-tests
    resource: ../../src/components/Welcome.ssh.test.tsx
  - id: features
    resource: ../features.md
---

# SSH repository transport

The [G3-01 comparison](../remote-hosting.md#g3-01-transport-decision)
keeps this Git-only path as the desktop default. The separate
[restricted stdio proof](headless-inspection.md) runs in the host working
directory and requires a fresh session and watcher after reconnect.
Windows loopback evidence does not establish real-VM or desktop support.

An SSH location (`{kind: "ssh", host, port?, user?, path}`) is a session whose Git runs
on another machine. `process.rs` wraps every command in one ASCII-only SSH envelope.
The login shell sees fixed syntax and octal bytes; explicit POSIX `sh` decodes them
with `printf` and evaluates the `env … git [-C path] …` script. Raw newlines and
history-expansion characters never reach the login-shell parser: nesting POSIX
single quotes alone was unsafe under tcsh. Expansion-aware platform limits fail
closed, and decoding leaves binary stdin untouched. The read and
mutation contracts therefore travel as remote `env` assignments rather than local child
environment, and `-c` overrides remain argv. Host, user, port and path are validated
wherever they are used, because `ssh` re-parses the remote command with the login
shell.[^dto][^process][^contract]

Policy is fixed, not user-tunable: `BatchMode=yes` and `StrictHostKeyChecking=yes`, no
identity, proxy or host-key options, no `known_hosts` writes, and the user's
`~/.ssh/config` authoritative for everything else. Multiplexing lives only on Unix
clients because Win32 OpenSSH lacks `ControlMaster`; its `ControlPath` is a quoted,
length-bounded hashed name per destination, because OpenSSH's `-o` parser splits an
unquoted value on spaces and a Unix socket path cannot hold OpenSSH's listener suffix.
Both the app-data directory and the random private temp fallback are measured and
validated for ownership, permissions and non-symlink directory type. Multiplexing is
skipped when neither fits rather than handing OpenSSH an unusable path. The local askpass and editor
bridges cannot be forwarded, so remote fetch/push authenticate on that host and a write
needing a local prompt is refused instead of silently losing the prompt.[^process][^contract]

Git-only work (reads, staging, hunk/line staging, commit/amend, branches, merge, rebase,
cherry-pick, reset, stash, fetch/pull/push, worktree create/lock/prune) runs through the
existing contracts. The three capabilities that need the remote filesystem use one
remote command each: the operation-metadata scan (`find` plus `cat`), `git_dir_entries`
(`find`), and conflict read/write via the WSL Python helper — so conflict editing needs
`python3` on the host and returns `unsupportedConflict` without it. Open/reveal,
`.gitignore` appends, worktree move/remove, cloning into the host, and interactive
rebase/reword are refused with explicit codes; mutation locks include the destination so
identical paths on two hosts are independent sessions.[^repository][^operations][^mutate][^conflicts][^contract]

`ssh_test` runs `git --version` and, with a path, the same discovery `repository_open`
uses, mapping host-key, authentication, resolution, connection, missing-Git and
not-a-repository failures to distinct codes before a tab exists. `ssh_directories`
lists immediate subfolders with one `find` per directory (no `python3`), so the connect
form can browse instead of demanding an exact path; both run without a session and
store nothing. The connect form mirrors the target validation only for feedback; the
backend re-validates.[^ssh][^frontend][^welcome]

The connection probe accepts both bare repositories and working trees. SSH lock
identity is textual: two aliases for one repository do not share a Gitty lock.
Tracked-content fingerprint patches are digested on the host with an independently
checked producer status; only the digest crosses SSH, without weakening content,
symlink, mode or conflict sensitivity.[^process][^repository][^ssh]

Verification is split: `ssh_tests.rs` runs the real workspace through a shell double of
`ssh` on Unix that joins remote arguments as OpenSSH does before a shell parses them
(quoting, remote environment, stdin framing, conflict helper, fetch/push against a local
bare remote, refusals, argv shape); `process.rs` unit tests cover the control path and
validate it with `ssh -G -F /dev/null`, which parses options without connecting or
reading the developer's SSH configuration (a malformed option fails the test). Authentication, host
keys, real networks and Windows clients are untested there and need a manual `ssh_test`
against a real host recorded as platform-scoped evidence.[^ssh-tests][^welcome-tests][^features][^plan]

[^dto]: Location shape and target/path validation.
[^process]: Transport options, remote script construction, quoting, control socket.
[^repository]: Open validation, session root revalidation, mutation-lock key.
[^operations]: Remote metadata scan, merge message via `/dev/stdin`, editor refusals.
[^mutate]: Remote `find` for Git-directory entries and the bounded remote write environment.
[^conflicts]: Shared Python helper over WSL and SSH.
[^ssh]: Connection probe and failure classification.
[^frontend]: Location identity, display destination, form validation mirror.
[^welcome]: Connect form, test action, and refused-capability copy.
[^welcome-tests]: Mocked-IPC UI tests for the connect form, WSL browse, and recents.
[^ssh-tests]: Shell-double integration coverage and its limits.
[^contract]: The authoritative IPC and transport contract.
[^features]: User-facing prerequisites and the manual-verification note.
[^plan]: Design record, delivered scope, and deliberate deviations.
