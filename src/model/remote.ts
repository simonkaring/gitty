/** Remote sync and stash types, agreed as an IPC contract with the Rust
 * backend agent. Reads (`repository_sync_info`, `repository_stashes`) are
 * local-only: ahead/behind counts come from locally known remote-tracking
 * refs and never touch the network. Only `repository_remote_action` (fetch,
 * pull, push, backgroundFetch, pushTag, deleteRemoteTag) performs network I/O. */
export interface SyncInfo { branch: string | null; upstream: string | null; ahead: number | null; behind: number | null; remotes: string[] }
export type PullMode = 'ffOnly' | 'merge' | 'rebase';
export type RemoteActionRequest =
  | { kind: 'fetch'; remote?: string; branch?: string }
  | { kind: 'backgroundFetch'; remote?: string }
  | { kind: 'pull'; remote?: string; branch?: string; pullMode?: PullMode; target?: string }
  | { kind: 'push'; remote?: string; branch?: string; source?: string; setUpstream?: boolean }
  /** `expectedOid` is the commit the tag peels to; a moved tag is refused. */
  | { kind: 'pushTag'; remote: string; tag: string; expectedOid: string }
  | { kind: 'deleteRemoteTag'; remote: string; tag: string; expectedOid: string };
export interface RemoteActionResult { output: string }
export interface StashEntry { oid: string; selector: string; message: string }
export type StashActionRequest =
  | { kind: 'save'; message?: string; includeUntracked?: boolean }
  | { kind: 'apply' | 'pop'; oid: string; restoreIndex?: boolean }
  | { kind: 'drop'; oid: string };
export interface StashActionResult { output: string }

/* Tauri commands (camelCase arguments):
 * repository_sync_info({handle, branch?}) -> SyncInfo (offline; branch defaults to the checked-out branch)
 * repository_remote_action({handle, action: RemoteActionRequest}) -> RemoteActionResult
 * repository_stashes({handle}) -> StashEntry[]
 * repository_stash_action({handle, action: StashActionRequest}) -> StashActionResult
 */

export const PULL_MODE_LABELS: Record<PullMode, string> = { ffOnly: 'Pull (fast-forward only)', merge: 'Pull (merge)', rebase: 'Pull (rebase)' };
export const DEFAULT_PULL_MODE: PullMode = 'ffOnly';

export function needsPublish(sync: SyncInfo | null): boolean {
  return !!sync?.branch && !sync.upstream;
}

/** A menu push may name a non-current local branch. Require its exact
 * same-name origin upstream and known local commits, or no upstream at all
 * (publish as origin/<branch>), then pin both the source and destination so
 * the backend cannot fall back to the checked-out branch. */
export function branchPushRequest(branch: string, sync: SyncInfo | null): Extract<RemoteActionRequest, { kind: 'push' }> | null {
  if (!sync || sync.branch !== branch || !sync.remotes.includes('origin')) return null;
  if (!sync.upstream) return { kind: 'push', remote: 'origin', branch, source: branch, setUpstream: true };
  if (sync.upstream !== `origin/${branch}` || sync.ahead === null || sync.ahead <= 0) return null;
  return { kind: 'push', remote: 'origin', branch, source: branch };
}

/** A short, human-readable summary for the toolbar's branch/sync badge. */
export function syncSummary(sync: SyncInfo | null): string {
  if (!sync) return '';
  if (!sync.branch) return 'Detached HEAD';
  if (!sync.upstream) return `${sync.branch} · no upstream`;
  if (sync.ahead === null || sync.behind === null) return `${sync.branch} → ${sync.upstream} · counts unavailable`;
  const parts: string[] = [];
  if (sync.ahead) parts.push(`↑${sync.ahead}`);
  if (sync.behind) parts.push(`↓${sync.behind}`);
  return `${sync.branch} → ${sync.upstream}${parts.length ? ` (${parts.join(' ')})` : ' · up to date'}`;
}

/** Prefer a remote the caller already knows about (e.g. the upstream's
 * remote), then `origin`, then whatever is first; never guess when there are
 * no remotes at all. */
export function defaultRemote(remotes: string[], preferred?: string | null): string {
  if (preferred && remotes.includes(preferred)) return preferred;
  if (remotes.includes('origin')) return 'origin';
  return remotes[0] ?? '';
}

function stashIndex(selector: string): number {
  const match = /stash@\{(\d+)\}/.exec(selector);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}
/** Trust the numeric `stash@{n}` selector (n=0 is newest) rather than array
 * order, so a backend returning stashes in any order still displays newest
 * first. */
export function sortStashes(entries: StashEntry[]): StashEntry[] {
  return [...entries].sort((a, b) => stashIndex(a.selector) - stashIndex(b.selector));
}

/** Success notices use the requested action, not Git's terminal report. Only
 * recognize known no-op results; never guess a remote from an upstream label. */
export function remoteSuccessMessage(action: RemoteActionRequest, output: string, currentBranch?: string | null): string {
  const message = remoteActionMessage(action, output, currentBranch);
  const accounts = output.match(/^(?:Signed in with connected account|Connected account) .+$/gm);
  return accounts ? `${message} ${accounts.join(' ')}` : message;
}

function remoteActionMessage(action: RemoteActionRequest, output: string, currentBranch?: string | null): string {
  if (action.kind === 'fetch' || action.kind === 'backgroundFetch') {
    return action.remote ? `Fetched updates from ${action.remote}.` : 'Fetched remote updates.';
  }
  if (action.kind === 'pushTag') return /^=\t/m.test(output) ? `Tag ${action.tag} is already on ${action.remote}.` : `Pushed tag ${action.tag} to ${action.remote}.`;
  if (action.kind === 'deleteRemoteTag') return `Deleted tag ${action.tag} on ${action.remote}.`;
  if (action.kind === 'push') {
    const branch = action.branch ?? currentBranch;
    if (!action.setUpstream && (/^=\t[^\n]*\t\[up to date\]\s*$/m.test(output) || /^Everything up[- ]to[- ]date\.?\s*$/im.test(output))) {
      return 'Already up to date. Nothing to push.';
    }
    const verb = action.setUpstream ? 'Published' : 'Pushed';
    return `${verb}${branch ? ` ${branch}` : ' changes'}${action.remote ? ` to ${action.remote}` : ''}.`;
  }
  if (/^Already up[- ]to[- ]date\.?\s*$/im.test(output) || /^Current branch .+ is up to date\.\s*$/m.test(output)) {
    return 'Already up to date. Nothing to pull.';
  }
  if (action.target) return `Fast-forwarded ${action.target}${action.remote ? ` from ${action.remote}${action.branch ? `/${action.branch}` : ''}` : ''}.`;
  return `Pulled updates${action.remote ? ` from ${action.remote}${action.branch ? `/${action.branch}` : ''}` : ''}.`;
}

/** A one-click stash names itself `<branch> - stash - <date>`, so unlabelled
 * stashes in `git stash list` stay distinguishable instead of all reading "WIP on <branch>". */
export function autoStashMessage(branch: string | null, now = new Date()): string {
  return `${branch || 'HEAD'} - stash - ${now.toLocaleString()}`;
}

export function stashSuccessMessage(action: StashActionRequest, output: string): string {
  if (action.kind === 'save') {
    return /^No local changes to save\s*$/m.test(output) ? 'No changes to stash.' : 'Saved working changes to a stash.';
  }
  if (action.kind === 'apply') return 'Applied stash. The saved stash is still available.';
  if (action.kind === 'pop') return 'Applied stash and removed it from saved stashes.';
  return 'Deleted saved stash.';
}
