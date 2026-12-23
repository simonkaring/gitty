# Native repository service

The commands described by `src/model/repository.ts`, `src/model/clone.ts`, `src/model/operations.ts`, and `src/model/worktrees.ts` are registered by `src/lib.rs`. The
Rust DTOs serialize the same camelCase fields and `{code, message}` errors.
`app_launch_path() -> string | null` returns the first non-option command-line
argument, made absolute against the launch directory but not otherwise
validated; the frontend opens it once per app run as a native tab, and
`repository_open` reports any error.

Ordinary index/commit writes use these commands:

- `repository_stage({handle, paths: string[]}) -> void`
- `repository_unstage({handle, paths: string[]}) -> void`
- `repository_discard({handle, paths: string[], expectedStatusFingerprint: string}) -> void`
- `repository_ignore_path({handle, path: string}) -> void`
- `repository_open_path({handle, path: string}) -> void`
- `repository_reveal_path({handle, path: string}) -> void`
- `repository_snapshot({handle, history?}) -> {state, status, operation, history}` (a read; see Read semantics)
- `repository_watch({handle}) -> {active: boolean, reason: string | null, message: string | null}` (see [Change events](#change-events))
- `repository_stage_hunk({handle, path: string, hunkIndex: number, fingerprint: string, lineIndices?: number[]}) -> void`
- `repository_unstage_hunk({handle, path: string, hunkIndex: number, fingerprint: string, lineIndices?: number[]}) -> void`
- `repository_create_commit({handle, message: string, identity?: {name: string, email: string}, expectedIndexFingerprint?: string}) -> {oid: string}`
- `repository_amend_commit({handle, message: string, identity?: {name: string, email: string}, expectedHead: string, expectedHeadRef: string | null, expectedStatusFingerprint: string, messageOnly?: boolean, requireUnpushed?: boolean}) -> {oid: string}`
 - `repository_git_identity({handle}) -> RepositoryGitIdentity`: `local` and `effective` name/email pairs plus `effectiveSources` for each field (`repository`, `repositoryInclude`, `worktree`, `global`, `system`, `command`, `other`, or `null`).
- `repository_set_git_identity({handle, identity: {name: string, email: string}, expectedLocal: {name: string | null, email: string | null}}) -> RepositoryGitIdentity`

`repository_commit({handle, oid})` resolves and reads only the commit object. Its legacy
`canEditMessage: false` / `editDisabledReason: null` fields mean **unchecked**, not permission.
`repository_commit_edit_eligibility({handle, oid}) -> {canEditMessage, editDisabledReason}`
provides the separate read-only verdict. The inspector requests it after HEAD details
render, only when message editing is available, and ignores superseded responses.
Unknown/loading/failed eligibility never enables editing. The verdict carries no
authority: the write re-checks everything it relies on.

Eligibility is read-only and checked cheapest-first, independently of commit detail:

1. A bare repository is not editable.
2. Only the commit HEAD resolves to is editable; any other commit is disabled with a
   reason pointing at interactive rebase. (Root and merge commits are editable when
   they are HEAD. The old ancestry and merge-history probes are gone.)
3. HEAD must be symbolic (a checked-out branch); a detached HEAD is disabled.
4. No operation in progress (the same check writes use) and no unmerged paths.
   A transient `index.lock` is deliberately excluded: it says nothing about
   eligibility, and the write itself still refuses with `indexLocked`.
5. No known remote-tracking ref may contain the commit
   (`git for-each-ref --contains <oid> --format=%(refname) refs/remotes`, which must
   succeed; a failed query is an error, never "not pushed").

Eligibility never fails open. Any error while checking (an operation in progress, a
failed Git command, an unresolved HEAD) is returned as a disabled verdict with
`canEditMessage: false` and a readable `editDisabledReason` such as "Editing is
unavailable because eligibility could not be checked: …". Remote-tracking refs are local
data: they only prove what the last fetch saw, never what the remote has now, and the
reason text says so. The demo backend returns `canEditMessage: false` for every commit.
An invalid requested revision can reject the eligibility command; the inspector
also keeps editing disabled on that error.
When `lineIndices` is supplied to `repository_stage_hunk` or `repository_unstage_hunk`, only the specified 0-based lines within the hunk are staged/unstaged using a selectively generated forward patch (and `--reverse` for unstaging), validating bounds and changed line kinds while preserving all working files and other index entries.

## Read semantics

- Git is the installed executable, launched with explicit arguments (no local shell).
  Native paths use `git -C`; WSL uses `wsl.exe --distribution … --exec env … git -C …`;
  SSH locations run `ssh … -- <user@>host <encoded POSIX-shell envelope>` (one remote
  argument) so Git executes on the remote host (see
  [SSH repositories](#ssh-repositories)). Native WSL UNC
  locations are rejected.
- Git reads disable optional locks, fsmonitor, automatic maintenance, replacement
  objects, external diff, textconv, implicit object fetching, and transport protocols.
  System/global/repository Git configuration and attributes are honored, including
  protected `safe.directory` settings. Native config-file environment selectors are
  preserved; repository/index/object-store environment overrides are removed.
  The safety settings above are targeted overrides, not a config-file exclusion.
  Search also disables signature verification so `log.showSignature` cannot launch GPG.
  Partial/promisor clones are explicitly unsupported to preserve offline behavior.
- Failed `process::checked` and `checked_with_input` reads with blank stderr
  report Git's exit status or signal termination as a `git` error. Captured
  stdout is never substituted for missing diagnostics.
- Blocking work runs in Tauri blocking workers. Captured commands have a 30-second
  limit and a 32-MiB limit per output stream. Requests have a 60-second subprocess
  budget. Streaming commands instead have a 30-second wait limit for each record,
  within the same per-request budget; time waiting for the user's next page is not
  counted. Stream records and stderr are bounded, with one queued record of read-ahead.
  Native process trees use Unix process groups or Windows kill-on-close Job Objects.
- Sessions and cursors are UUIDs. At most 32 sessions are open simultaneously.
  The registry lock is short-lived; history walks use a per-session lock while
  state, search, status, and diff reads run independently. Closing invalidates the
  handle immediately; acquired requests may finish before resources are released.
- History resolves current local/remote/tag/stash refs and HEAD to concrete commit IDs,
  then starts **one** `rev-list --date-order --stdin --` process per generation. The
  captured IDs are supplied newline-separated on stdin (a bounded anonymous file,
  16 MiB cap; tip IDs are at most 65 bytes), never on argv, so repositories with
  hundreds of refs cannot exceed Windows' ~32 KiB command-line limit. Search
  likewise feeds its tips to `git log … --stdin -- [path]`; only the optional
  pathspec stays on argv.
  History rows use committer timestamps, matching this ordering; original author dates
  remain in the underlying commit objects.
  It consumes only the requested page plus one lookahead ID. Backpressure pauses
  stdout consumption between pages. Consumed IDs are spooled in bounded page batches to an anonymous temp
  file, so replaying a cursor uses exactly the same order without keeping the entire
  history in memory. This never re-runs `--all`, re-resolves refs, or applies skip
  offsets to a new walk. **There is no 100,000-commit or whole-repository size rejection.**
  Git itself may still inspect ancestry before yielding topological output, depending
  on its version and commit-graph availability; Git's internal memory is not bounded
  by the application's record buffer. The replay spool grows with visited history.
  Pages are limited to 200 and a session to one retained generation. Starting a
  new generation expires prior cursors and terminates/reaps their walkers; replay
  within the retained generation stays pinned. Closing/expiring a session closes its
  temp files and terminates/reaps its walkers. Expired cursors return `staleCursor`.
  Objects removed by external pruning cannot be recovered; no retention refs are created.
- Commit objects provide original parent IDs, including unavailable parents at
  shallow boundaries. Page metadata uses one `cat-file --batch` command, with strict
  byte-length framing and aggregate output limits, rather than one process per
  commit. Missing objects cause explicit Git errors. Details and file
  patches load on demand. Search OR-matches case-insensitive literal substrings of
  **message, author name/email, and reference labels**, plus full/prefix commit hashes.
  Matching ref labels select only their pointed-to commits (annotated tags are peeled),
  not their ancestors. Full `refs/...` queries and the `HEAD` alias are supported.
  Branch reachability, date, and literal-path filters are ANDed with every match type.
  Git streams the filtered commits once in topological order; textual fields are
  OR-matched in the backend and matching IDs are deduplicated by that single walk.
  Each commit is one NUL-framed stream record, containing its ID, single-line author
  name/email headers and full message. This avoids four cross-thread handoffs per
  scanned commit without changing literal/Unicode matching or structural filters.
  Results are capped at 500, with a 501st match setting `truncated`. A scan that cannot
  finish within the request budget returns a timeout rather than incomplete results.
  Result summaries are hydrated with `cat-file --batch` in chunks of at most 200 IDs
  (the same strict-framing reader as history pages), preserving scan order: a full
  500-result search launches about nine processes in total instead of roughly three
  per result. Search needs only `CommitSummary`, so it does not run the per-commit
  message-edit eligibility check (which is now a separate lazy command).
  **Cancellation:** a session runs at most one search. `repository_search` registers a
  cancel flag at start and cancels the session's previous in-flight search, which then
  fails with `{code: "cancelled", message: "Search superseded"}` (clients treat it as
  silent). `repository_cancel_search({handle}) -> void` cancels the in-flight search of
  that session and is a no-op when none is running or the handle is unknown/closed.
  Closing a session also cancels its in-flight search; that search fails with
  `cancelled` (not `invalidHandle`). The flag is polled every ~10 ms while waiting for
  Git and per record, so a scan that has produced no output is interrupted promptly,
  and again before each hydration chunk and before returning; dropping the stream
  kills and reaps Git. The flag is swapped under a short per-session lock that is never
  held across a subprocess, and a search superseded after it has finished scanning
  still returns `cancelled`.
  Date filtering uses `--since-as-filter` to avoid pruning newer ancestors behind a
  timestamp-skewed commit (requires Git 2.37+). Summary parents always come from the
  actual commit objects, never path-simplified log parent lists.
- Status uses porcelain v2 NUL-delimited records; raw/numstat diff output is also
  NUL-delimited. Spaces, tabs, newlines, leading dashes, and pathspec metacharacters
  are preserved. Non-UTF-8 paths/metadata return `unsupportedEncoding` because the
  shared string contract cannot represent arbitrary native bytes. Blob display
  uses replacement characters for undecodable bytes, and so do the rows of a
  history page: one commit in a legacy encoding (a Latin-1 author name) shows
  replacement characters instead of failing the 200 commits around it. The
  search scan also substitutes replacement characters in undecodable author,
  email and message text emitted by Git. Matching uses that text, but only
  validated full hexadecimal OIDs identify results. Git may transcode declared
  encodings for the scan while raw batch summaries still show replacements.
  The single-commit detail read stays strict and returns `unsupportedEncoding`.
- Status fingerprints include tracked/untracked content so repeated edits with
  unchanged status letters still refresh. Untracked files are hashed with one
  `hash-object --no-filters --stdin-paths` batch; a name the line protocol cannot
  carry verbatim (newline, carriage return, leading quote), or a file Git stops at
  (a dangling symlink, a symlink to a folder, a vanished file), is hashed alone
  with a no-index patch while the files around it stay batched. On SSH, the tracked binary-capable
  patch is streamed into `git hash-object --stdin` on the host, transferring only
  its digest. A private temporary status file checks the producer independently
  of the pipeline consumer; incomplete/failed reads fail closed. This needs `mktemp`,
  `cat`, `rm`, `rmdir` and POSIX `sh`, not Python or base64. It still computes the
  complete patch remotely (not a stat-only cache). The tracked digest and untracked hash,
  and the independent state reads, run concurrently because each process launch
  has substantial, load-dependent overhead through `wsl.exe`. Repository state
  also fingerprints remotes and shallow boundaries
  so deepening without moving refs invalidates the walk. Reads are best-effort across
  concurrent external changes; nested repository contents are not recursively hashed.
- `repository_snapshot` returns repository state, working status and operation state
  from one read. State and status are computed once and shared with the operation
  state (whose fingerprint covers both) instead of once per command, and the four
  operation pseudo-refs (`MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`,
  `REBASE_HEAD`) resolve in one `cat-file --batch-check` instead of four processes.
  The first snapshot may reuse the server-owned opening state as its starting point;
  it is consumed once, never accepted as an unverified cache. State is read again at
  the end: if its fingerprint moved, or HEAD disagrees between
  state and status, the read restarts, and after three attempts fails with `unstable`.
  `repository_state`, `repository_status` and `repository_operation_state` remain for
  callers that need only one. `repository_state` lists `refs/heads`, `refs/remotes`,
  `refs/tags` and `refs/stash`, tagging the stash tip as `kind: "stash"` (name `stash`)
  so the sidebar and graph can show it apart from branches. History keeps the stash
  record as a row but skips its second-parent index commit (`<stash>^2`), which is
  Git plumbing rather than user history. The frontend hands the graph the stash
  record with only its first parent, so it draws the stash branching off the commit
  it was taken from. Optional `history` input is
  `{fingerprint?, previousHead?, preserve: string[], preserveLimit?: number, remap?: {from, to}}`.
  When its fingerprint differs, the snapshot starts history from **that starting
  state's concrete tips**, pages internally, and performs the final state check
  after history as well. Returned `history` is the aggregated `HistoryPage`; it is
  null when omitted or unchanged. Its cursor continues the same pinned generation.
  A cleared/expired walk (`staleCursor`), or a history read failure with changed
  state (such as a vanished tip), restarts from fresh state within the same three
  attempts; persistent races end as `unstable`. Other history errors retain their
  original error. The client retries HEAD/status mismatches before publishing even
  when it can reuse previously loaded history.
  The frontend therefore needs one snapshot IPC and no additional state read.
  On initial open or HEAD movement, it seeks HEAD for up to 2,000 rows. Selection/
  viewport candidates are sought only until found, within their former index plus
  400 rows (at least 400, backend cap 20,000), rather than always reloading the whole
  previously loaded prefix. Ordinary pages remain capped at 200; reaching an
  automatic bound preserves the cursor for explicit load/reveal.
  After a stage, unstage, hunk,
  discard or ignore it re-reads `repository_status` alone, since none of them can move
  HEAD or refs. Commit and amend keep the full refresh.
- The frontend's write lifecycle hands the write's outcome to the refresh
  (`reload(outcome)`) before refreshing. After an amend that confirmed a new `oid`
  (no write error), the refresh remaps the old `expectedHead` to that `oid` *inside*
  the snapshot read, before history paging: the automatic keep-visible candidates
  (selection and scroll anchor) are first filtered to commits that were in the previous
  history, and only then remapped. The walk therefore finds the new tip on its first
  page instead of paging the whole history for an ID that no longer exists, and the
  scroll anchor (ID and offset) is restored on the new row. The remap is honored only
  while the refreshed HEAD is that `oid`. A failed or uncertain write has no confirmed
  `oid`, so nothing is remapped, and a failed refresh never forces a reveal. The same
  filter stops later refreshes from walking all history for an inspector-only orphan
  (a selected ID that was not in the loaded history). Automatic keep-visible paging
  is bounded to the deepest retained candidate's previous index plus a 400-row margin,
  even when a previously reachable selection becomes orphaned after reset/rebase.
  The orphan remains selected and inspectable. Explicit reveal and paging are
  unchanged. After a successful refresh the selection moves to the new commit only if
  it is the same session, the selection is still the old HEAD, and no user selection
  has happened since the write was submitted (including away and back); compare
  base/target, refs and cherry-pick picks are never touched.
- Captured commands and stream finalization receive child-exit and reader-completion
  notifications instead of sleep-polling. A blocking waiter reaps the child; 25 ms
  checks retain execution/overall prompt deadlines, cancellation and output limits,
  including when descendants keep pipes open after the child exits. Stream record
  waits retain their ~10 ms cancellation checks and bounded backpressure.
- Native macOS Git resolves the user's PATH choice once. Only `/usr/bin/git` (the
  xcrun shim, including symlinks to it) is replaced with a validated executable from
  `xcrun --find git`; resolution failure falls back to plain `git`. User-selected
  wrappers, Git for Windows, Linux, WSL and SSH execution remain unchanged.
- Root commits compare against the computed empty-tree ID without writing objects.
  Merge comparisons default to first parent; a supplied parent must be an actual
  parent. Explicit comparisons resolve both inputs to commits before diffing.
- Conflict diffs display the working tree against stage 2 (ours), explained in
  `FileDiff.message`. The contract has no stage selector. Mode, rename, and index
  metadata are retained in that message because the contract has no mode fields.
  Hunk display is truncated at 20,000 lines with `truncated: true`; process output
  limits return an error rather than silently returning incomplete data.
- Working-file previews read raw metadata without calculating repository-wide
  numstat. Ordinary modifications use a literal-path, no-rename raw read; adds
  and deletes use whole-diff raw rename pairing to preserve source paths (Git
  may still read other rename candidates). The patch is scoped to the selected
  path and any rename source. Untracked/conflict membership validation scopes
  porcelain to the selected path; refresh fingerprints and write checks still
  read complete repository status. The selected index entries are checked before
  and after actionable patch reads, and hunk tokens still fingerprint original
  patch bytes and index entries. Commit/comparison file-list behavior is unchanged.
- `FileDiff.reviewFingerprint`, when present, is lowercase SHA-256 over the
  original Git patch bytes, including headers, before display conversion.
  Complete UTF-8 text patches with hunks qualify; NUL, conflict, binary,
  image, lossy and truncated previews do not. This optional field is for
  local review progress only. No mutation accepts it as authorization.
- Desktop `repository_diff` may also return `FileDiff.image` with `before` and
  `after` versions (nullable for additions/deletions) and a `sourceDiff` flag for
  SVG. Each version carries its path and either a MIME-allowlisted base64 image
  URL or an error. The source is the selected Git blob or a bounded, regular
  working-file read (16 MiB per side). WSL/SSH working-file previews use the
  same repository-rooted Python 3 helper as conflicts. Unmerged files retain
  their existing conflict diff, and headless diffs do not include image data.
  For unstaged/conflict previews only, a tracked worktree change with no raw diff
  entry returns `noPatch` with an explanation (often line-ending normalization);
  staged and untracked membership errors retain their normal behavior.
- Recent repositories are stored in app-data `recent-repositories.json`, capped
  at 20 and replaced atomically. No repository files are written. The list never
  blocks opening: a damaged file is replaced by the next open, and a file that
  cannot be read or written is left alone while the repository still opens.
- Identity reads report both repository-local and effective Git `user.name` / `user.email` values. The local values are read without includes; effective values honor Git's normal configuration precedence.
- The folder picker uses `rfd`'s native asynchronous dialog. WSL discovery decodes
  UTF-16 output; browsing invokes Linux `find` directly, NUL-delimited, one directory
  level at a time. WSL requires Windows and Linux Git, `env`, and GNU `find`.

## Change events

`repository_watch({handle})` starts one filesystem watcher for a native session
(idempotent) and returns `{active: true}`. WSL and SSH sessions return
`{active: false, reason: "unsupportedLocation"}`; a platform watcher that cannot
be created or registered (an inotify watch/instance limit, a vanished path) returns
`reason: "unavailable"` with the error text. Either way the frontend keeps polling.
Unknown or closed handles fail with `invalidHandle`.

- **Scope.** The working tree recursively (not for bare repositories), plus the
  Git directory and the common directory when they are outside it, so a linked
  worktree also sees shared refs, `packed-refs` and other worktrees' metadata.
- **Linux watch limits.** Inotify installs one watch per directory, so on Linux
  the working tree is registered as non-recursive watches for the root and each
  non-ignored descendant directory; `git check-ignore` decides which
  directories are pruned (for example `node_modules` or `target`), and newly
  created or moved working directories are added after the same check. Other
  platforms keep recursive watches.

- **Event.** `repository_changed` with payload `{handle}`. It means "something
  Gitty shows may have changed"; the frontend re-reads through the normal
  snapshot path, so all coherence checks still apply. Delivery is best-effort.
- **Coalescing.** A batch closes after 300 ms without events or 2 s after its
  first event, so continuous churn reports at most every ~2 s. At most 8,192
  queued events per session; overflow, notifier errors and rescan requests
  are reported as a change.
- **Filtering** drops only what cannot change displayed state: anything under
  `objects/`, `*.lock` files inside Git directories (their completion renames
  onto a watched target), access-only notifications, and working-tree paths
  that `git check-ignore -z --stdin` (read environment; tracked files are never
  ignored) reports as ignored. A batch of more than 4,096 distinct working paths,
  a non-UTF-8 path, or a failed ignore check counts as a change.
  On Windows, `ReadDirectoryChangesW` reports `FILE_ACTION_MODIFIED` as
  `Modify(Any)` without identifying the field. For that event only, metadata on
  the Git directory itself and its existing `hooks`, `info`, or `logs`
  subdirectories is ignored: entry changes are also delivered at their changed
  child path, where refs, index/config files, other metadata directories, and
  working files remain conservative. File-level and non-`Modify(Any)`
  Git-directory events are never dropped by this rule.
- **No refresh loop.** Gitty's reads run with `GIT_OPTIONAL_LOCKS=0`,
  `core.untrackedCache=false` and `core.fsmonitor=false`, so status/diff never
  rewrite the index; history spools and stdin files live in the system temp
  directory. `watcher::tests::snapshot_reads_do_not_report_changes` checks this on
  a dirty repository. A Gitty write emits a follow-up event after its explicit
  refresh, which is one extra read, not a loop.
- **Lifecycle.** Setup and teardown never hold the session registry or watcher
  map lock. `repository_close` stops the session's watcher; a watch racing a
  close is stopped and reports `invalidHandle`. Closing the window stops all
  watchers. Sessions are capped at 32, so watchers are too.

## SSH repositories

A repository may live on another machine. `RepositoryLocation` then serializes as
`{kind: "ssh", host: string, port?: number, user?: string, path: string}`, and
`repository_open` accepts it exactly like a native location. Git never runs locally
for such a session: every command is one `ssh` invocation that executes Git next to
the working tree, so all read and write semantics above carry over unchanged.

Transport policy (fixed in `process.rs`, not configurable from the frontend):

- `ssh -T -x -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 [ControlMaster/ControlPath/
  ControlPersist] [-p port] -- destination <envelope>`. OpenSSH joins remote
  arguments before the login shell parses them. The one envelope argument contains
  only fixed ASCII syntax and octal-encoded script bytes: POSIX `printf` inside
  explicit `sh` decodes and evaluates the script without consuming stdin. Raw
  user newlines/quotes/history expansions never reach the login-shell parser;
  nesting POSIX single quotes alone is unsafe under tcsh. Expanded commands are
  capped at 24 KiB on Windows and 96 KiB on Unix (`inputLimit`), leaving room for
  local SSH options; binary messages/pathspecs/helpers retain their stdin channel.
  Multiplexing is Unix-only
  because Win32 OpenSSH does not implement `ControlMaster`. Its control sockets live in
  `<app data>/ssh` with mode 0700, one 16-hex name per destination, or in a per-process
  randomly named private temp directory when that path is too long or unsafe.
  Existing control directories must be real directories owned by the effective
  user without group/other permission bits; symlinks are refused, not chmodded.
  The `ControlPath` value
  is double-quoted for OpenSSH's `-o` parser, which splits unquoted values on spaces,
  and stays within 88 bytes so OpenSSH's `.XXXXXXXXXX` listener suffix fits
  `sun_path`. Both candidate directories are measured; if neither fits (a long
  `TMPDIR` too), that command runs without multiplexing instead of failing.
- The script is `env <assignments> git [-C <path>] --no-pager -c … <args>`. Every word
  is single-quoted; SSH forwards no local environment, so the read/mutation contract
  variables (`GIT_OPTIONAL_LOCKS`, `LC_ALL`, `GIT_NO_LAZY_FETCH`, `GIT_TERMINAL_PROMPT`,
  `GIT_NO_REPLACE_OBJECTS`, `GIT_LITERAL_PATHSPECS`, `GIT_PAGER`, identity overrides)
  travel as remote `env` assignments. `-c` overrides stay argv.
- `~/.ssh/config`, the SSH agent and the remote host's own credentials remain
  authoritative. Gitty adds no identity, proxy or host-key options, never writes
  `known_hosts`, and never falls back to weaker checks. It cannot forward the local
  askpass or editor bridges, so remote fetch/push authenticate on that host, and a write
  that would need `GITTY_*`/`GIT_ASKPASS`/`SSH_ASKPASS` returns `unsupportedOperation`.
- `host`, `user`, `port` and `path` are validated on every use, not only at open:
  host/user are `[A-Za-z0-9._-]+` without a leading `-`; the port is 1–65535; the path
  is absolute POSIX with no control characters and no `..` segment. The remote's own
  `rev-parse --show-toplevel` answer is validated the same way before it is reused.

Capabilities that need the remote filesystem beyond Git use a remote command instead of
a local path: the operation-metadata scan is one `sh -c 'find …'` plus `cat` per existing
name, `git_dir_entries` is one `find`, and conflict read/write reuses the WSL Python
helper (`python3 -c …`) with the same JSON+bytes stdin protocol. A host without
`python3` still opens and reads; conflict editing then returns `unsupportedConflict`.

Refused over SSH with a normal `{code, message}` error (never a UI-only disable):
`repository_open_path` and `repository_reveal_path` (`unsupportedLocation`),
`repository_ignore_path` (`unsupportedLocation`), worktree move/remove
(`unsupportedLocation`), cloning into an SSH destination (`unsupportedLocation`), and
interactive rebase/reword (`unsupportedOperation`). Worktree create/lock/unlock/prune,
untracked discard, stash, merge/rebase/cherry-pick/reset, tags and branch deletion
remain available because they only need Git.

## Experimental agent CLI and test host

The Cargo workspace keeps `gitty-core` and `gitty-cli` independent of this
Tauri host; the desktop package depends on `gitty-core` for the same repository
engine. The restricted `AgentService` supports native-local repository
state/snapshot/status, history
and search, commit/diff/identity/remote/stash/worktree reads, guarded staging,
unstaging, discard, hunk writes, amend, conflict resolution, Git operations,
branch deletion, and worktree review/execute. Each dispatch runs inside
`process::request`, so
subprocesses receive the normal request deadline and errors retain their
`{code,message}` domain fields.

One-shot commands are `capabilities [--json]`, `status --repo PATH [--json]`,
`history --repo PATH [--limit N] [--json]`, `stage|unstage --repo PATH
--path PATH...`, and `commit --repo PATH --message-file FILE [--json]`.
Commit messages are bounded to 64 KiB, read from a file or stdin when the file
is `-`, and must be valid UTF-8. Stage/unstage require one or more explicit
paths. Every option is checked; no paths means no write.

`serve --stdio` uses protocol major version 1 with one JSON request/response per
line, request IDs, strict UTF-8, a 1 MiB request-line cap, parameters
deserialized once into the same typed DTOs used to publish method schemas
(including nested unknown-field rejection; an explicit `null` for an optional
field means omitted, and any malformed params object returns one
`invalidRequest`), and structured `{error:{code,message}}` responses.
Up to four requests execute concurrently, with eight queued; responses can
arrive out of order and must be matched by ID. `repository_cancel_search` is
handled by the reader while searches execute. A full queue returns `serverBusy`.
Handles and cursors are process-local. EOF or broken output closes request
admission, discards queued requests, stops events, cancels active clone/search/
prompt work, and closes sessions before joining workers; shutdown repeats
cancellation/cleanup every 25 ms while workers remain, then joins them, to catch
work admitted immediately before shutdown. Already-started writes retain their
normal outcome and are not claimed rolled back. Native watcher, Git activity,
clone-progress, and opt-in prompt events use versioned envelopes.
`repository_watch` starts the native filesystem watcher, as on the desktop, and
emits `repository_changed`; WSL/SSH sessions and a watcher that cannot start
(such as an exhausted inotify limit) report `{active: false, reason}`, so the
client polls instead.

### Read-only helper preview

`gitty-cli serve --stdio --remote-read-only` is a separate, opt-in profile.
The host sets the working directory to the trusted native repository root.
Use exactly those arguments; account and prompt options are incompatible.
For `serve`, the literal `--remote-read-only` is reserved even where a path
is expected. Use `--accounts-file ./--remote-read-only` for an ordinary
server with that filename. This prevents a misplaced option from starting
an unrestricted server.
The limits (1 MiB request, 4 MiB response), queue, ID correlation and shutdown rules apply. There
is no activity stream, SSH launcher or desktop routing.

Before any repository call, send `capabilities` with protocol major 1 and
exactly `{"profile":"remoteReadOnly","helperVersion":"0.1.0"}` (substitute
the expected CLI package version). Require the same profile, exact version,
major and required methods in the reply. A mismatch returns `unsupportedProtocol`;
repository calls return `handshakeRequired` until the first success. A later
mismatch does not revoke that success. The reply lists the bounds, methods,
native location, disabled prompts/accounts and permitted event kinds.
Version matching is compatibility checking, not authentication.

- `repository_open({})` returns the normal native state. No client path is
  accepted. Only one successful open per process, including after close.
  Failed root checks do not consume the slot. The canonical root must match the
  working directory. Native repository identity is verified at open and
  before subsequent reads and watch setup, not atomically against external
  filesystem changes.
- `repository_watch({handle})`, `repository_snapshot({handle,history?})`,
  `repository_history({handle,cursor?,limit?,query?})` and
  `repository_close({handle})` use the standard DTOs. Close also works if
  identity changed. All other repository and policy operations are denied.
- Treat `repository_changed` and `events_dropped` as refresh hints. If
  watching is inactive, poll. On disconnect discard this generation and
  start a new process, handshake, open, subscribe and take a fresh snapshot.
  Never auto-replay or silently switch to a different backend.

### Ordinary stdio policies

When started with `--accounts-file PATH`, stdio exposes provider token connection,
device OAuth start/poll/cancel, and existing account-backed provider operations.
Token input is accepted only as a bounded JSON request (not a CLI option); it is
stored through the OS credential store and is not written to activity/event logs.
OAuth returns a validated provider verification URL and user code without opening
a browser; polling obeys provider intervals, uses bounded HTTP requests, and can
be cancelled. Without the opt-in, account methods return `accountPolicy` and are
omitted from capabilities.

SSH test and directory discovery use the shared validated, shell-free SSH API.
On Windows, WSL distribution and directory discovery use `wsl.exe`; missing WSL
returns `wslUnavailable`, and WSL methods are omitted from non-Windows
capabilities. These discovery methods are read-only and do not extend the local
native mutation lock to WSL or SSH hosts.

Native `Service::mutate` writes also acquire an OS-backed exclusive advisory
lock at `<Git common directory>/.gitty-mutation.lock`, after the in-process
repository lock and before revalidating the session and performing the action.
Acquisition is nonblocking: contention returns `{code: "repositoryBusy"}` before
the mutation closure runs, avoiding indefinite waits and hook-to-CLI deadlocks.
The file may remain after use; the OS lock, not file existence, controls
exclusion and is released when the process exits. Linked worktrees share the
common-directory lock. WSL/SSH sessions do not use this local lock, and
external Git remains an independent actor protected by Git's own locks and
existing freshness checks.

`request --repo PATH --method METHOD --params-file FILE` invokes a guarded
repository method for one native-local session. The strict JSON params file is
limited to 1 MiB and must not provide a `handle`; the command assigns one and
closes the session after dispatch. Use `-` for stdin. Reviews whose authority is
session-local (including worktree review tokens) must be reviewed and executed
within the same `serve --stdio` process: review token state is not portable.
The stdio dispatcher has bounded concurrent requests. Cancellation remains method-specific; provider OAuth has an explicit
cancel method.
Each serialized response is capped at 4 MiB.

One-shot `--json` failures, including argument and domain errors, are emitted to
stdout as `{"error":{"code","message"}}`; without `--json`, diagnostics go to
stderr. Commit-message files and stdin are read through a 64-KiB-plus-one-byte
limit before UTF-8 validation.

The Playwright test host is enabled only by the E2E Vite harness. It uses a
same-origin, loopback-only bridge with per-run bearer authentication, Host and
Origin checks, a registered disposable fixture root, and a narrow method/path
allowlist. It launches `gitty-cli serve --stdio`; ordinary browser preview
remains synthetic. This verifies Chromium plus the real Rust/Git backend, not
the packaged Tauri webview. The harness removes inherited `GIT_*`, `GITTY_*`,
editor and askpass variables before constructing isolated Git configuration.
Playwright tracing is disabled because traces would retain bridge authorization
headers; failure screenshots and bounded backend stderr diagnostics remain.

`ssh_test({target: {host, port?, user?, path?}}) -> {gitVersion, name}` runs the same
transport without a session: `git --version` always, then bare/worktree discovery
plus the directory name when a path is given. It stores nothing. Failures map to
`invalidHost`, `invalidUser`, `invalidPort`, `invalidPath`, `hostKeyUnknown`,
`authRequired`, `hostUnknown`, `connectFailed`, `posixShellRequired`, `notARepository`,
`gitMissing`, `timeout`, `ssh` or `git`, with the original stderr and a suggested fix.
`posixShellRequired` is the Windows-OpenSSH case: `cmd.exe`/PowerShell cannot run
`env`, `sh` or `find`, so Windows remotes are refused rather than half-supported.

`ssh_directories({target: {host, port?, user?, path}}) -> [{name, path}]` lists the
immediate subdirectories of one remote directory for the connect form's **Browse…**,
so an exact path is not required. It is one `find <path> -mindepth 1 -maxdepth 1 -type d
-print0` (NUL-delimited, UTF-8 required, sorted by name), needs no `python3`, and reads
nothing else. The path gets the same validation as a repository path; a missing
directory returns `notFound`, an unreadable one `permissionDenied`, a failed remote
command `listFailed`, and a dead connection keeps the SSH transport codes.

Fingerprints and mutation locks stay per session; the lock key includes the SSH
destination (`user@host:port`) as well as the common Git directory. This is textual
identity: different SSH aliases for the same underlying host/repository do not share
a Gitty lock; Git's own locks and external-change checks still apply.

## Worktree management

- `repository_worktrees({handle}) -> Worktree[]`, with `{path, head, branch, bare, main, locked, prunable}`. `head`/`branch` are nullable; `locked` and `prunable` are nullable reason strings (an empty string still means locked/prunable). Reads use `git worktree list --porcelain -z --expire now`; native existing roots are canonicalized. Detached/unborn/bare entries remain representable.
- `repository_worktree_review({handle, request}) -> {token, preview}`.
- `repository_worktree_execute({handle, request, token}) -> void`.

`request` has `{action, path, destination, branch, startPoint, reason, force}`;
`action` is `create`, `move`, `remove`, `lock`, `unlock`, or `prune`. For create,
`branch` is an optional new branch name, `startPoint` is a required existing
branch/commit, and an omitted new branch delegates checkout/detachment to Git.
Create/move require a new, absolute destination; fields are bounded at 4096 bytes
and reject NUL. Native WSL UNC destinations are refused. WSL retains its original
distribution and Linux paths; destination checks use shell-free Linux `test`.

The review token pins the request and worktree list; create also pins the resolved
starting commit, move/remove pin the target's content-aware status, removal also
pins ignored files, and prune pins its exact dry-run output. Ignored names are
streamed from `ls-files --others --ignored`, so build output has no listing cap.
Up to 5,000 ignored files and 256 MiB (size checked natively only) are pinned by
content; a larger set, typically build output, is pinned by its path list only
(additions and removals are detected, edits are not), and the preview says so.
Reading metadata for hundreds of thousands of uncached files would take tens of
seconds.
Untracked and ignored content hashing batches `hash-object --stdin-paths` path
lists below the 8 MiB stdin limit. Execution reconstructs this
evidence under the common-directory mutation lock. This rejects already-visible
external changes but is not an atomic transaction with external Git/filesystem
actors. Destination and content checks fail closed on errors or process limits.

Main/bare entries cannot be moved, removed, locked, or unlocked here. Locked
targets must be explicitly unlocked before move/remove; force never bypasses a
lock. Normal remove refuses dirty status; force uses one `--force` and leaves
Git's additional protections (including unsupported submodule cases) intact.
Removal also refuses untracked/ignored nested-repository directory entries whose
contents cannot be represented by the status fingerprint.
Both modes may delete ignored files and retain the branch. The UI separately
acknowledges forced removal after capture; toggling force invalidates capture.

Move/remove refuse any target with an open service session. Prune uses
`--dry-run --verbose --expire now` for review, includes stdout and stderr, and
refuses open prunable targets before execution. Locked registrations are retained
by Git. Prune deletes registration metadata, not working folders or branches.
Session publication now shares the repository mutation lock to avoid racing
move/removal; a queued mutation rechecks that its handle remains open after
acquiring that lock. Successful moves reconcile recent paths to the actual Git
destination; removal/prune remove obsolete recents. There can be a post-write
reconciliation failure: refresh and review, never automatically retry.

The pane uses the existing single-attempt operation/refresh lifecycle. Sidebar
lists refresh on pane revision/activation, focus, explicit refresh, and in-app
worktree-change notifications. Opening reuses existing canonical tab identity.
The demo lists only its synthetic main worktree and disables management. Host
real-Git regressions are in `worktrees.rs`; dialog tests mock IPC. Windows/WSL
runtime coverage is not implied by host tests.

## Write semantics

### Explicit history acceleration

- `repository_commit_graph_status({ handle })` returns the string `present`,
  `missing`, or `disabled`. The read checks effective Boolean `core.commitGraph`
  first (`false` takes precedence over an existing file), resolves monolithic
  `objects/info/commit-graph` and split `objects/info/commit-graphs/commit-graph-chain`
  paths through `git rev-parse --path-format=absolute --git-path`, and checks
  effective recursive alternates reported by `git count-objects -v` if the primary
  store has no graph. It does not walk history, validate graph contents/freshness,
  or report Bloom-filter coverage. File tests execute on the repository's native,
  WSL, or SSH machine; remote paths are never inspected on the host filesystem.
- `repository_write_commit_graph({ handle })` returns `ActionOutput { output: "" }`.
  This explicit, single-attempt write rechecks configuration and refuses
  `core.commitGraph=false` with `commitGraphDisabled`. It uses `git_mutation_command` and logs
  `git commit-graph write --reachable --changed-paths --split` through the same
  activity-log sink as other writes, with a 15-minute subprocess deadline.
  A separate common-directory job registry rejects overlapping Gitty commit-graph
  writes with `commitGraphBusy`, including linked-worktree sessions. It never holds
  `Service::mutate`'s ref/index/worktree lock, so ordinary writes and worktree opens
  can proceed. Git's own commit-graph lock protects against external writers.
  Closing the owning session or window cancels the write and kills/reaps its local
   process tree (including the WSL/SSH transport); abnormal reader cleanup is bounded
   even if an escaped descendant retains the pipes. Remote process cleanup is subject
  to the transport's disconnect behavior. Preflight reads retain their ordinary
  bounded read deadlines and check cancellation before launching the long write.
  Git's default size-tiered split strategy reuses layers for repeated writes;
  existing layers need not gain filters until Git rewrites them. Only object-store
  commit-graph metadata is written (including split-chain/layer updates and Git's
  own lock files). **Refs, index, and working files are untouched**; this action
  does not run gc, repack, prune objects, fetch, or modify configuration. It does
  not need a reviewed HEAD/status fingerprint because it cannot overwrite user
  content or move refs. Bare, linked-worktree, WSL, and SSH repositories are
  supported; ordinary stage/commit operation-state refusals do not apply.
  Shallow repositories return `unsupportedShallowCommitGraph` because Git cannot
  use commit-graphs with shallow boundaries; Gitty does not unshallow or fetch.
- `snapshot_with_history` reports `firstPageMillis` for the first page of a fresh
   walk, excluding surrounding snapshot reads. The client requires snapshot history
   for changed state rather than separate history reads. Advice requires missing metadata and at
  least 300 ms, and is dismissed per canonical repository identity. The palette action is available independently
  of advice eligibility. Advice caches status (including in-flight requests) per
  session handle until a commit-graph write completes. A lightweight progress flag
  prevents duplicate pane actions without blocking other writes or tab closure.
  After success or failure it waits for ordinary writes to settle and refreshes
  without retrying; acceleration explicitly starts a new history walk
  even when refs are unchanged, and success is shown only after reconciliation.

### Ordinary staging and commits

The experimental TUI uses separate typed, in-process review entry points.
Stage pins selected status, index entries, and content (including rename
partners); unstage pins selected index entries and its HEAD/ref reset base.
Commit pins HEAD/ref and the full staged-entry snapshot and checks the
resulting tree after hooks run. Revalidation takes the Gitty mutation lock,
not a transaction with external Git. Existing IPC and stdio requests do not
acquire these new review parameters.
TUI list writes validate every reviewed file before a single index mutation.
Hunk/line writes use the existing diff fingerprints; in-process `discard_hunk`
validates the unstaged diff and reverse-applies its original Git bytes to the
worktree only. File discard retains its complete-status guard. Terminal amend
additionally pins complete status and rechecks edit eligibility under the lock
before `amend_commit_with_identity`, with the same post-hook tree comparison.
The terminal does not offer amend for merge commits.

Terminal branch create/checkout/rename submits the reviewed `OperationRequest`
to `run_operation`; deletion uses `delete_branches` with the reviewed HEAD/ref,
target OID and, for origin, push URL. Checkout is clean-worktree-only and
deletion never implicitly forces. Stash-list apply/pop/drop pins its OID and
the operation fingerprint (including HEAD, refs, index and worktree), with
restore-index an explicit review toggle. Every attempt rereads repository state.

`GitAction` also accepts `{"kind":"renameBranch","branch":"refs/heads/old","name":"new"}`.
It uses the same `expectedHead`, `expectedHeadRef`, and `expectedOperation`
review guard as branch creation. Only existing local branches can be renamed;
the new name is validated and an existing target or a source checked out in
another worktree is refused. Git's non-forced `branch -m` moves its reflog and
configuration, preserving the index and working files. The JSON schema includes
this action; the desktop has no rename control yet.

This section describes the ordinary staging/commit API. Graph operations and
targeted conflict resolutions have the additional contract documented below.

- Every write names its files. `paths` is required and an empty array is an
  `invalidRequest` error: **empty never means "all changes"**, and there is no
  whole-tree form. Paths are repository-relative, rejected when absolute, empty,
  longer than 4096 bytes, or containing `..`, `.`, or empty segments. A single
  trailing `/` (how status reports untracked directories and embedded
  repositories) is trimmed, so such an entry stages as the one path it displays.
  Requests are capped at 1 MiB of path bytes, not by a file count, so Stage all
  and Unstage all send every file of a large change; duplicates are merged. Names with spaces, tabs, newlines, Unicode, a leading `-`, or pathspec
  metacharacters (`*`, `[`, `?`, `:`) stay literal: `GIT_LITERAL_PATHSPECS=1`
  disables pathspec magic and globbing, and `--pathspec-file-nul` disables
  C-quoting.
- **Nothing variable travels on the command line.** Paths are sent to Git on
  stdin with `--pathspec-from-file=- --pathspec-file-nul`, and the commit message
  with `--file=-` (both available since Git 2.25; the read path already requires
  2.37). Windows caps an entire command line near 32767 UTF-16 units and Unix
  caps both the total and each single argument, so no argument-shaped request
  could honor the limits above on every platform. Git arguments are now a short
  fixed set, with one exception: `git clean`, used to discard untracked files, has no
  pathspec-from-file form, so its paths follow `--` in batches of at most 16 KiB of
  arguments per process (still literal under `GIT_LITERAL_PATHSPECS=1`). Stdin is a bounded anonymous temp file, so there is no pipe writer
  that could deadlock against full output pipes, and the same handle is what WSL
  forwards into the distribution. Conflict pre-checks query the whole index
  (`ls-files --unmerged -z`) and are filtered in the backend for the same reason;
  a selected directory also covers conflicts inside it. An empty
  `--pathspec-from-file` payload would mean *every file* to Git, so the write path
  re-checks for a non-empty pathspec immediately before the process starts, and
  the payload is NUL-**separated**, never NUL-terminated (a trailing NUL would be
  an empty pathspec element).
- Git reads the commit message from stdin before it runs any hook, so hooks still
  see an immediately closed stdin: they cannot consume the message and cannot
  block waiting for input.
- Writes use a separate command contract from reads. They keep
  `GIT_LITERAL_PATHSPECS`, `GIT_NO_LAZY_FETCH`, `GIT_NO_REPLACE_OBJECTS`,
  `GIT_TERMINAL_PROMPT=0`, `protocol.allow=never`, `core.fsmonitor=false`,
  `core.untrackedCache=false`, `maintenance.auto=false` and `gc.auto=0`, and are
  launched with explicit arguments (SSH uses the encoded shell envelope above). They drop the read-only
  overrides: `GIT_OPTIONAL_LOCKS=0` (a write must take the index lock),
  `LC_ALL=C`, and the diff display suppressions, because `git -c` settings reach
  hooks through `GIT_CONFIG_PARAMETERS` and hooks deserve the user's own
  environment. Repository/index/object-store and identity `GIT_*` variables are
  removed exactly as for reads, so an inherited `GIT_INDEX_FILE` or
  `GIT_AUTHOR_NAME` cannot redirect a write; native config-file selectors are
  preserved. Configured hooks, `commit.gpgsign`/`gpg.program`, `commit.cleanup`,
   identity and templates are honored, and their failures are surfaced verbatim
   (stderr and stdout, capped at 4000 characters). An optional saved profile
   overrides author and committer environment variables for a new commit, or
   committer alone for an amend (Git retains the old author); no Git config is
   written. The values are validated and passed in the process environment
   (through WSL's `env` launcher for Linux Git) only for that commit command.
   **No `--no-verify`,
  `--no-gpg-sign`, `--force`, `--all`, or `-a` is ever passed**; `--amend` is used
  only by the explicit amend command. No global Git configuration is written.
  Hooks run with stdin closed, so a hook
  that expects a terminal fails instead of hanging.
- Writes for the same underlying repository are serialized by one mutation lock
  keyed by `kind + common directory`, so additional sessions on the same
  repository — and linked worktrees, which share refs and objects — queue behind
  each other. Different repositories never share a lock, and the registry lock is
  only held while looking the key up, never across a subprocess. Validation runs
  inside the lock, so checks and the write are one unit relative to other Gitty
  sessions. External Git can still change the repository before the subprocess
  acquires Git's own index/ref locks. Reads are never blocked.
- A live native session records root, Git-directory and common-directory
  filesystem IDs at open (device/inode on Unix, volume serial/file index on
  Windows). The IDs are private to the engine. Before acquiring the advisory
  file lock, ordinary writes check that the directories still match. Under
  that lock, including nested reviewed actions, Gitty rechecks their IDs
  around `rev-parse` discovery of the bare flag, Git directory, common
  directory and worktree root. Unavailable IDs or a failed/mismatched probe
  refuse the write with `staleOperation`; reopen and review the repository.
  Background fetch and commit-graph maintenance independently verify the
  target before writing. These checks detect already-visible redirections;
  they cannot pin a path across an external rename after verification or
  across a new session. WSL and SSH do not inspect local filesystem IDs.
- Applying a saved identity explicitly sets `user.name` and `user.email` in repository-local Git config (`git config --local --replace-all`), shared by linked worktrees. Values are validated like commit profiles and local values are compared against `expectedLocal` under the mutation lock; external changes detected before writing return `staleOperation`. Only those two keys are written, not global Git config. Git config writes use separate commands, so a failure after the first command may leave one field changed; clients re-read the identity after any failure. Worktree-specific config can override the shared local values and is shown separately in the effective read.
- Before an ordinary stage/unstage/commit write: bare repositories are rejected (`bareRepository`); an
  in-progress merge, rebase, `am`, cherry-pick, revert, sequencer run or bisect is
  rejected (`operationInProgress`), detected from this worktree's Git directory
   *and* by resolving `MERGE_HEAD`/`CHERRY_PICK_HEAD`/`REVERT_HEAD`
  through Git in one `cat-file --batch-check`, because the reftable backend keeps
  some of those outside the Git directory; an existing `index.lock` is reported as
  `indexLocked`. Gitty never removes a lock manually; dedicated graph commands
  delegate explicit continuation/abort to Git. A branch literally named like a pseudo-ref fails
  closed as an operation in progress.
- Unmerged paths are refused (`unresolvedConflict`) for stage and unstage, and
   any unmerged path refuses an ordinary commit; the ordinary diff stays read-only and the
  conflict stages are left intact (`git reset -- path` would silently discard
  them).
- Stage runs `git add --all`, so deletions stage as deletions and a rename staged
  as its old and new path becomes a rename in the index.
- Unstage runs `git reset --quiet`, which restores those index entries
  from HEAD — or empties them on an unborn branch — and **never reads or writes
  the working tree**. Partially staged files keep their working-tree content.
  Paths that match nothing are a silent no-op in Git, so a stale selection
  resolves on the frontend's next refresh rather than failing.
- Ordinary discard destroys selected working-tree content, so it is guarded
  twice. Under the mutation lock it re-reads the status and compares its fingerprint
  with the one the caller reviewed (`staleOperation`, nothing touched, when it moved),
  then classifies every requested path from that fresh status and refuses the whole
  request before running anything if any path does not qualify. Untracked files are
  deleted with `git clean --force --quiet -- <paths>`; tracked files with a worktree
  status of `M`, `D` or `T` are restored with `git restore --worktree --no-recurse-submodules
  --pathspec-from-file=- --pathspec-file-nul`, whose source is the index, so staged
  content, including the staged half of a partially staged file, is kept. Refused with
  `invalidRequest`: staged-only or unchanged paths, unknown paths, directory or nested
  repository entries (a status path ending in `/`), and intent-to-add, renamed or
  copied entries. Raw diff gitlink modes also refuse submodules, whose nested edits
  are not covered by the parent status fingerprint. Restore explicitly disables
  recursion regardless of user configuration. Unmerged paths and operations in progress are refused as for stage.
  This preflight cannot exclude external edits after the status check. In
  particular a replacement directory at an explicitly selected untracked path
  can be cleaned recursively. There is no automatic recovery journal.
  Restore runs before clean. A failure part-way through the clean batches leaves earlier
  batches applied, so clients re-read status after any outcome. There is no whole-tree
  form and `paths` must be explicit.
- `repository_ignore_path` appends `/<path>` to the root `.gitignore`, with `\`, `*`,
  `?` and `[` escaped and trailing spaces escaped, only for a path that is currently
  untracked (otherwise ignoring it would do nothing). It is append-only, adding a
  newline first when the file lacks one, and goes through a `cap-std` directory handle,
  so a `.gitignore` symlink cannot lead outside the worktree. Names containing a line
  break are refused. It runs under the mutation lock. Status is read again for that
  path afterwards: a `.gitignore` in a subdirectory overrides the root one, so a line
  that has no effect is removed again and the request fails with `invalidRequest`,
  naming `git check-ignore -v` for the rule that wins, leaving the file byte-identical.
- `repository_open_path` and `repository_reveal_path` take a repository-relative path,
  validate it like a write, canonicalize it and require it to stay inside the worktree
  once symlinks are resolved (`invalidPath` otherwise, `notFound` when it is missing).
  Open passes a file to the operating system's default application, so it refuses
  (`openRefused`) anything that is not a regular file, any file with an execute bit on
  Unix, and extensions that are programs or launchers (`app`, `bat`, `cmd`, `command`,
  `exe`, `jar`, `lnk`, `msi`, `ps1`, `scr`, `sh`, `vbs` and similar). Reveal selects the
  file in Finder (`open -R`), in Explorer (`/select,`), or through the Linux desktop file
  manager (`org.freedesktop.FileManager1.ShowItems` via `gdbus`, with the path sent as a
  percent-encoded `file://` URI), and opens the containing folder when no file manager
  answers or `gdbus` is unavailable. They take no mutation lock. All three commands in this and the
  previous bullet return `unsupported` for repositories inside WSL.
- Commit runs `git commit --quiet --file=-`: the staged index only, never `-a`.
  The message must contain non-whitespace, be under 64 KiB and contain no NUL;
  Git's configured `commit.cleanup` then applies as usual. With nothing staged the
  commit is refused as `nothingStaged` before Git runs (compared against HEAD, or
  against the computed empty tree on an unborn branch, without writing objects).
  An unborn branch is confirmed with `symbolic-ref`: `rev-parse --verify --quiet`
  exits 1 for a detached HEAD at a missing object exactly as it does for an unborn
  branch, and committing a root commit on top of a broken HEAD would be wrong, so
  that case is reported as `unresolvedHead`. The returned `oid` is HEAD read back
   after the command, so it is accurate even if a post-commit hook moved HEAD
   again. If Git fails but HEAD moved anyway, or if HEAD cannot be confirmed, the
   result is `mutationUnverified` rather than a plain failure.
  Optional `expectedIndexFingerprint` is the status `indexFingerprint` the user
  reviewed: it hashes HEAD, its symbolic ref and `(path, index mode, index object)`
  for every path whose index entry differs from HEAD (from porcelain v2, with a
  staged rename's source as a removal). A mismatch under the mutation lock returns
  `staleOperation` before Git runs; restaged content under unchanged status letters
  and a branch switch at the same OID both count. The check is not atomic with Git's
  own index lock, and hooks may restage, so afterwards the commit's `diff-tree`
  against its parent (or the empty tree) and the ref read again are hashed the same
  way; a difference is `mutationUnverified` naming the new commit. It needs no
  complete untracked scan. The desktop composer sends it; the one-shot CLI `commit`
  and the terminal client (which pins the full staged entries itself) do not.
- Amend runs `git commit --quiet --amend --file=-` by default: the message is
  rewritten and the current staged index is folded into the new commit, never
  unstaged content. It requires an existing HEAD and revalidates the expected HEAD OID,
  symbolic ref, and status fingerprint under the common-directory mutation lock
  immediately before Git runs. A mismatch already visible then returns
  `staleOperation`; the check is not an atomic compare-and-swap against external Git
  before the commit subprocess acquires Git's own locks. Hooks, signing, cleanup,
  message limits, uncertain outcomes, and the no-retry rule are the same as for a
  new commit. Two optional booleans, both defaulting to `false` and fully independent
  (the existing composer sends neither and keeps exactly these semantics):
  - `messageOnly` adds `--only` with no paths:
    `git commit --quiet --amend --only --file=-`. Git ignores the index, so the new
    commit keeps the old tree and parents (root and merge commits included), and
    staged, partially staged and working-tree changes are all left exactly as they
    were. Hooks and signing still run.
  - `requireUnpushed` refuses with `pushedCommit` when a known remote-tracking ref
    contains the HEAD being amended. The check (`for-each-ref --contains … refs/remotes`)
    runs under the same mutation lock after the stale checks and before Git runs; a
    failed query is an error, not permission. It reads local refs only, which are not
    proof about the remote, so the message says to fetch.
  The inline message editor sends both `true`.
- Writes get a 120-second execution budget of their own instead of the read
  request budget. Authenticated, operation-token-scoped askpass/editor bridge waits
  do not consume execution time. Overlapping scoped waits count once, and
  prior-command/pre-launch waits grant no execution credit. Each prompt still
  expires after 90 seconds; prompt-enabled commands have a hard 30-minute overall ceiling. Unbridged helper,
  signing and hook waits still consume execution time. Scope cancellation terminates
  the process tree; Gitty never claims or manually removes an abandoned index.lock. Checks
  around them get 30 seconds. A write that is abandoned — timeout, output limit,
  or a lost process — returns `mutationUnverified`, whose message says the
  repository may already have changed and to refresh and check before retrying.
  **The backend never retries a mutation**, and the frontend is expected to
  reconcile from `repository_state`/`repository_status` after every outcome.
- Error codes for writes: `invalidHandle`, `invalidRequest`, `invalidPath`,
  `tooManyPaths`, `bareRepository`, `operationInProgress`, `indexLocked`,
  `unresolvedConflict`, `unresolvedHead`, `nothingStaged`, `upstreamNameDiffers` (a push with no
  chosen destination whose upstream has a different branch name), `pushedCommit` (amend with
  `requireUnpushed` found a containing remote-tracking ref), `staleOperation` (discard review
  out of date), `openRefused`, `notFound`, `unsupported`, `openExternal`, `git` (Git exited
  non-zero: hook rejection, missing identity, signing failure, ignored or
  unmatched paths), `mutationUnverified`, plus the shared `unsupportedEncoding`,
  `inputLimit`, `worker` and process codes.
- Mutations do not invalidate history generations themselves; committing changes
  refs, so the existing state fingerprint already forces the frontend to start a
  new walk.
- Every Git write run through `Repository::write` or `write_commit` (stage,
  unstage, commit, hunks, fetch, pull, push, graph operations) emits a
  `git_command` event after it finishes: `{command, stdin, success, code, millis}`.
  `command` is `git` plus the arguments without `-c` configuration overrides, so
  credential-helper and askpass wiring never reaches the activity log. `stdin` is
  the UTF-8 text fed to Git (NUL-separated pathspecs become lines, commit and
  merge messages are verbatim) or `null`; `git apply` patches are file content
  and are never reported. The environment is not included. Reads and clone are
  not reported.

## Repository cloning

Cloning is workspace-owned because no repository session exists yet. Its IPC
contract is:

- `repository_clone({operationId, request, onProgress}) -> RepositoryLocation`
- `repository_cancel_clone({operationId}) -> void`
- `repository_pick_clone_parent() -> string | null`

`request` contains a source, a native/WSL parent location, one new directory
name, and an optional `accountId`. Omitted/null `accountId` retains ordinary Git
authentication. `onProgress` is a bounded Tauri channel. At most four clones run at once;
operation IDs are UUIDs, and closing the main window cancels registered clones.

- Clone runs installed Git without a shell, outside repository context, with a
  30-minute deadline. It performs a full, non-bare clone of the remote's default
  branch and passes `--no-recurse-submodules`; no partial filter is used. Local
  sources retain Git's local clone behavior but use `--no-hardlinks`, so object
  files are copied rather than sharing inodes with the source.
- For URL clones without `accountId`, credential helpers, system/global Git
  configuration, SSH agent/configuration, and configured filters remain available.
  Native clones use per-operation Gitty askpass prompts and helper browser sign-in;
  WSL clone retains its distribution helper behavior without the native askpass bridge.
  Recursive submodules and external transport helpers are disabled.
  HTTP(S) URLs containing credentials
   are rejected; clone URLs never retain credentials.
- With `accountId`, Rust retrieves/refreshes the selected account's stored token
  and requires a matching cloud-provider HTTPS URL and native destination. GitHub
  and GitLab.com use Basic token authentication, Azure DevOps OAuth uses Bearer,
  and Azure PATs use Basic. Authorization is URL-scoped in process-local
  `GIT_CONFIG_COUNT` entries; configured headers are reset before adding the selected
  header. Secrets never enter argv, remote URLs, repository config, or frontend IPC.
  Credential helpers and interactive prompts are disabled for this operation, so
  another cached account cannot silently replace the selected identity. Redirects
  are refused, and raw/encoded tokens are redacted from progress and errors. WSL,
  SSH, self-hosted servers, host aliases, and Bitbucket are unsupported for this
  selected-account clone path; URL clones retain their existing transports.
- The destination must not exist. Git clones into an operation-owned hidden sibling
  and publishes it with a no-replace rename only after success. A filesystem
  that cannot do a no-replace rename (EINVAL, ENOTSUP or ENOSYS, as on some
  network or FUSE mounts) gets a plain rename after an absence check, so a
  finished clone is never deleted for that reason. A failed clone, a timeout, and a
  cancellation accepted before publication remove only that owned temporary directory;
  a publication failure after a successful clone keeps the finished copy and names its
  path in the error, since the download itself succeeded. An existing or concurrently
  created destination is never overwritten or deleted.
- Progress records and total progress output are bounded and updates are throttled.
  Cancellation and publication use one atomic lifecycle transition: cancellation
  accepted before publication prevents the destination rename and cleans the owned
  temporary directory; after publication begins, cancellation is rejected and the
  clone reports its actual completion result. Native cancellation terminates the
   process group and reaps the child; abnormal pipe-reader cleanup is bounded even
   if an escaped descendant retains output pipes. Windows uses a kill-on-close
  Job Object for the `wsl.exe` launcher, but cannot guarantee every Linux descendant
  is terminated; Gitty never terminates an entire WSL distribution.

## Remote tracking and authentication

Connected cloud-provider accounts are managed through `list_provider_accounts`,
`provider_connect_token`, `provider_oauth_start`, `provider_oauth_poll`,
`provider_oauth_cancel`, and `provider_disconnect`. The account metadata file
in app data contains provider, username, an opaque ID and an OAuth flag; access/refresh tokens
are stored in the OS credential store under that ID. GitHub, GitLab and
Bitbucket tokens are checked against the provider's user endpoint on connect.
Azure DevOps PATs are checked when used against an organization. GitHub/GitLab.com
and Microsoft Entra work/school accounts support public-client device authorization.
GitHub, GitLab.com and Microsoft Entra use publisher app-registration client IDs
embedded in the build. These IDs are public-client identifiers, not secrets. Only request IDs, user codes, approved
verification URLs and timing information cross IPC. Device codes stay in Rust;
tokens are saved only after account verification and refresh before API use. The
refresh runs without the account lock, so one account's slow provider call does not
block account listing or another account's request. Disconnect saves the metadata
list before deleting the credential, so a failed write leaves a usable pair instead
of a listed account that nothing can authenticate and `connect` refuses to replace.

Provider accounts authorize provider APIs and explicitly selected native HTTPS
clones. They do not change authentication for later fetch/pull/push operations.
URL clones without an account and native HTTPS fetch/pull/push append bundled Git Credential Manager as a fallback
after existing helpers, unless GCM is already configured or helpers are explicitly
disabled. Gitty does not modify global Git configuration, and those ordinary Git
operations do not inject connected-account tokens. Tokens never appear in Git arguments, remote URLs
or browser preferences. WSL keeps its own distribution credential handling.

Repository discovery uses these handle-less commands:

- `provider_organizations({accountId}) -> string[]`: Azure DevOps profile lookup,
  then accounts accessible to that profile. Discovery permission failures are
  surfaced; the UI also allows explicit organization-name entry (useful for PATs).
- `provider_repositories({accountId, organization?: string | null, cursor?: string | null}) -> {repositories, nextCursor}`.
  A repository has `{id, name, namespace, cloneUrl, private, project: string | null}`.
  GitHub lists user repositories with owner/collaborator/organization affiliation;
  GitLab lists membership projects, including group namespaces. Both request 50
  entries per page and expose numeric cursors derived from provider next-page
  headers; returned pagination URLs are never followed. Azure requires an
  organization name and uses the unpaged organization repository endpoint, with
  projects derived from returned repository metadata. Azure organization lookup
  requires a non-nil profile UUID. The [Microsoft list example](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/repositories/list?view=azure-devops-rest-7.1)
  supplies both full and short clone URLs. Both Azure lists reject error envelopes
  and mismatched supplied counts before filtering. Disabled repositories are
  omitted; a supplied `isDisabled` must be boolean.
  GitHub, GitLab.com, and Azure DevOps Services are supported; Bitbucket/self-hosted
  discovery is refused. Requests reuse the bounded, timeout-limited, no-redirect
  provider HTTP client and OS credential store/refresh handling.

The Clone screen filters loaded repository names/namespaces locally and exposes
load-more pagination. Azure projects filter the loaded organization list. Changing
accounts/organizations clears selection and ignores old requests. Browser demo
mode has no connected accounts and does not simulate authenticated discovery or cloning.

`provider_pull_requests` and
`provider_create_pull_request` call bounded, host-specific HTTPS provider APIs
for a selected connected account. PR creation is explicit and does not push.
The repository is derived from the remote's push URL, which may be
`https://<host>/…`, scp-like `[user@]host:path` (no scheme) or
`ssh://[user@]host[:22]/path`, where `host` must equal the provider's host exactly
(`github.com`, `gitlab.com`, `bitbucket.org`; Azure DevOps SSH uses
`ssh.dev.azure.com` with the `v3/{org}/{project}/{repo}` layout, mapped to
`{org}/{project}/_git/{repo}`). Azure HTTPS remotes may carry the organization
as the user name, as Azure's Clone button hands them out
(`https://{org}@dev.azure.com/{org}/…`); any other user name, or a password, is
rejected. For Azure's HTTPS `org/_git/repo` shorthand, the project name
is the repository name. The API URL includes both, while browser links keep
the short form. Azure project and repository names with spaces arrive as `%20` and stay
encoded in the API address; encoded separators, dots, controls and malformed
escapes are rejected. A `.git` suffix is stripped and the result is the same
repository the HTTPS form yields. Other SSH ports, host aliases from SSH
configuration (for example `github-work`), self-hosted servers, SSH passwords,
queries/fragments and extra path segments are rejected with `invalidRemote`
("Only HTTPS or SSH remotes for <host> are supported…"). Tokens are only ever sent to
the provider's HTTPS API, never to the remote host named in an SSH URL.
`provider_pull_requests` requests one page of 50 open requests and returns
`{ requests: ProviderPullRequest[], truncated: boolean }` (camelCase). The list
envelope is provider-specific: GitHub/GitLab return a top-level array, Azure
DevOps `{"value":[…],"count":N}`, Bitbucket `{"values":[…],"next":"…"}`.
`truncated` is also per provider: GitHub is true when the `Link` header has
`rel="next"`, GitLab when `x-next-page` is non-empty (both fall back to "the page
holds 50 entries" if headers are unavailable); Azure DevOps when `count` or the
`value` length reaches 50 (`$top=50`; no continuation header is consulted, so an
exactly-full final page is reported truncated); Bitbucket when the envelope has a
`next` link. Later pages are not fetched.

- The native pane schedules a fetch of the selected/configured remote about every
  five minutes while active and visible. The backend's `backgroundFetch` action
  uses an explicit `+refs/heads/*:refs/remotes/<remote>/*` refspec and no pruning;
  it never moves local heads, checks out, merges, or rebases. All fetches (including
  pull's) keep Git's default tag auto-follow: tags that point into fetched history
  and do not exist locally are created; an existing local tag is never changed and
  no tag is pruned. A `remote.<name>.tagOpt` of `--tags` makes Git fetch every tag
  instead, and a clashing local tag then fails the fetch.
  Fetches use `--no-write-fetch-head`, including explicit fetch and pull. Pull
  fetches its selected branch to both its normal tracking ref and a random private
  `refs/gitty/pull/<UUID>` ref, resolves that exact ref once, then integrates the OID.
   Background/external updates to FETCH_HEAD or tracking refs cannot redirect it.
   After fetch and before integration, pull rechecks the original HEAD OID and
   symbolic branch, writable operation state and conflicts. A changed HEAD/branch
   returns `staleOperation` without integration; external Git can still race after preflight.
  Private pull refs are excluded from graph tips and operation all-ref fingerprints.
  Post-integration cleanup deletes only the expected OID; cleanup failure is a
  warning on successful integration, never an invitation to repeat it. Interrupted
  fetches can leave hidden retention refs requiring manual inspection/cleanup.
  Explicit fetch and pull's fetch phase likewise allow non-fast-forward updates
  only to remote-tracking refs so they follow rewritten remote history; pull's
  selected integration mode and push's no-force safeguards remain unchanged.
  Remote actions select the branch/remotes without the display-only ahead/behind
  walk; fetch does not read branch merge configuration. Existing conflict, lock,
  operation and target validation still applies.
  Background fetch intentionally bypasses `Service::mutate` (no Gitty mutation
  lock and no read-deadline wrapper): it only moves `refs/remotes/*` and creates
  missing tags, relies on
  Git's own ref locks, and must not block local writes behind a slow network.
  Explicit fetch/pull/push still take the mutation lock, and the caller refreshes
  after any action result, including failure.
- `repository_sync_info({handle, branch?})` reads the same offline metadata for
  an optional existing local `branch` without checking it out; omitting it keeps
  the checked-out branch. The explicit target must pass the normal branch-name
  checks, and counts compare that branch (not HEAD) against its configured
  upstream. `RemoteAction::Push` accepts optional `source`: it defaults to the
  checked-out branch, must resolve as `refs/heads/<source>`, and drives upstream
  configuration and `--set-upstream`. The write remains one explicit
  `<source>:<destination>` refspec with `--no-force`, mirror and single-push-URL
  checks. The branch menu only offers a non-current push after an offline read
  shows the same-name `origin/<branch>` upstream and local commits ahead; it then
  pins both source and destination. No checkout or current-branch push occurs.
  With no chosen `branch` (destination), a push uses the upstream's branch name
  only when it equals the source's own name. A branch that tracks a differently
  named upstream (`feature` tracking `origin/main`) returns `upstreamNameDiffers`
  and pushes nothing; Publish names the destination explicitly. Git's
  `push.default=simple` refuses the same push.
- Branch and tag pushes (including tag deletion) return `pushRejected` for
  an explicit rejected status on the destination. A lost reply, remote
  failure or otherwise indeterminate delivery returns `mutationUnverified`.
  The caller must not replay the push automatically. The single non-mirror
  push destination is rechecked after credential setup, including after any
  dry-run probes. Before a real push after probing, Gitty rechecks native
  session identity and the source branch tip, if applicable. Empty,
  multiline and CR-containing push URLs are refused.
  Success requires a matching Git `To` header (allowing Git's userinfo
  redaction) and a positive porcelain status for the requested destination.
  Inspect the exact ref
  with `git ls-remote --refs` at the original push endpoint, which may differ
  from the fetch endpoint. A local tracking ref does not settle the outcome.
- The TUI's separate reviewed sync path compares the local branch, upstream
  and resolved URL as applicable under the mutation lock. It only integrates
  fast-forwards. A push error without an exact ref rejection is unverified;
  the TUI may query that exact ref at the reviewed push URL without changing
  local refs. That lookup describes the server's current state, not whether
  a previous push landed. These reviews are not new IPC or stdio methods.
- Connected accounts are a sign-in fallback for desktop native pushes
  (`repository_remote_action` push, publish, `pushTag`, `deleteRemoteTag`, and
  origin deletion in `repository_delete_branch(es)`) to a single canonical
  HTTPS push URL on GitHub.com, GitLab.com or `dev.azure.com` (an Azure
  `org@` user name is dropped for the header scope). When a connected account
  of that provider exists, a `push --dry-run --no-verify` first tries normal
  Git authentication without prompts, omitting `--set-upstream`. Only when
  this probe fails with an authentication error and no porcelain ref status
  is each account tried with `push --dry-run --no-verify`, a GitHub account
  whose cached no-reply address matches the effective `user.email` first;
  tokens are read one account at a time. The first account that reaches ref
  negotiation (the provider requires write access for it) performs the real
  push, and the action output ends with
  `Signed in with connected account <name> (<Provider>).`. When none does, or
  account metadata cannot be read, the one real push uses normal
  interactive authentication, and its output or error ends with one
  `Connected account <name> (<Provider>) couldn't push here: <reason>.` line
  per tried account. The reason is classified from the dry run's stderr
  (organization app restrictions, SSO authorization, expired sign-in, no write
  access, unreachable); the raw stderr is never shown. Dry-run probes force
  `LC_ALL=C` so these English diagnostics do not depend on the user's locale. Origin branch deletion
  uses the same fallback but does not report these notes. Fetch and pull never use accounts; WSL, SSH and
  TUI/stdio pushes never do either.
  `provider_github_commit_profiles` resolves and caches GitHub no-reply addresses
  using the authenticated account's numeric ID and login, and the display name
  when Git accepts it as an identity (otherwise the login). The desktop calls it
  only from the commit-profile editor, when the off-by-default
  `githubNoReplyProfiles` preference is on, to fill in an ordinary saved profile.
  The token is supplied as a URL-scoped header in Git's process config,
  with TLS verification enabled, redirects and credential fallback disabled.
  Local hooks still run and inherit Git's process environment; use connected
  credentials in repositories whose local hooks you trust. The provider
  authorizes the push independently of the commit author and committer.
- Background fetch remains noninteractive (`credential.interactive=false` plus
  `GCM_INTERACTIVE=false`) and can use existing credentials and SSH agents.
  Explicit clone/fetch/pull/push (and origin branch deletion) allow helper
  sign-in. Native operations can use a local askpass bridge when those cannot
  supply credentials; each operation holds its own scoped token (an
  `AskpassGuard`), so its pending prompts are cancelled when it ends. The
  There is no app-lifetime token: only scoped operation tokens authenticate a
  prompt. The `git_askpass_prompt` event payload is
  `{requestId, prompt, context}` where `context` is `{repository, operation}`
  (strings, single-line, at most 200 characters; for example `gitty` / `fetch origin`,
  `push origin`, `delete origin/<branch>`, or the clone destination / `clone`) supplied
  by the app when the operation's scoped token is created
  (`AskpassRegistry::start_operation_with`), or `null` for a token without a label.
  `prompt` is Git's own text and can be influenced by hooks or remotes, so the dialog
  renders `context` separately as provenance. Gitty keeps answers in memory only. A cancelled or expired prompt fails the helper,
   and a prompt has a 90-second response deadline separate from the execution budget.
  On Windows, explicit WSL fetch/pull/push/branch deletion can use a per-operation scoped askpass
  bridge when `wslpath` translates the Gitty executable for Windows interop.
  If translation fails (or no askpass registry is available), the helper-UI
  fallback sets `credential.interactive=true`, so a credential helper with its
  own sign-in window (typically Windows Git Credential Manager reached through
  WSL interop) can re-authenticate. Terminal prompts remain disabled. The WSL
  bridge inherits SSH `BatchMode=yes` even though it sets `SSH_ASKPASS`;
  interactive SSH passphrase support is not established. Without the bridge,
  askpass remains disabled. Background fetch remains fully noninteractive. Failed
  explicit actions include conditional authentication guidance, not a diagnosis
  that every WSL network failure is a credential problem. No user credential is
  embedded in a Git argument;
  ad-hoc prompt answers are not retained, while connected account tokens remain
  in the OS credential store until disconnected.
- The askpass and editor loopback bridges bound unauthenticated input: the token
  line is at most 256 bytes and the prompt line 4 KiB (editor frames keep their
  128-byte token / 4096-byte path limits), the request must complete within an
  absolute 10-second handshake deadline (the 90-second prompt wait is separate),
  writes time out after 5 seconds, and at most 16 connections per bridge are
  served at once; extra connections are dropped unread. See `src/bridge.rs`.
- The helper scripts (`gitty-askpass-<uuid>`, `gitty-editor-<uuid>`) are removed
  on window close, and stale ones older than seven days are cleaned from the temp
  directory at startup (exact-name regular files only; symlinks and directories
  are never touched). That sweep cannot tell a dead process's script from a live
  one's (a second Gitty started from the command line, a temp-folder cleaner), so
  each use of a script first recreates it if it is missing. Scripts are written
  under a random name and renamed into place, so Git never runs a half-written one.
- Origin branch deletion uses the same explicit network, credential-helper,
  native/WSL askpass, activity-log, and write-deadline infrastructure as push.
- The frontend auto-fetches only the focused tab of a visible window: when a
  repository opens, when its tab or the window regains focus, and on a 30-second
  check, at most once per five minutes. Explicit fetch and pull reset that clock.
  Background fetch failures appear as a toolbar fetch status, not an error banner.
- `RemoteAction::Pull` accepts optional `target`, a local branch other than the
  checked-out one (the checked-out branch returns `invalidRequest`). One fetch then
  updates `refs/remotes/<remote>/<branch>` (forced, as for any pull) and the target
  branch with an unforced `refs/heads/<branch>:refs/heads/<target>` refspec, so Git
  itself refuses non-fast-forwards and branches checked out in any worktree. HEAD, the
  index and working files are never touched, no private pull ref is used, and
  `pullMode` is ignored. An unchanged target adds an `Already up to date.` line to the
  output. The branch menu sends `remote: "origin"`, `branch` and `target` as the same
  name and only for a local branch with a same-named origin counterpart.
- Pull (`RemoteAction::Pull`) no longer requires an entirely clean worktree.
  Fast-forward and merge pulls preserve existing working changes whenever Git can
  safely carry them, while `--no-overwrite-ignore` and Git's untracked collision
  checks protect untracked and ignored files from being overwritten. If incoming
  changes conflict with uncommitted local work, Git refuses the integration with
  its path-specific explanation. Rebase pulls (`PullMode::Rebase`) refuse tracked
  staged or unstaged changes (`dirtyWorktree`), while allowing untracked files
  provided they do not collide with incoming commits (`protect_untracked`).
  No automatic stashing is performed. Callers refresh repository state on every
  outcome, and conflicts between local commits and incoming commits leave the
  operation in progress for existing conflict controls.

## Graph operations and full conflict editor

The exact additional IPC contract is `src/model/operations.ts`. All nine commands
are registered as application commands (no broad filesystem or opener plugin
capability is exposed):

- `repository_operation_state({handle}) -> OperationState`
- `repository_branch_relation({handle, first, second}) -> [firstOnly, secondOnly]`
- `repository_run_operation({handle, request}) -> OperationResult`
- `repository_conflict_file({handle, path}) -> ConflictFile`
- `repository_resolve_conflict({handle, path, fingerprint, resolution}) -> void`
- `repository_remotes({handle}) -> RemoteInfo[]`
- `repository_delete_branch({handle, request}) -> BranchDeleteResult`
- `repository_delete_branches({handle, request}) -> BranchBatchDeleteResult`
- `open_external_url({url}) -> void`
- `editor_reply({requestId, content}) -> void`

Rust serde names, nullability and tagged unions match that contract. `currentUpstream` is the remote-qualified short
name, such as `origin/main`. The singular fetch/push URL fields report Git's
effective first URL; all locally known remote branches are included, except the
remote's symbolic `HEAD` alias. These reads do not fetch or contact remotes.

### Branch deletion

`repository_delete_branch` takes a strict camelCase request: `branch` is the
short local branch name; `expectedHead` and `expectedHeadRef` pin the checked-out
state; optional `expectedLocalOid`, `expectedOriginOid` and `expectedPushUrl`
pin each selected target; `deleteLocal`, `deleteOrigin` and `forceLocal` select
the requested work. Only an exact same-name `origin` branch is offered for
remote deletion; other remote refs and `origin/HEAD` are not deletion targets.
The operation runs under the common-directory mutation lock, revalidates HEAD,
refs, push URL, writable/operation/conflict state and worktree protection, while
allowing unrelated staged or dirty files. The checked-out local branch cannot be
deleted; a branch checked out in another worktree is protected.

Before the first write, every selected target OID, the effective single origin
push URL, and mirror/remote configuration are revalidated under the mutation
lock. Local deletion is then attempted first with `git branch -d -- <name>`.
A second request may use `-D` only after that command fails, the target still
matches, Git's upstream-if-resolves-otherwise-HEAD ancestry rule says it is not
merged, and ref-lock/worktree checks find no competing cause. No localized
stderr text is used to classify the failure; ambiguous checks fail closed. If
local deletion fails or is unverified, origin deletion is not attempted. Origin
preflight is repeated immediately before transport. Origin deletion requires
exactly one push URL and uses one
literal `:<refs/heads/name>` refspec with
`--force-with-lease=refs/heads/name:<expectedOid>`; mirror remotes are refused.
On confirmed remote success the matching local `refs/remotes/origin/<name>` is
removed only if it still has the expected OID; cleanup failure is reported as a
note without undoing remote success. Outcomes preserve per-target `deleted`,
`failed`, `unverified` and `notAttempted` states plus structured errors/notes.
No deletion is rolled back or automatically retried. Timeouts/capture failures
remain unverified and require refresh/review.

### Batch branch deletion

`repository_delete_branches` deletes up to 500 branches (sidebar folders) under
one mutation lock. The strict camelCase request has `branches` (each `branch`
plus optional `expectedLocalOid`/`expectedOriginOid`), shared `expectedHead`,
`expectedHeadRef`, `expectedPushUrl`, `deleteLocal`, `deleteOrigin`, and
`forceLocal`, a list of names from `branches` confirmed for forced local
deletion. Duplicate names, invalid names, missing OIDs for selected targets, or
force names outside the request are rejected. The single-branch shared preflight
(writable, non-bare, no conflicts or operation, pinned HEAD) and, when origin is
selected, the exact single push URL and non-mirror check run once; failure
returns an error before any write.

Afterwards each branch is independent: a changed local OID, the checked-out
branch, a branch checked out in a worktree, or a changed origin tracking OID
refuses only that branch (origin preflight failure leaves its local target
`notAttempted`). Local deletion uses the same safe `-d` then guarded `-D` helper
as single deletion; `-D` is used only for names in `forceLocal`. Origin is never
attempted for a branch whose local outcome is not `deleted`. Remaining origin
targets are rechecked, then deleted in one non-atomic `git push --porcelain`
with one `--force-with-lease=refs/heads/<name>:<oid>` and `:refs/heads/<name>`
per branch. Each branch's origin status comes from its porcelain line (`-`
deleted, `!` with an explicit rejection refused). Missing confirmation on a
failed push or a remote failure leaves that branch unverified. Tracking-ref
cleanup follows the single-branch rule. Ambiguous, duplicate or incomplete
sets of status rows cannot authorize cleanup. Older Git may omit `Done`
on failure; the full set and a failure row are required then. The result is
`{branches: [{branch, local, origin}]}` using the single-branch target outcome
shape. Nothing is rolled back or retried automatically.

### Tag push and deletion

`RemoteAction::PushTag` and `RemoteAction::DeleteRemoteTag` take a named
`remote`, a short `tag` name and `expectedOid`, the commit the local tag peels
to. Under the mutation lock the tag name is validated, the tag must still peel
to `expectedOid` (`staleOperation` otherwise), and the remote must be a
non-mirror with one push URL. Push uses `SAFE_PUSH` with the single refspec
`<validated unpeeled object ID>:refs/tags/<tag>`; the object is pinned across
credential probes and `--no-force` refuses replacing a different
remote tag. Delete pushes `:refs/tags/<tag>` with
`--force-with-lease=refs/tags/<tag>:<local tag object>`, so a missing or
different remote tag is kept. Both use push credentials and askpass like branch
push. `GitAction::DeleteTag {name, expectedOid}` is a reviewed graph operation
that deletes the local tag with `update-ref -d` against its resolved object;
it is allowed with working changes. The tag dialog deletes on origin first
(the lease needs the local tag). If local deletion then fails, it reports the
origin success and unticks origin so a retry deletes only the local tag.
Confirmed origin success also survives a failed refresh.
An unverified origin deletion blocks a second remote attempt in that dialog.
Explicitly untick origin for local-only deletion, or check origin and reopen
the dialog to review a new remote attempt.

### Operation safety and semantics

- The common-directory mutation lock also covers graph actions, branch deletion and conflict
  resolution. `expectedHead`, `expectedHeadRef` and `expectedOperation` are
  revalidated under that lock. The operation fingerprint includes all refs,
  status/content fingerprints, index stages, operation metadata and conflict
  working bytes. Changed expectations return `staleOperation` before writing.
  This serializes Gitty sessions, not external Git processes: Git's own locks
  remain authoritative and an external change can still race a subprocess.
- New actions require no in-progress operation. Branch creation and merges allow
  local changes that Git can safely preserve; other new actions require a clean
  worktree/index, including no untracked files (except the explicitly reviewed origin reset and carrying a branch switch,
  described below); tag creation is included although it does not touch the worktree,
  and its `dirtyWorktree` refusal says so ("Creating a tag requires a clean working
  tree in this version; commit or stash your changes first…") while other
  refused actions keep the generic commit-or-stash wording. Bare repositories are rejected. Gitty never forces,
  stashes without an explicit request, removes locks or automatically retries writes. Branch
  deletion is the narrow exception to the no-force rule: local `-D` follows a
  separately confirmed, positively classified `-d` failure; origin deletion
  uses an expected-OID force-with-lease on one explicit refspec.
- Branch creation resolves the start point to a commit; checkout is optional.
  Creation without checkout leaves local changes untouched; checkout carries
  staged/unstaged/untracked work when Git can preserve it, refusing overwrites.
  Switching accepts local branches and explicit `refs/remotes/origin/<branch>`
  refs (`switch --no-guess`). An origin ref switches to an existing same-named
  local branch without resetting it, or creates and checks out a local branch
  with `--track` when none exists. `origin/HEAD` is not a branch target. `switchBranch`
  with `carryChanges: true` skips the clean-worktree requirement: Git's plain
  switch carries staged/unstaged work, and `--merge` is used only when the target
  changes a tracked path that has local changes, so conflicts return as an
  `OperationResult` with `operation.conflicts` for the conflict editor (this can
  restage merged paths). Untracked/ignored obstructions are still refused by Git. Merges target the
  current local branch (or switch to an explicit local `destination` first) with
  explicit `--ff` or `--no-ff`, and `--no-edit`. `source` may be any resolvable
  revision, including a full remote-tracking ref such as
  `refs/remotes/origin/topic`; non-local `destination` refs are rejected with
   `invalidReference`. The source OID is resolved before switching. A nonzero switch
   aborts integration; a successful switch must confirm the destination symbolic
   HEAD and pinned tip. The effective destination's `branch.*.mergeOptions` is
   cleared per command so configured squash/no-commit cannot override review.
   Merging never moves a separate source ref. An optional merge `message` is
  validated before any destination switch: nonblank, at most 64 KiB of UTF-8,
  and no NUL. Native Git reads an operation-owned temporary file; WSL Git reads
  the message from stdin via `--file=/dev/stdin`. Absent messages retain
  Git's generated default. The merge dialog supplies an editable source/destination
  message and displays it during review. The dialog defaults `noFastForward` to
  `true`; users can uncheck **Always create a merge commit** to allow fast-forward.
  Fast-forward merges create no commit and
  ignore the message. Conflict-producing merges retain it in Git's `MERGE_MSG`
  for continuation, including after restarting the application; Git's cleanup,
  hooks and signing remain active.
  Git preserves unrelated local changes and refuses changes that would be
  overwritten or ordinary staged changes that would enter a true merge commit.
  Switch/merge refuse ignored-file overwrites. Rebase/cherry-pick preflight
  destination/replay trees, including queued continuation steps, for obstructing
   ignored or untracked files. These checks summarize untracked directories and
   refine only target paths/ancestors, including ignored files; unrelated siblings
   are allowed and exhausted deadlines/output budgets fail closed.
- Merge `stashChanges` is optional and defaults to `false`. Explicit opt-in saves
  staged, unstaged and untracked work with `stash push --include-untracked` under
  the same mutation lock as the merge. Reviewed state, message and targets are
  validated before saving; saved work is identified by its unique **Gitty merge
  work** label and pinned OID, not its reflog position. Any work not cleared by
  stash prevents the merge. Ignored files are not saved; the existing obstruction
  safeguards still apply. Targets and HEAD are rechecked after saving, and only
  the stash-induced expected operation fingerprint is replaced.
  A clean merge restores with `stash apply --index <oid>` and drops only that
  stash after success, re-resolving the selector. Conflicted merges retain it and
  return an optional `OperationResult.notice` with recovery instructions. Continue
  and Abort do not automatically reapply it: the caller recovers through Stashes
  after the operation finishes, including after application restart. Post-save
  merge errors include the saved-work identity and report `mergeWorkSaved` or
  `mutationUnverified`. Restoration/removal failures report `mergeWorkSaved`,
  explaining that the merge already completed and the stash must not be blindly
  reapplied. Final state is refreshed after all outcomes.
  Stash Apply/Pop accept optional `restoreIndex` (IPC default `false`); the stash
  dialog enables it by default and provides a checkbox to opt out.
- `resetToOrigin` accepts an explicit `branch: refs/remotes/origin/<name>` and
  `expectedOriginOid`. It requires an existing same-named local branch, a checked-out
  branch (not detached) with an existing HEAD, no operation and no unresolved
  conflicts. The ordinary
  expected HEAD/ref/operation fingerprint checks pin the reviewed refs, index and
  working content under the mutation lock; the origin ref must still equal the
  supplied OID. When that local branch is checked out it runs
  `git reset --hard --no-recurse-submodules <expectedOriginOid> --`, moving only the
  current local branch and restoring its index/tracked worktree (including removal
  of staged additions). When it is another branch it runs
  `git branch --force --no-track -- <name> <expectedOriginOid>`: only that ref moves,
  HEAD, index and working files are untouched, and Git refuses a branch checked out
  in a linked worktree. The checked-out path deliberately discards tracked work after UI
  confirmation. Untracked and ignored paths are retained; `protect_untracked`
  rejects target-tree obstructions before writing. No clean, fetch, push, tracking
  configuration change or recursive submodule reset is performed. Local origin
  refs are fetched evidence, not live server state. External Git can race the
  preflight as with other graph operations. Every outcome requires refresh and
  failed/uncertain writes must not be automatically retried.
- Rebase is noninteractive, uses the merge backend and disables autostash,
  autosquash and update-refs. A range containing merge commits is rejected with
  `mergeHistory` rather than silently flattening it. Detached merge/rebase
  requests are rejected. Ordered cherry-picks accept 1–100 concrete commits and
  validate the optional 1-based mainline against every merge commit first.
- `interactiveRebase` accepts an ancestor `onto` and a complete permutation of
  1–100 concrete, linear commits with `pick`, `drop`, `reword`, `squash`, or `fixup`.
  It rejects duplicates, missing commits, merge ranges, an all-drop plan, or a
  squash/fixup without an earlier retained commit. The reviewed fingerprint and
  HEAD are checked under the mutation lock. A per-mutation authenticated
  `GIT_SEQUENCE_EDITOR` bridge verifies Git's generated pick list matches every
  reviewed commit before rewriting the todo; it does not accept `exec` or
  user-supplied patch text. Native `GIT_EDITOR` prompts handle message edits.
  WSL interactive rebase creation remains unsupported.
- Tags never overwrite existing refs. A supplied message creates an annotated
  tag and honors signing configuration; no message creates a lightweight tag
  (explicit `--no-sign` avoids `tag.gpgSign` changing its type).
- Continue/skip/abort use Git's existing operation state, so application restart
  is not special. Merge cannot skip. Rebase/cherry-pick/revert can skip. Rebase
  progress reads Git's step/total; sequencer progress combines completed commits
  and its remaining todo. A stale `REBASE_HEAD` alone is not an active rebase.
  Apply-backend rebases, `git am`, bisect and unknown sequencers are explicitly
  unsupported. Supported rebase todo instructions are `pick`, `reword`, `squash`,
  and `fixup`. Directives including `exec`/`x`, `break`, `label`, `reset`, `merge`,
  `update-ref` and unknown instructions are rejected with `unsupportedOperation`;
  they must be continued in Git, but can still be aborted here.
  Rebase abort/skip conservatively refuses non-conflicted staged/unstaged changes
  it cannot distinguish from unrelated work, including some staged resolutions.
- Hook and signing settings remain active. Non-editor operations use constant
  editor overrides to stay noninteractive. For eligible native rebase continuation
  requiring message edits (`reword`, `squash`), an authenticated loopback TCP
  `GIT_EDITOR` bridge prompts the desktop app without exposing filesystem paths.
  Each concurrent rebase receives a distinct helper token and pending prompts
  are cancelled only for their own mutation. Message files are checked against
  their initial contents and replaced within a pinned parent directory, so a
  symlink swap cannot redirect an editor save outside the Git directory.
  Prompts have a 90-second response deadline. User cancellation, timeout, or
  tampered files on disk cause the helper to exit nonzero, safely interrupting the
  Git write without modifying the message. WSL Git cannot run native editor helpers;
  interactive rebase continuation on WSL repositories is refused with an explanation
  to finish in Git.
- A conflict-producing Git exit returns `OperationResult` with output, actual
  HEAD and refreshed operation state. Other Git failures return `{code,message}`.
  The frontend must refresh repository/status/operation state in `finally` on
  **every** mutation outcome, including errors. Timeout/capture failures are
  `mutationUnverified` and must not be blindly retried. Post-write reads do not
  inherit an already-expired read-request budget from a slow hook.

### Conflict data and writes

- The editor reads full stage 1/2/3 blobs by object ID, independently of the
  truncated diff viewer. Strict UTF-8 and NUL checks determine editability.
  Missing stages are `null`; binary/non-UTF-8 stage content is `null` with an
  explanation. Each blob/working result is limited to 16 MiB; oversize content
  returns an explicit error, never a truncated editable string.
- The opaque fingerprint covers stage modes/OIDs, actual working bytes/type,
  HEAD and relevant operation refs. Resolution re-reads it under the mutation
  lock. Changes are rejected before writing. Selecting a missing side fails
  with `missingStage`; deletion must be chosen explicitly.
- Text replaces the working bytes exactly (including CRLF and final-newline
  choice), then `git add` applies the repository's usual clean/EOL rules.
  Working stages the existing regular file. Delete removes only that regular
  file and stages its deletion. Ours/theirs write the selected blob's exact bytes
  and install its exact OID/mode with `update-index --index-info`; binary bytes
  are never decoded or filtered through a text representation. Side selection
  therefore uses repository blob line endings, not smudged worktree endings.
- Native editing uses capability-rooted directory handles (`cap-std`), validates
  every ancestor and rejects symlinks. Replacement writes are temporary files
  renamed within the pinned parent directory. WSL uses a fixed Python 3 program
  via `wsl.exe --exec python3 -c`, with JSON/binary stdin and `openat`-style pinned
  directory descriptors plus `O_NOFOLLOW`. **WSL conflict filesystem access
  requires Python 3**; Git operations otherwise use the existing WSL Git transport.
- Ordinary add/add and modify/delete conflicts work, as do independent regular
  file paths in rename conflicts. Git still determines rename relationships
  after staging. On Unix and WSL, symlink conflicts support exact stage-2/stage-3 blob/mode selection
  or deletion, installing the link without following its target; text editing and
  staging an existing symlink as the resolution are unavailable. When both
  submodule sides are gitlinks and the working path is a directory or absent,
  choosing one side installs its exact OID in the index without modifying the
  nested worktree; deletion and other submodule path layouts remain unsupported.
  Directory/file and other special-file conflicts, missing parent directories,
  and ambiguous path spellings receive explicit
  unsupported errors rather than unsafe editing. Conflict paths cannot traverse
  `.git`, `..`, symlink ancestors, Windows alternate streams or path separators.
- A Git staging/index failure after the working replacement can leave an edited
  but unresolved file. It returns `mutationUnverified` without rollback or retry; refresh
  and review before the next action. Ordinary stage/unstage/commit/amend still reject
  all in-progress operations and unmerged paths.

The external opener is invoked only by its explicit IPC command. URLs are parsed,
must use HTTPS with a host, and must not contain credentials, whitespace, control
characters or backslashes. `open` uses the platform opener with a separate URL
argument; there is no general-purpose shell command or URL-handler capability.

## Verification

`cargo fmt`, `cargo test`, and `cargo check` run on macOS. Tests create real Git
repositories and cover history mutation between pages, merges, shallow original
parents, unborn/bare/detached/linked repositories, rename and binary metadata,
untracked/staged/unstaged/conflicted changes, root comparisons, odd filenames,
message/author/hash/ref OR search with combined filters, protected global
`safe.directory` and system configuration, a 100,005-commit history with only four
IDs cached after the first three-commit page, cursor replay after moving refs,
stream cancellation/reaping, driver suppression and unchanged index bytes/mtime, timeout and
output limits, persistence, and invalid handles/cursors. The non-UTF-8 filename
integration test is Linux-only (APFS rejects those filenames).

SSH transport tests (`crates/gitty-core/src/ssh_tests.rs`, Unix only) replace the `ssh` client
with a shell double that consumes the options, joins the remaining remote arguments
with spaces as OpenSSH does, and runs the result through a real shell, so quoting
regressions at either layer fail. They cover open/state/status/history/diff, staging, commit and amend, a merge
conflict resolved through the remote Python helper, fetch and push against a local bare
remote, the refusal codes, destination/path validation, `ssh_test`, and the argv shape
that keeps the remote script a single argument, including spaces, apostrophes, shell
syntax, newlines and stdin through that join. Unit tests cover the hashed, length-bounded
control path, and `ssh -G` proves OpenSSH accepts the quoted `ControlPath` value without
connecting. They do not exercise authentication,
host keys, a real network or a Windows client; `ssh_test` against a real host is the
manual check, and its result is platform-scoped evidence rather than general coverage.

Write tests also use real repositories: staging, unstaging and the initial commit
on an unborn branch with spaces, tabs, Unicode, a leading dash and pathspec
metacharacters in file names; rejected empty requests and escaping paths; a
partially staged file committing only its index content while the working tree
keeps its newer content; unstaging a partially staged file, a staged deletion and
a rename; committing a rename as one `R` entry; refusal on bare repositories, on
a conflicted merge (with `MERGE_HEAD` left untouched), on a directory-shaped
rebase state, and on a conflicted `stash pop` that has no operation state at all;
detection of a conflicted cherry-pick in a `--ref-format=reftable` repository
(skipped automatically if Git has no reftable backend); a held `index.lock` that
is respected and left on disk; an empty identity and a failing `gpg.program`
reported without moving HEAD; a rejecting `pre-commit` hook whose output reaches
the caller with the index and working tree preserved; eight concurrent stages
from three sessions across a repository and its linked worktree, followed by a
commit in each; and a sleeping hook that proves a second session for the same
repository waits while an unrelated repository does not. A 400-path request and a
40 KiB message, both larger than a Windows command line, are staged, committed
and unstaged in single requests; a `pre-commit` hook that reads stdin receives
nothing while the message arrives intact; a directory selection covering a
conflict is refused while a sibling with a shared prefix is not; and a HEAD
detached at a missing object is reported as `unresolvedHead` instead of becoming
a second root commit. The unverified-outcome mapping for abandoned writes and the
non-empty NUL-separated pathspec payload are unit-tested rather than by a
120-second timeout. Hook tests are Unix-only.

Amend tests cover message-only and staged rewrites while preserving unstaged
content, stale HEAD/ref/status rejection under the mutation lock, hooks, and
signing failures. Clone tests use local bare remotes and cover an openable result,
default-branch/full-clone behavior, no recursive submodule initialization,
progress, cancellation, timeout/error cleanup, and preservation of existing and
concurrently created destinations.

Real WSL tests (`src/wsl_tests.rs`) run on Windows when `GITTY_WSL_TEST_DISTRO`
names a distribution with Git (`$env:GITTY_WSL_TEST_DISTRO="Ubuntu"; cargo test
wsl_tests`). They create temporary repositories under `/tmp` inside the
distribution and cover opening a path with spaces/Unicode/newlines, state, status and
untracked-content fingerprints, stage/commit, index-lock detection, background
fetch, pull and push against a local bare remote, reset review freshness and
untracked-work preservation, and report open/fetch/snapshot/reset timing.
Without the variable they return immediately. A test-only, per-thread process-launch
counter (`process::count_spawns`, propagated into `process::parallel` workers) lets
tests assert launch counts for search hydration, WSL open/fetch and the metadata scan.

Windows Job Objects and the graphical picker require platform/UI
integration testing; they are not exercised by the macOS unit test suite. Killing
the Windows WSL launcher cannot promise termination of every Linux descendant
inside the distribution. The app does not terminate an entire WSL distribution.
Under WSL, the Git-directory listing used for lock and operation detection runs
`find -maxdepth 1` in the distribution and therefore needs the same GNU `find`
the browser already requires; it is not covered by the macOS suite. Operation
metadata (the 29 files under the Git directory that feed the operation fingerprint)
is likewise determined with one shell-free
`find -L <git_dir> -mindepth 1 -maxdepth 2 ( -path <git_dir>/objects -o … ) -prune -o ! -type l -print0`
launch instead of a `test -e` per path. The pruned subtrees are `objects`, `refs`,
`logs`, `hooks`, `worktrees`, `lfs` and `modules`; none of the 29 metadata paths
(all at most two levels deep: `MERGE_HEAD` … `rebase-merge/*`, `rebase-apply/*`,
`sequencer/*`, `BISECT_LOG`) live there, and a unit test asserts that. `! -type l` drops
dangling symlinks (under `-L`, `-type l` matches only broken links), so they are
absent exactly as with `test -e`. Only files the scan lists are then read with
`cat` (ordinarily none), and a listed directory still fails at `cat` exactly as it did
after `test -e`. `find` exit status 1, which GNU `find` returns when an entry vanishes
between readdir and stat (concurrent Git lock files) or a subdirectory is unreadable,
is accepted when it printed a listing (the vanished entry is simply absent); empty
output with status 1, and every other status, return the same error as before. The
Git-directory listing for lock detection applies the same exit-1 rule. The
argv construction, the exit-status decision and the
output-parsing function are unit-tested on every platform, and
`wsl_operation_metadata_uses_one_existence_scan` asserts the launch count, but the
single-process scan **still requires Windows/WSL runtime validation** (it has never
been run against a real distribution). A file removed between the scan and its `cat`
surfaces as a Git error, where before the narrower `test`/`cat` window did the same. Graph
operations, regular-file conflict resolution, hunk staging, stashes, remote
operations, amend, and cloning are described above. Line staging and a scoped
WSL askpass bridge have local tests; Windows/WSL runtime checks remain open.
One signing test, `operations_unsupported_state_bare_and_signing_errors`, depends on the machine's global Git configuration: a global `gpg.format =` with an empty value makes Git abort while reading configuration, which no repository-local setting can override, so run it with `GIT_CONFIG_GLOBAL=/dev/null` on such a machine.
