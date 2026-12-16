# G1-05: local recovery after whole-file discard

**Design and disposable proof only.** Gitty currently has no recovery journal.
The [discard implementation](../crates/gitty-core/src/mutate.rs) checks complete
reviewed status, restores tracked paths from the index and cleans selected
untracked files. The [real-Git tests](../crates/gitty-core/src/tests.rs) require
the staged half to survive. Recovery must preserve that contract.

## First eligible operation

Opt in per native checkout, before review. Support only an attached, born local
branch, ordinary full index, no conflicts or operation in progress, and explicit
regular files with existing parent directories. Separately confirm untracked
deletion and disclose that private copies may include secrets. Reject ignored
files, nested repositories, submodules, links (including hard links and reparse
points), special files, unsupported metadata/streams, sparse or split indexes,
filters and checkout conversions. Require provable byte-for-byte checkout from
the index. No hunk, reset, ref mutation, remote, WSL or SSH recovery.

Keep the existing review and [native mutation guard](knowledge/git-mutation-safeguards.md).
Add these requirements to **both** captures, not just the review:

* Bind a versioned random operation ID to this host/user, canonical root, Git
  directory and common directory, each with persistent volume/device and file
  ID, plus Git object format. Rediscover under lock on every open and compare
  against the record and fresh session. Refuse moved, replaced, redirected or
  unverifiable targets, including a different linked checkout. Never use a
  saved handle or open a directory supplied by a journal entry.
* Pin exact symbolic HEAD bytes, full local ref name and full resolved commit
  OID. No other ref participates. Store the complete index image and SHA-256,
  plus exact path bytes, stage, mode, flags and full blob OID for every entry.
  Require unchanged logical entries and ref across discard; record actual
  post-index bytes separately because Git may refresh stat data. Even a later
  stat-only index rewrite invalidates recovery. Never reinstall an index or
  move a ref. OIDs are comparison values, not backups or GC roots.
* Key selected paths by lossless G1-04 identity, never display labels. Reject
  aliases, duplicates, traversal, reserved names and ambiguous encodings.
  Resolve beneath pinned directory handles without following links; recheck
  parent IDs and stable file identity while reading. Store tracking class,
  explicit `absent` or `regular`, mode, length, SHA-256 and exact raw bytes
  for each present side, including binary data. Only verified nonexistence
  counts as absent. Bind review to these preimages, not status codes alone.

| Reviewed preimage | Required postimage | Proposed inverse in preview |
| --- | --- | --- |
| Tracked, modified (possibly staged too) | Exact staged bytes and checkout mode | Replace with saved working bytes and mode |
| Tracked, absent | Exact staged bytes and checkout mode | Remove that restored file |
| Untracked, present (including empty) | Absent, still outside index | Create exclusively, leave untracked |

## Durable ordering and refusal

**Before either protected discard or inverse**, require race-safe file-only
operations and durable flush support for every selected path. Refuse the whole
request before the first write if any guarantee is unavailable. Gitty's lock
cannot exclude external writers. At the point of mutation, condition replacement
or removal on the pinned parent and exact reviewed regular file (identity, mode
and content); create exclusively on verified absence. Never follow, traverse or
remove a replacement directory. A check followed by path-based `git restore`
or `git clean` is insufficient: clean can delete a substituted directory's
contents. Stop on a race and preserve displaced bytes. Multi-file writes are
not atomic.

In both directions, durably flush every created or modified file (data and
metadata), then all affected parent directories, including parents of removals
and renames, before final verification and publication of `verified` or
`consumed`. A flush failure leaves `prepared` or `restoring` uncertain, never
successful. Journal durability alone does not establish worktree durability.

1. Under the common-directory lock, reserve capacity and persist `prepared`
   with preimages and expected postconditions computed from the index. Flush
   payloads first, then publish the authenticated manifest last via same-volume
   atomic rename and durable directory sync or platform equivalent. Require
   these guarantees for each transition. Fail before discard on any error or
   changed review; never silently proceed without the requested protection.
2. Recheck all inputs, perform the reviewed discard once, then reread every
   postimage. Publish `verified` with actual postimages only after success and
   exact expected results. A failed command, mixed result, interruption or
   missing final publication leaves an uncertain operation. On restart, compare
   prepared records with both sides and report unchanged, expected result or
   divergent **for inspection only**. Never infer success, retry, roll back or
   promote an incomplete record. Quarantine corrupt or unsupported records.
3. For read-only preview take the in-process mutation lock and acquire the
   existing common-directory `.gitty-mutation.lock` advisory lock without
   creation or truncation. Refuse if missing, busy, unsafe or inaccessible.
   Hold both through the preview snapshot; disable optional Git writes.
   Preview a verified record only after checking integrity, expiry,
   identity, operation state and the entire current state against post. Show
   branch, time, escaped distinct paths, create/replace/remove, modes and sizes.
   Any mismatch refuses the whole request, including a recreated untracked
   path. Bind confirmation to record ID, manifest digest and post-state.
4. A future inverse must repeat all checks under lock at confirmation, durably
   mark `restoring` before touching files, and verify exact pre-content and
   unchanged post-index/ref before marking `consumed`. Interrupted `restoring`
   is inspection-only too. No automatic replay or force override.

## Storage budget and privacy

Use owner-only, non-roaming app data outside repositories, never Git objects,
refs, stashes, logs or telemetry. Use random storage names, exclusive creation,
no-follow access and authenticated encryption with an OS-protected user key.
Bind schema, identity, record ID, generation and payload hashes to the manifest.
Reject missing keys, bad authentication, oversized lengths or unknown fields
before interpreting paths. No shell, external diff, filters or network for
preview. Protect against other users and repository-controlled data; a compromised
user account or rollback of the entire store is outside this guarantee.

Cap at 128 selected paths, 8 MiB per file image, 32 MiB per operation including
both indexes and metadata, 20 records per checkout and 256 MiB per user across
all checkouts. Count temporary, incomplete and quarantined bytes and reserve
peak space under a store lock before writing. Expire after seven days from
creation, including uncertain records; deny expired reads and sweep on startup
and before capture. Remove orphan temporary files after excluding active writers.
Evict oldest consumed then verified records to fit; never silently evict an
unexpired uncertain record. Refuse capture if still full. Offer explicit purge;
deletion cannot guarantee erasure from backups or physical media.

## Reproduce the limited proof

Run `node scripts/check-local-recovery.mjs` with Node and Git on PATH. The
[self-check](../scripts/check-local-recovery.mjs) creates a disposable repository,
runs real restore and clean, and launches a fresh Node process for each persisted
preview. It asserts exact binary preservation, missing versus empty, staged
content and unchanged snapshots across previews. It tests refusal independently
for edits to each path, a same-tip branch switch, a new tip on the same branch,
a stat-only index refresh with identical staged entries and a staged mode change.

This models the completed-record check with fixed names, a single `.git`
directory and synthetic plaintext data. It does not exercise Gitty IPC, advisory
locking, conditional writes, an inverse or crash durability. Keep production restore disabled pending
G1-03/G1-04 identity coverage, native race and fault injection at every publish
and write boundary, tamper and quota tests, and exact inverse verification.
