---
type: Engineering Invariant
title: Git mutation safeguards
description: Explicit write scope, stale-review checks, and reconciliation after uncertain outcomes.
status: draft
sources:
  - id: contract
    resource: ../../src-tauri/BACKEND.md
  - id: locking
    resource: ../../crates/gitty-core/src/repository.rs
  - id: terminal
    resource: ../../crates/gitty-core/src/terminal.rs
  - id: writes
    resource: ../../crates/gitty-core/src/mutate.rs
  - id: workflow
    resource: ../../src/model/workflow.ts
  - id: hunk-tests
    resource: ../../crates/gitty-core/src/hunk_tests.rs
  - id: workflow-tests
    resource: ../../src/model/workflow.test.ts
  - id: branch-delete
    resource: ../../crates/gitty-core/src/branch_delete.rs
  - id: branch-delete-ui
    resource: ../../src/model/branchDelete.ts
  - id: branch-folder-dialog
    resource: ../../src/components/BranchFolderDeleteDialog.tsx
  - id: operations
    resource: ../../crates/gitty-core/src/operations.rs
  - id: operation-tests
    resource: ../../crates/gitty-core/src/operation_tests.rs
  - id: operation-dialog
    resource: ../../src/components/OperationDialog.tsx
  - id: stashes
    resource: ../../crates/gitty-core/src/stash.rs
  - id: stash-dialog
    resource: ../../src/components/RemoteStashDialog.tsx
  - id: origin-reset-dialog
    resource: ../../src/components/OriginResetDialog.tsx
  - id: tag-delete-dialog
    resource: ../../src/components/TagDeleteDialog.tsx
  - id: graph-drops
    resource: ../../src/components/HistoryGraph.tsx
  - id: graph-drop-tests
    resource: ../../src/components/HistoryGraph.ui.test.tsx
  - id: remote-writes
    resource: ../../crates/gitty-core/src/remote.rs
  - id: remote-dto
    resource: ../../crates/gitty-core/src/remote_dto.rs
  - id: remote-tests
    resource: ../../crates/gitty-core/src/remote_tests.rs
  - id: remote-model
    resource: ../../src/model/remote.ts
  - id: branch-menu
    resource: ../../src/components/GraphContextMenu.tsx
  - id: merge-menu-tests
    resource: ../../src/components/GraphContextMenu.merge.test.tsx
  - id: operation-ui
    resource: ../../src/model/operationUi.ts
  - id: operation-smoke
    resource: ../../src/components/operations.smoke.mjs
  - id: branch-push-tests
    resource: ../../src/components/RepositoryPane.push.test.tsx
---

# Git mutation safeguards

File staging/unstaging takes explicit, validated, literal paths; an empty list
never means all changes. New commits consume the index, not unstaged content.
Ordinary writes reject unsupported operation/conflict states and respect Git's
locks, hooks, and signing. The common-directory mutation lock serializes Gitty
sessions, including linked worktrees. Native mutations additionally acquire an
OS-backed advisory lock in that common directory; another process holding it
causes `repositoryBusy` before the write runs. WSL/SSH retain process-local
coordination, and neither lock serializes external Git. The native guard
unlocks explicitly when the write ends, even if a concurrent fork briefly
holds a copy of its descriptor.[^writes][^locking]

Live native sessions record filesystem identities for the root, Git directory
and common directory at open. Ordinary writes check those IDs before creating
the advisory lock, then verify Git discovery and directory IDs under the lock.
Nested writes recheck the target. An unverifiable or changed target fails with
`staleOperation`: reopen and review again. This is a preflight, not a guarantee
against an external rename after verification. The IDs are session-local and
do not travel in a portable review.[^locking][^contract]

Background fetch checks the native target before remote selection and again
before the fetch. It does not hold the ordinary write lock across the network.
WSL and SSH do not use local filesystem IDs.[^remote-writes][^locking]

Explicit [history acceleration](history-acceleration.md) writes only object-store
commit-graph metadata, so it uses an independent common-directory job guard rather
than the ref/index/worktree mutation lock. Git's commit-graph lock protects external
writers. Its pane progress flag permits ordinary writes and tab closure; closing
the session/window cancels the local process tree.[^contract]

Freshness checks depend on the action: amend checks HEAD/ref/status, a desktop
commit checks the status `indexFingerprint` (HEAD, ref and staged modes/objects)
and then compares the commit it made with that review, reporting a difference as
`mutationUnverified`, discard checks reviewed status, hunk/line staging checks the
displayed diff, and graph
actions/conflict resolution check their own expectations. Do not turn UI
eligibility into write authority or assume every write has the same preflight.
See the [write contract](../../src-tauri/BACKEND.md#write-semantics) and
[graph/conflict contract](../../src-tauri/BACKEND.md#operation-safety-and-semantics)
for exact requirements.[^contract]

The terminal client adds in-process reviewed writes without changing desktop
or stdio contracts. Stage checks selected status, index entries, and content;
unstage checks selected index entries and its HEAD/ref reset base. Commit checks
the review's session, HEAD/ref and staged entries and reports a mismatch if hooks
change the committed tree. A selected TUI profile's name and email are pinned
in the review and apply only to that commit process, not Git config. Sync
rechecks reviewed local inputs and the configured endpoint; a
non-force push with an uncertain result requires an explicit lookup of the
destination at the push endpoint. That lookup only reports current state.
Its stash rechecks the reviewed changed-path set and HEAD (content is kept, not
discarded); pop uses the existing OID-pinned stash action.[^terminal][^remote-writes]

Branch and tag push failures distinguish an exact destination rejection from
unknown delivery. A lost reply can follow an applied update. Check that ref at
the push endpoint explicitly; never retry a real push automatically. A local
tracking ref cannot resolve this uncertainty.[^remote-writes][^remote-tests]

[^terminal]: `terminal_review_stage`, `terminal_stage`, and `terminal_commit`.

The TUI's stage/unstage-all validates every selected review before its single
index mutation. Hunk and line reviews pass the displayed diff fingerprint;
hunk discard reverses only that Git-generated hunk in the worktree, preserving
the index. File discard uses the complete reviewed status fingerprint, with
separate user confirmation for untracked deletion. Terminal amend also pins
the reviewed status, rechecks edit eligibility under the mutation lock, and
checks the resulting tree against the reviewed index. Merge commits are not
offered for terminal amend.

Terminal branch create, checkout and rename use the operation fingerprint,
HEAD and symbolic ref through `run_operation`. Rename uses non-forced `branch
-m`, refuses an existing destination and another worktree's branch, and keeps
index/worktree content. Deletion uses the engine's reviewed branch OIDs and
HEAD/ref; origin deletion also pins the push URL and lease. Stash-list
apply/pop/drop rechecks the complete operation fingerprint under the lock before
the OID-pinned `StashAction`; restoring staging is an explicit review choice.

Preserve working files and unrelated index entries when staging/unstaging hunks.
Discard deliberately destroys selected unstaged content; tracked files restore
from the index. Submodules are refused because parent fingerprints do not review
nested work, and restore explicitly disables submodule recursion. Message-only amend preserves the old tree; ordinary amend folds
in staged content. Remote-tracking refs are local evidence, not proof of the
remote's current state.[^contract][^hunk-tests]

The [path identity](../path-identity.md) and [discard recovery](../local-recovery.md)
designs describe future gates. Current writes still use validated UTF-8 paths;
there is no recovery journal or conditional filesystem transaction.

Commit details render independently of message-edit eligibility. The inspector
requests the separate verdict only for loaded HEAD, keeps editing disabled while
unknown/loading/failed, and ignores stale results. Writes still revalidate all
expectations and remote containment under the mutation lock.[^contract][^writes]

Branch drops in the graph/sidebar capture the dragged ref as merge source and
the receiving local branch as explicit destination. Local and remote-tracking
branch sources share this flow; full `refs/remotes/<remote>/<branch>` refs keep
same-named remotes distinct. Review precedes execution; the backend switches to
the destination if needed and never moves the source ref. Self-drops, tag/remote
destinations and mixed payloads are rejected; commit drops remain cherry-picks
onto the current local branch only. A checked-out branch is required.[^graph-drops][^graph-drop-tests][^operations]
The source OID is pinned before switching. A failed switch aborts without merging;
a successful switch must confirm destination symbolic HEAD and its reviewed tip.
Destination `branch.*.mergeOptions` is cleared for the command so squash/no-commit
configuration cannot override the reviewed merge mode; hooks/signing remain enabled.[^operations][^operation-tests]

Branch context actions (including right-click and Shift+F10) merge a local or
remote-tracking source into the current local branch. They never offer a remote
destination, and review rejects non-local destination refs. The same captured
operation request, freshness checks and merge-message/stash handling apply as
for local-source menus.[^branch-menu][^merge-menu-tests][^operation-ui]

Relation reads ignore responses for a superseded menu target. Focused Chromium
coverage (`GITTY_REMOTE_MERGE_SMOKE=1` with the operations smoke script) exercises
actual graph/sidebar remote drag starts, local destinations and right-click /
Shift+F10 review entry; its IPC is mocked, not native Git. Real-Git regressions
cover full-ref disambiguation, changed remote-tip review refusal and invalid
destinations before stashing.[^merge-menu-tests][^operation-smoke][^operation-tests]

Branch-menu push reuses the ordinary single-branch, no-force remote write. A
non-current local branch is eligible only after an offline per-branch read shows
its same-name `origin/<branch>` upstream and commits ahead; the request pins that
branch as both source and destination, while the backend re-resolves the named
source and reads its upstream configuration instead of the checked-out branch's.
Explicit per-branch metadata reads reject missing or invalid local branches.
The checked-out branch keeps the existing push/publish flow, except that a push with
no chosen destination refuses an upstream whose branch name differs from the local
one (`upstreamNameDiffers`), so one click cannot publish `feature` onto `main`; the
Publish dialog names the destination. Local ahead metadata
is a review signal, not proof of the remote's current state.[^remote-writes][^remote-dto][^remote-model][^branch-menu][^branch-push-tests][^remote-tests]

Merge review includes a dedicated editable commit message and defaults to
`--no-ff`, creating a merge commit even when fast-forward is possible. Users can
explicitly allow fast-forward by unchecking the option. Supplied messages are
validated before switching destinations and sent through a native temporary file
or WSL stdin rather than message-sized command arguments; fast-forward
merges create no commit. Git retains the chosen message for conflict continuation
and session restart. Omitted messages preserve Git's default, and hooks, cleanup,
and signing still apply.[^operations][^operation-tests][^operation-dialog]

An explicit merge `stashChanges` option saves staged, unstaged and untracked work
before merging, then restores its index with the pinned stash OID after a clean
merge. Failed or conflicted merges retain a uniquely labeled recovery stash;
Continue/Abort leave it for manual recovery once the operation finishes. Failed
restoration does not drop it or retry the merge. The stash dialog defaults to
restoring staging and offers a worktree-only opt-out. Ignored files remain subject
to the existing obstruction checks.[^operations][^operation-tests][^stashes][^stash-dialog]

Attempt a mutation once. An error can follow a partial or completed write;
`mutationUnverified` requires refresh and review, not automatic retry.[^contract]
`writeAndRefresh` distinguishes write and refresh errors and reconciles both
success and failure while the session is current. A superseded session must not
publish into its replacement.[^workflow][^workflow-tests]

Branch deletion is a dedicated locked mutation with exact reviewed target OIDs
and, for origin, the effective push URL. It uses safe local `-d` first; a
separate `-D` request is enabled only after a failed safe delete, unchanged target,
unmerged upstream/HEAD ancestry, and clear lock/worktree checks.
Origin deletion uses one same-name refspec and an expected-OID lease. Local
failure/uncertainty prevents the remote attempt; partial target outcomes remain
structured for the UI. Deletion refresh excludes removed target tips from
automatic keep-visible paging while leaving explicit navigation unchanged.[^branch-delete][^branch-delete-ui]
Origin deletion is centrally gated on a verified `deleted` local outcome, including
safe/forced commands that succeeded but whose ref was recreated or unreadable.[^branch-delete]
Sidebar folder deletion uses a separate batch command sharing the same local
helper and preflight. Whole-request checks fail before writes; afterwards each
branch is refused or reported on its own. Forced local deletion applies only to
names explicitly listed after a reviewed `branchNotMerged` refusal, and origin
targets go out as one leased non-atomic push with per-ref porcelain outcomes.
See the [batch contract](../../src-tauri/BACKEND.md#batch-branch-deletion) and the
`batch_*` regressions in `branch_delete_tests.rs`.[^branch-delete][^branch-delete-ui][^branch-folder-dialog]

Tag menus push one tag to origin (`RemoteAction::PushTag`) with the ordinary
no-force push, so a different same-name remote tag is refused, and delete a tag
after confirmation. Both pin the commit the tag peeled to in the menu. Optional
origin deletion runs first (`DeleteRemoteTag`) with a lease on the local tag
object, so a missing or different remote tag is kept; local deletion is the
`deleteTag` graph operation (`update-ref -d` against the resolved object) and
leaves working changes alone; after a partial failure the retry is local-only.
Fetches keep Git's tag auto-follow, which only creates missing tags pointing
into fetched history and never changes or prunes local tags.[^remote-writes][^operations][^tag-delete-dialog][^remote-tests]

Origin reset is an explicitly confirmed destructive graph action for a same-named
local branch, offered from both the local and origin branch menus. Review shows the
fetched tip, local-only commit count and (for the checked-out branch) tracked change
count. Execution pins HEAD/ref, operation/content fingerprint and origin OID. On the
checked-out branch it discards staged/unstaged tracked work, while untracked/ignored
target obstructions are refused before `reset --hard`; for any other branch only that
ref moves (`branch --force`) and the checkout is untouched. It does not fetch or push,
and failures require refresh and an explicit new review rather than retry. A branch
menu can also fast-forward a non-checked-out branch from origin with
`RemoteAction::Pull { target }`, which fetches and lets Git refuse anything but a
fast-forward; see the [backend contract](../../src-tauri/BACKEND.md). See `operations_reset_origin_*` real-Git regressions and the dialog
tests for source-backed entry points.[^operations][^operation-tests][^origin-reset-dialog]

Untracked obstruction checks summarize ignored/untracked directories, then refine
only target paths/ancestors. Noncolliding siblings remain allowed; a failed or
over-budget query never grants permission. Pull uses a private fetched-OID ref,
not mutable FETCH_HEAD/tracking refs; private refs do not affect graph/review
fingerprints, and cleanup cannot make completed integration retryable. After fetch,
pull rechecks the original HEAD/branch, operation state and conflicts before
integration; this preflight does not serialize external Git.[^operations][^remote-writes]

When changing this area, inspect `Service::mutate`, the action's Rust preflight,
and `writeAndRefresh`. Existing regression entry points include
`reviewed_commit_pins_head_branch_and_staged_content`,
`stage_and_commit_only_selected_hunk_preserves_worktree_and_other_staged_edits`
and the workflow test “always refreshes after a failed write, without retrying
an ambiguous commit.” These are source pointers, not a report of a test run.

Related: [refresh coherence](snapshot-and-refresh-coherence.md) and
[verification scope](demo-and-native-verification.md).

[Worktree management](worktree-management.md) adds reviewed create/move/remove,
lock/unlock, and prune. Move/remove refuse open targets and require explicit
unlocking; forced removal has separate data-loss acknowledgement. Session
publication shares the mutation lock, and queued writes recheck handle validity.

[^contract]: Detailed backend semantics.
[^locking]: `Service::mutation_lock` and `Service::mutate`.
[^writes]: Ordinary mutation validation and outcome handling.
[^workflow]: Frontend single-attempt write lifecycle.
[^hunk-tests]: Real-repository hunk preservation regressions.
[^workflow-tests]: Mocked write/refresh lifecycle regressions.
[^branch-delete]: Dedicated branch deletion preflight and remote/local outcomes.
[^branch-delete-ui]: Branch and folder target resolution and confirmation request construction.
[^branch-folder-dialog]: Folder deletion review, skipped branches and single force confirmation for refused unmerged branches.
[^operations]: Merge message validation, bounded delivery and Git-based continuation.
[^operation-tests]: Custom merge message, fast-forward, conflict restart and invalid-input regressions.
[^operation-dialog]: Editable merge message and captured review display.
[^stashes]: Unique merge-work stash identity, index restoration and OID-pinned apply/drop.
[^stash-dialog]: Explicit staging restoration choice for manual recovery.
[^origin-reset-dialog]: Captured origin reset review, destructive confirmation and no automatic retry.
[^tag-delete-dialog]: Origin-then-local tag deletion with a partial-outcome message.
[^graph-drops]: Shared graph/sidebar drop eligibility and source/destination construction.
[^graph-drop-tests]: Branch direction, destination eligibility and current-target cherry-pick regressions.
[^remote-writes]: Explicit push source/destination resolution and existing no-force preflight.
[^remote-dto]: Push source contract and optional per-branch sync metadata.
[^remote-model]: Branch push eligibility helper and pinned request shape.
[^branch-menu]: Branch-menu push and local/remote merge entry construction.
[^merge-menu-tests]: Remote-tracking source merge and non-local destination regressions.
[^operation-ui]: Reviewed merge source/destination eligibility, including local-only destinations.
[^operation-smoke]: Focused real-browser remote-source drag and context-menu review checks with mocked IPC.
[^branch-push-tests]: Non-current branch payload and menu eligibility regressions.
[^remote-tests]: Real-Git source push and per-branch sync metadata regressions.
