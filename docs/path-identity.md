# Path identity migration design

Gitty currently exposes repository paths as strings. `Repository::status`
strictly decodes Git's NUL-framed output and refuses malformed UTF-8 rather than
substituting characters; the WSL fixture proves that invalid bytes and literal
U+FFFD remain distinct, and that status/discard refuse while explicit valid
selection still stages exactly that valid path.[^status][^wsl]

## End-to-end design

Introduce a versioned opaque path identity carrying reversible raw path bytes
plus separate display text. Keep display text non-authoritative. Carry the
identity through both endpoints of rename/copy entries, status and conflict
DTOs, selection/deduplication, refresh fingerprints, and every reviewed
mutation. Update the frontend workflow that currently selects and deduplicates
string paths, then encode the selected identity as literal pathspec input on
the execution host; keep argv fixed and validate decoded paths and limits on
that host.[^status][^workflow][^mutate]

This boundary is cross-host: Windows must not decode WSL/SSH bytes and rebuild
them from a display string. Transport the opaque value unchanged; the owning
host validates its byte representation, resolves only repository-relative
paths, and supplies exact bytes to Git. Native paths also require the same
identity contract before the API can be safely versioned across transports.

## Selection, controls, collisions

Only an explicit selected identity authorizes a path write. Reject absent,
malformed, stale, duplicate/ambiguous, absolute, traversal, or unsupported
version identities before mutation; never fall back to display text, broad
pathspecs, or “all files.” Require reviewed fingerprints to bind exact identity
bytes and both rename endpoints. Controls may be displayed escaped, but must
never be normalized or silently removed. Spaces, tabs, line breaks, trailing
whitespace, invalid byte sequences, and literal replacement characters must
remain distinct. If a target host cannot represent or safely pass exact bytes,
refuse the operation without side effects.

The principal collision risk is two byte paths rendering identically (notably
invalid bytes versus literal U+FFFD); secondary risks are lossy normalization,
control-character framing, and endpoint confusion on rename. Gate any write
enablement on versioned contract and frontend migration, exact selected
stage/unstage/discard tests, rename/collision/control/whitespace fixtures on
each host boundary, stale-review and no-side-effect refusal checks, and
independent review. This document and current WSL fixtures do not enable new
writes.

[^status]: [`Repository::status`](../crates/gitty-core/src/repository.rs).
[^wsl]: [Opt-in real WSL fixtures](../crates/gitty-core/src/wsl_tests.rs).
[^workflow]: [Frontend selection and deduplication](../src/model/workflow.ts).
[^mutate]: [Mutation pathspec handling](../crates/gitty-core/src/mutate.rs).
