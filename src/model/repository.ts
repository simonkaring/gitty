/** Shared contract for the native repository service. IDs and cursors are opaque. */
import type { OperationState } from './operations';
/** A repository is always addressed by where its working tree lives: on this machine,
 * inside a WSL distribution, or on another host reached with the user's SSH config. */
export type RepositoryLocation =
  | { kind: 'native'; path: string }
  | { kind: 'wsl'; distribution: string; path: string }
  | { kind: 'ssh'; host: string; port?: number; user?: string; path: string };
export interface RepositorySession {
  handle: string;
  location: RepositoryLocation;
  name: string;
  root: string;
  gitDir: string;
  commonDir: string;
  linkedWorktree: boolean;
  shallow: boolean;
  bare: boolean;
  head: string | null;
  headRef: string | null;
}
export interface RepositoryRef { name: string; fullName: string; commitId: string; kind: 'local' | 'remote' | 'tag' | 'stash' }
export interface CommitSummary { id: string; parents: string[]; subject: string; author: string; email: string; timestamp: number }
/** `body` is the full commit message, subject line included; the inspector shows only its description. */
/** Legacy eligibility fields are unchecked placeholders; use the separate eligibility command. */
export interface CommitDetail extends CommitSummary { body: string; canEditMessage?: boolean; editDisabledReason?: string | null }
/** Requested separately for HEAD; an absent/pending verdict must never enable editing.
 * True only on a checked-out branch with no operation/conflicts or containing remote-tracking ref.
 * Remote-tracking refs are local evidence, not proof about the remote; writes recheck eligibility. */
export interface CommitEditEligibility { canEditMessage: boolean; editDisabledReason: string | null }
export interface HistoryPage { commits: CommitSummary[]; cursor: string | null; generation: string; shallow: boolean; /** Backend time for the first page of a freshly walked snapshot history. */ firstPageMillis?: number }
export interface HistoryQuery { branch?: string }
export interface StatusEntry { path: string; oldPath: string | null; indexStatus: string; worktreeStatus: string; conflicted: boolean; untracked: boolean }
export interface RepositoryStatus { entries: StatusEntry[]; head: string | null; headRef: string | null; fingerprint: string; /** HEAD, its ref and the staged changes; pins a commit. */ indexFingerprint?: string; warning?: string }
export type DiffSpec =
  | { kind: 'commit'; oid: string; parent?: string }
  | { kind: 'compare'; base: string; target: string }
  | { kind: 'staged' | 'unstaged' | 'untracked' | 'conflict' };
export interface DiffFile { path: string; oldPath: string | null; status: string; additions: number | null; deletions: number | null; binary: boolean }
export interface DiffLine { kind: 'context' | 'add' | 'remove' | 'meta'; content: string; oldLine: number | null; newLine: number | null }
export interface DiffHunk { header: string; lines: DiffLine[] }
export interface ImageSide { path: string; dataUrl: string | null; error: string | null }
export interface ImageDiff { before: ImageSide | null; after: ImageSide | null; sourceDiff: boolean }
export interface FileDiff { path: string; hunks: DiffHunk[]; binary: boolean; truncated: boolean; message: string | null; reviewFingerprint?: string; hunkAction?: { fingerprint: string | null; reason: string | null } | null; image?: ImageDiff }
export interface SearchQuery { text: string; branch?: string; since?: string; until?: string; path?: string }
export interface SearchResult { commits: CommitSummary[]; truncated: boolean }
export interface RepositoryState { session: RepositorySession; refs: RepositoryRef[]; remotes: string[]; fingerprint: string }
/** State, status and operation state read together by one command; the service retries until they agree. */
export interface RepositorySnapshot { state: RepositoryState; status: RepositoryStatus; operation: OperationState; history: HistoryPage | null }
export interface SnapshotHistory { /** Omitted to force a fresh walk. */ fingerprint?: string; previousHead?: string | null; preserve: string[]; preserveLimit: number; remap?: { from: string; to: string } }
export interface WslDistribution { name: string; running: boolean }
export interface DirectoryEntry { name: string; path: string }
export interface CreateCommitResult { oid: string }
export interface CommitIdentity { name: string; email: string }
export interface GitIdentityValues { name: string | null; email: string | null }
export type GitIdentitySource = 'repository' | 'repositoryInclude' | 'worktree' | 'global' | 'system' | 'command' | 'other';
export interface RepositoryGitIdentity {
  local: GitIdentityValues;
  effective: GitIdentityValues;
  effectiveSources: Record<keyof GitIdentityValues, GitIdentitySource | null>;
}

export function formatGitIdentity(value: GitIdentityValues) {
  return `${value.name?.trim() ? value.name : 'Name not set'} · ${value.email?.trim() ? value.email : 'Email not set'}`;
}

const sourceLabels: Record<GitIdentitySource, string> = {
  repository: 'Repository config',
  repositoryInclude: 'Included repository config',
  worktree: 'Worktree config',
  global: 'Global config',
  system: 'System config',
  command: 'Command override',
  other: 'Other Git config',
};

export function formatGitIdentitySources({ name, email }: RepositoryGitIdentity['effectiveSources']) {
  return name && name === email ? sourceLabels[name] :
    `Name: ${name ? sourceLabels[name] : 'not set'} · Email: ${email ? sourceLabels[email] : 'not set'}`;
}
/** Writes use explicit repository-relative paths; an empty array never means all.
 * File stage/unstage affect whole paths, including the remainder of partially staged
 * files. Conflicted paths cannot be mutated here. The service is authoritative
 * for bare repositories, in-progress merges, identity, hooks, and other checks.
 * A rejected commit can have an ambiguous outcome: refresh, preserve the draft,
 * and never automatically retry. repository_commit is still a read operation.
 */
export type RepositoryMutation =
  | { kind: 'stage' | 'unstage'; paths: string[] }
  | { kind: 'discard'; paths: string[]; expectedStatusFingerprint: string }
  | { kind: 'ignore'; path: string }
  | { kind: 'stage_hunk'; path: string; hunkIndex: number; fingerprint: string; lineIndices?: number[] }
  | { kind: 'unstage_hunk'; path: string; hunkIndex: number; fingerprint: string; lineIndices?: number[] }
  | { kind: 'commit'; message: string; identity?: CommitIdentity; expectedIndexFingerprint?: string }
  | { kind: 'amend'; message: string; identity?: CommitIdentity; expectedHead: string; expectedHeadRef: string | null; expectedStatusFingerprint: string;
      /** Rewrite the message only (`git commit --amend --only`, no paths): the index and working tree are untouched and the tree is kept. Default false: the staged index is folded in. */
      messageOnly?: boolean;
      /** Refuse (`pushedCommit`) when a known remote-tracking ref already contains HEAD. Independent of messageOnly; default false. */
      requireUnpushed?: boolean };

/* Tauri commands (all argument names camelCase):
 * repository_pick() -> string | null
 * repository_open({location}) -> RepositoryState
 * repository_close({handle}) -> void
 * repository_recent() -> RepositoryLocation[]
 * repository_state({handle}) -> RepositoryState
 * repository_history({handle, cursor: string|null, limit, query: HistoryQuery}) -> HistoryPage
 * repository_commit({handle, oid}) -> CommitDetail
 * repository_commit_edit_eligibility({handle, oid}) -> CommitEditEligibility
 * repository_status({handle}) -> RepositoryStatus
 * repository_snapshot({handle, history?: SnapshotHistory}) -> RepositorySnapshot
 * repository_diff_files({handle, spec: DiffSpec}) -> DiffFile[]
 * repository_diff({handle, spec: DiffSpec, path}) -> FileDiff
 * repository_search({handle, query: SearchQuery}) -> SearchResult
 * At most one search is in flight per session; a newer one cancels the older, which rejects with {code: 'cancelled'}.
 * repository_cancel_search({handle}) -> void   (no-op when idle or for an unknown handle)
 * repository_stage({handle, paths: string[]}) -> void
 * repository_unstage({handle, paths: string[]}) -> void
 * repository_open_path({handle, path}) -> void   (default app; regular non-executable files only)
 * repository_reveal_path({handle, path}) -> void
 * repository_ignore_path({handle, path}) -> void   (appends an anchored line to the root .gitignore)
 * repository_discard({handle, paths: string[], expectedStatusFingerprint}) -> void
 * Throws away unstaged changes for the named paths only: tracked files are restored from
 * the index (staged content survives) and untracked files are DELETED permanently.
 * Staged-only paths, directories and conflicts are refused, and a status fingerprint that
 * no longer matches returns staleOperation without touching anything.
 * repository_stage_hunk({handle, path, hunkIndex, fingerprint, lineIndices?: number[]}) -> void
 * repository_unstage_hunk({handle, path, hunkIndex, fingerprint, lineIndices?: number[]}) -> void
 * Hunk indices are zero-based complete hunks from FileDiff. Optional lineIndices are
 * zero-based positions in FileDiff.hunks[hunkIndex].lines. Fingerprints bind
 * raw backend diffs and index entries; they are not atomic external-Git locks.
 * Unsupported/truncated previews have no actionable fingerprint. No patch text
 * is accepted from the client. Both commands leave the working tree untouched.
  * repository_create_commit({handle, message: string, identity?: CommitIdentity, expectedIndexFingerprint?: string}) -> CreateCommitResult
  * A stale expectedIndexFingerprint (RepositoryStatus.indexFingerprint) refuses with staleOperation; a commit that then differs from it is mutationUnverified.
  * repository_amend_commit({handle, message, identity?: CommitIdentity, expectedHead, expectedHeadRef, expectedStatusFingerprint, messageOnly?: boolean, requireUnpushed?: boolean}) -> CreateCommitResult
  * Both optional flags default to false and are independent; see BACKEND.md.
  * repository_git_identity({handle}) -> RepositoryGitIdentity
  * repository_set_git_identity({handle, identity: CommitIdentity, expectedLocal: GitIdentityValues}) -> RepositoryGitIdentity
 * wsl_distributions() -> WslDistribution[]
 * wsl_directories({distribution, path}) -> DirectoryEntry[]
 * ssh_test({target: {host, port?, user?, path?}}) -> SshProbe ({gitVersion, name})
 * Proves the destination works before a tab exists; never stores anything.
 * ssh_directories({target: {host, port?, user?, path}}) -> DirectoryEntry[]
 * Lists immediate remote subdirectories so the connect form can browse.
 * Errors: {code: string, message: string}
 */
