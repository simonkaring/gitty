import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icons } from './icons';
import type { PaletteCommand } from './CommandPalette';
import { useGraphLayout } from '../graph/useGraphLayout';
import type { CommitSummary, HistoryPage, RepositoryLocation, RepositoryRef, RepositoryState, RepositoryStatus, SearchResult, RepositoryMutation } from '../model/repository';
import { isCancelledSearch } from '../model/searchFlow';
import { appendHistoryPage, errorMessage, graphCommit, isDemoHandle, native, readNativeSnapshot, subscribeNative, WORKING_ID } from '../model/native';
import { HistoryGraph, type GraphAnchor, type GraphHandle } from './HistoryGraph';
import { NativeInspector } from './NativeInspector';
import { NativeSidebar } from './NativeSidebar';
import { CommandSearchButton, INSPECTOR_MAX_WIDTH, INSPECTOR_MIN_WIDTH, PaneResizer } from './WorkspaceControls';
import { DEFAULT_WORKING_DISCLOSURE, DiffPreview, WorkingChanges, type ActiveDiffState, type WorkingDisclosure, type WorkingDisclosureUpdate } from './WorkingChanges';
import { ReviewCheckpoint } from './ReviewCheckpoint';
import { ImagePreview } from './ImagePreview';
import { writeAndRefresh, type MutationOutcome } from '../model/workflow';
import { remoteAndRefresh } from '../model/remoteFlow';
import type { OperationState } from '../model/operations';
import type { ActionContext } from './OperationDialog';
import { ActivityLogDialog, BranchDeleteDialog, BranchFolderDeleteDialog, CommandPalette, ConflictEditor, OperationDialog, OriginResetDialog, PullRequestDialog, RemoteStashDialog, TagDeleteDialog } from './lazyDialogs';
import { GraphContextMenu, type MenuTarget } from './GraphContextMenu';
import { RepositoryToolbar } from './RepositoryToolbar';
import { PublishDialog } from './PublishDialog';
import { toggleCommit } from '../model/operationUi';
import { captureOperation, operationAndRefresh, operationContent } from '../model/operationFlow';
import { SwitchBlockedDialog } from './SwitchBlockedDialog';
import { Segmented, Toast } from './ui';
import { locationLabel, sessionKey } from '../model/tabs';
import { useSettings } from '../model/settings';
import { SCALES, useScale } from '../model/scale';
import { AUTO_FETCH_CHECK, autoFetchDue, backgroundFetchAllowed, createChangeRefresher, isFetchingAction, routineRefreshInterval, watchSupported, type FetchStatus, type WatchStatus } from '../model/autoFetch';
import { DEFAULT_PULL_MODE, branchPushRequest, remoteSuccessMessage, needsPublish, stashSuccessMessage, type RemoteActionRequest, type StashActionRequest, type SyncInfo } from '../model/remote';
import { branchBatchDeleteMessage, branchBatchRemovedOids, branchDeleteTargets, branchDeleteMessage, folderDeleteTargets, type BranchDeleteScope, type BranchFolder, type FolderDeleteTargets } from '../model/branchDelete';
import { BranchFolderMenu, type FolderMenuTarget } from './BranchFolderMenu';
import type { BranchBatchDeleteExecution, BranchBatchDeleteRequest, BranchBatchDeleteResult, BranchDeleteExecution, BranchDeleteRequest, BranchDeleteResult, BranchDeleteTargetResult } from '../model/operations';
import { SearchResults } from './SearchResults';
import { Worktrees } from './Worktrees';
import { worktreeEvents, type Worktree } from '../model/worktrees';
import { CommitGraphNotice } from './CommitGraphNotice';
import { commitGraphCommand } from '../model/commitGraph';

const GROUP_TONE = { staged: 'green', unstaged: 'amber', untracked: 'accent', conflict: 'red' } as const;

const writeFailure = (outcome: MutationOutcome) => Object.assign(new Error([outcome.error, outcome.refreshError && `Refresh failed: ${outcome.refreshError}. Further writes are blocked until refresh succeeds.`].filter(Boolean).join('\n')), outcome.errorCode ? { code: outcome.errorCode } : {});

export interface RepositoryPaneProps {
  tabId: string;
  location: RepositoryLocation;
  /** False while another tab is focused. Gates keyboard shortcuts, the
   * background poll, and passive toolbar reads so a hidden pane cannot steal
   * input, race the visible pane's refresh, or make needless IPC calls. The
   * pane itself stays mounted (not unmounted) so its selection, filters,
   * scroll position, and compare/commit draft state survive the switch. */
  active: boolean;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  inspectorWidth: number;
  sidebarWidth: number;
  setInspectorWidth: (value: number) => void;
  setSidebarWidth: (value: number) => void;
  setInspectorOpen: (value: boolean) => void;
  /** Reported once the session resolves (or fails to). The container drops
   * this pane in favor of a pre-existing one when the canonical key matches
   * another open tab (same worktree root, common dir, and native/WSL origin). */
  onIdentity: (tabId: string, key: string | null, title: string | null) => void;
  onBusyChange: (tabId: string, busy: boolean) => void;
  /** Current branch name and whether the working tree has any entries, for
   * the tab strip's branch/dirty indicators. */
  onMeta: (tabId: string, branch: string | null, dirty: boolean) => void;
  /** Command palette is owned by the workspace; the active pane adds repository commands. */
  paletteOpen?: boolean;
  onClosePalette?: () => void;
  onOpenPalette?: () => void;
  workspaceCommands?: PaletteCommand[];
  onOpenWorktree?: (location: RepositoryLocation) => void;
}

export function RepositoryPane({ paletteOpen = false, onOpenPalette = () => {}, onClosePalette = () => {}, workspaceCommands = [], onOpenWorktree = () => {}, tabId, location, active, sidebarOpen, inspectorOpen, inspectorWidth, sidebarWidth, setInspectorWidth, setSidebarWidth, setInspectorOpen, onIdentity, onBusyChange, onMeta }: RepositoryPaneProps) {
  const { theme, settings, updateSettings } = useSettings();
  const [scale, changeScale] = useScale();
  const stepScale = (dir: number) => changeScale(SCALES[Math.min(SCALES.length - 1, Math.max(0, SCALES.indexOf(scale as typeof SCALES[number]) + dir))]);
  const [state, setState] = useState<RepositoryState | null>(null);
  const [status, setStatus] = useState<RepositoryStatus | null>(null);
  const [commits, setCommits] = useState<CommitSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [firstHistoryPageMs, setFirstHistoryPageMs] = useState(0);
  const [commitGraphBusy, setCommitGraphBusy] = useState(false);
  const commitGraphLock = useRef(false);
  const [commitGraphRevision, setCommitGraphRevision] = useState(0);
  const changeRefresher = useRef<ReturnType<typeof createChangeRefresher> | null>(null);
  // Notices are transient toasts; errors stay until dismissed.
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(timer); }, [notice]);
  const [revision, setRevision] = useState(0);
  /** Forces the reveal/layout effect to run when the commits array itself is unchanged. */
  const [revealTick, setRevealTick] = useState(0);
  /** Bumps only when the repository state fingerprint (refs/HEAD) changes or a session opens; working-tree status
   * changes move `revision` but must not re-run history search. */
  const [stateRevision, setStateRevision] = useState(0);
  const [activeDiff, setActiveDiff] = useState<ActiveDiffState | null>(null);
  /** Fold/open state of the working-changes list and commit composer. It lives here, not in WorkingChanges,
   * so it survives switching the inspector to a commit and back, and it is tagged with the repository
   * session so a different session starts from the defaults. Never persisted. */
  const [workingDisclosure, setWorkingDisclosure] = useState<{ handle: string; value: WorkingDisclosure } | null>(null);
  const [split, setSplit] = useState(settings.diffView === 'split');
  useEffect(() => setSplit(settings.diffView === 'split'), [settings.diffView]);
  const [mutationBusy, setMutationBusy] = useState(false);
  const mutationLock = useRef(false);
  /** Single owner of the read/write handshake: wait for an in-flight read, then hold
   * exclusive mutation ownership until the write and its required refresh settle. */
  async function waitForReads(isCurrent: () => boolean) {
    while (lock.current && isCurrent()) await new Promise(resolve => setTimeout(resolve, 25));
  }
  function beginMutation() { mutationLock.current = true; setMutationBusy(true); }
  function endMutation(isCurrent: () => boolean) { if (isCurrent()) { mutationLock.current = false; setMutationBusy(false); } }
  /** A failed post-write refresh blocks further writes until a refresh succeeds. */
  function setBlocked(value: boolean) { blockedRef.current = value; setMutationBlocked(value); }
  /** Starts one write: null while another write holds the lock or a failed refresh blocks writes. `isCurrent`
   * turns false once the session or epoch the write began in is replaced. `hold` false takes no lock (background fetch). */
  function beginWrite(hold = true) {
    const current = session.current;
    if (!current || mutationLock.current || blockedRef.current) return null;
    if (hold) beginMutation();
    const token = epoch.current;
    return { current, isCurrent: () => token === epoch.current && session.current?.session.handle === current.session.handle };
  }
  const [operation, setOperation] = useState<OperationState | null>(null);
  const operationSig = useRef('');
  const [actionContext, setActionContext] = useState<ActionContext | null>(null);
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
  const [publishInfo, setPublishInfo] = useState<SyncInfo | null>(null);
  const [deleteBranch, setDeleteBranch] = useState<{ target: NonNullable<ReturnType<typeof branchDeleteTargets>>; scope: BranchDeleteScope } | null>(null);
  const [folderOpen, setFolderOpen] = useState<Record<string, boolean>>({});
  const [hoverRef, setHoverRef] = useState<string | null>(null);
  const [worktreeRefs, setWorktreeRefs] = useState<ReadonlySet<string>>(new Set());
  const worktreeHandle = state?.session.handle, worktreeHead = state?.session.headRef;
  useEffect(() => {
    if (!active || !worktreeHandle) return;
    let live = true;
    // The graph needs these even while the sidebar's Worktrees section is closed or hidden.
    const load = () => void native<Worktree[]>('repository_worktrees', { handle: worktreeHandle })
      .then(items => { if (live) setWorktreeRefs(new Set(items.flatMap(item => item.branch && item.branch !== worktreeHead ? [item.branch] : []))); })
      .catch(() => { if (live) setWorktreeRefs(new Set()); });
    load();
    worktreeEvents.addEventListener('change', load);
    window.addEventListener('focus', load);
    return () => { live = false; worktreeEvents.removeEventListener('change', load); window.removeEventListener('focus', load); };
  }, [active, worktreeHandle, worktreeHead, stateRevision]);
  const [folderMenu, setFolderMenu] = useState<FolderMenuTarget | null>(null);
  const [deleteFolder, setDeleteFolder] = useState<{ folder: BranchFolder; scope: BranchDeleteScope; targets: FolderDeleteTargets } | null>(null);
  const [blockedSwitch, setBlockedSwitch] = useState<{ branch: string; ref: string; oid: string; reason: string } | null>(null);
  const switchPending = useRef(false);
  const [originReset, setOriginReset] = useState<string | null>(null);
  const [deleteTag, setDeleteTag] = useState<RepositoryRef | null>(null);
  const [conflictPath, setConflictPath] = useState<string | null>(null);
  const [prSource, setPrSource] = useState<string | null>(null);
  const [pickOrder, setPickOrder] = useState<string[]>([]);
  const [pickMode, setPickMode] = useState(false);
  const [stashOpen, setStashOpen] = useState(false);
  const [activityLogOpen, setActivityLogOpen] = useState(false);
  const [mutationBlocked, setMutationBlocked] = useState(false);
  const blockedRef = useRef(false);
  const [fetchStatus, setFetchStatus] = useState<FetchStatus>({ kind: 'idle' });
  const lastFetchAttempt = useRef<number | null>(null);
  const autoFetchRef = useRef<() => void>(() => {});
  const [base, setBase] = useState('');
  const [target, setTarget] = useState('');
  const [text, setText] = useState('');
  const [branch, setBranch] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [path, setPath] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchRetry, setSearchRetry] = useState(0);
  const [searchView, setSearchView] = useState('results');
  const lastSearchQuery = useRef('');
  const graph = useRef<GraphHandle>(null);
  const search = useRef<HTMLInputElement>(null);
  const anchor = useRef<GraphAnchor | null>(null);
  const jumpTo = useRef<string | null>(null);
  const epoch = useRef(0);
  const lock = useRef(false);
  const session = useRef<RepositoryState | null>(null);
  const history = useRef<CommitSummary[]>([]);
  const historyIds = useRef(new Set<string>());
  const nextCursor = useRef<string | null>(null);
  const fingerprint = useRef('');
  const generation = useRef('');
  const revealToken = useRef(0);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const statusRef = useRef(status);
  statusRef.current = status;
  /** Counts user selection actions only (not automatic or session-reset selection), so an automatic
   * follow can tell that the user moved, including away and back to the same commit. */
  const navigation = useRef(0);
  const messageEditing = useRef(false);
  const onMessageEditingChange = useCallback((editing: boolean) => { messageEditing.current = editing; }, []);
  const activeRef = useRef(active);
  activeRef.current = active;
  const onIdentityRef = useRef(onIdentity);
  onIdentityRef.current = onIdentity;
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const onMetaRef = useRef(onMeta);
  onMetaRef.current = onMeta;
  useEffect(() => { onBusyChangeRef.current(tabId, mutationBusy); }, [tabId, mutationBusy]);
  useEffect(() => { onMetaRef.current(tabId, state?.session.headRef?.replace(/^refs\/heads\//, '') ?? null, !!status?.entries.length); }, [tabId, state?.session.headRef, status?.entries.length]);
  useEffect(() => { revealToken.current++; }, [selected]);
  // Tabs are never unmounted while closed via the strip (that only happens on
  // deliberate tab close), but a hidden pane's own dialogs are: switching away
  // both makes the browser force-close any open top-layer <dialog> in it
  // (ancestor `hidden` => display:none) and, independently, clears this
  // dialog-open state so the two can't drift apart. Any in-flight write
  // (operationWrite/remoteWrite) is owned by this component, not by the
  // dialog, so it keeps running and its result still lands on this tab.
  useEffect(() => { if (!active) { setActionContext(null); setMenuTarget(null); setPublishInfo(null); setDeleteBranch(null); setFolderMenu(null); setDeleteFolder(null); setBlockedSwitch(null); setOriginReset(null); setDeleteTag(null); setConflictPath(null); setPrSource(null); setStashOpen(false); } }, [active]);
  const close = (handle: string) => native('repository_close', { handle }).catch(() => {});
  useEffect(() => () => { epoch.current++; revealToken.current++; if (session.current) void close(session.current.session.handle); session.current = null; }, []);
  function installHistory(items: CommitSummary[], next: string | null, paging = false) {
    if (!paging) historyIds.current = new Set(items.map(commit => commit.id));
    history.current = items; nextCursor.current = next; setCommits(items); setCursor(next);
  }
  const open = useCallback(async () => {
    if (mutationLock.current) return;
    const token = ++epoch.current; revealToken.current++; setBusy(true); setError(''); lock.current = true;
    const old = session.current; session.current = null; setState(null); setStatus(null); installHistory([], null); setBase(''); setTarget(''); setSelected(''); setActiveDiff(null); setFolderOpen({});
    commitGraphLock.current = false; setCommitGraphBusy(false);
    setOperation(null); setActionContext(null); setMenuTarget(null); setPublishInfo(null); setDeleteBranch(null); setFolderMenu(null); setDeleteFolder(null); setOriginReset(null); setDeleteTag(null); setConflictPath(null); setPrSource(null); setPickOrder([]); setBlocked(false);
    if (old) void close(old.session.handle);
    let opened: RepositoryState | null = null;
    try {
      opened = await native<RepositoryState>('repository_open', { location });
      if (token !== epoch.current) { void close(opened.session.handle); return; }
      const handle = opened.session.handle;
      const snapshot = await readNativeSnapshot(handle, { current: () => token === epoch.current, onFirstHistoryPage: setFirstHistoryPageMs });
      const activeOperation = snapshot.operation;
      if (token !== epoch.current) { void close(handle); return; }
      session.current = snapshot.state; setState(snapshot.state); setStatus(snapshot.status); fingerprint.current = snapshot.status.fingerprint; generation.current = snapshot.generation;
      setOperation(activeOperation); operationSig.current = operationContent(activeOperation);
      jumpTo.current = snapshot.state.session.head;
      installHistory(snapshot.commits, snapshot.cursor); setSelected(snapshot.state.session.head ?? snapshot.commits[0]?.id ?? ''); if (!snapshot.state.session.head && snapshot.status.entries.length) { setSelected(WORKING_ID); setInspectorOpen(true); } setRevision(value => value + 1); setStateRevision(value => value + 1);
      // A remote host must stay visible in the tab title: two tabs can show the same
      // repository name from different machines.
      onIdentityRef.current(tabId, sessionKey(location, snapshot.state.session), location.kind === 'ssh' ? locationLabel(location) : snapshot.state.session.name);
    } catch (e) { if (opened) void close(opened.session.handle); if (token === epoch.current) { setError(errorMessage(e)); onIdentityRef.current(tabId, null, null); } }
    finally { if (token === epoch.current) { lock.current = false; setBusy(false); } }
  }, [location, tabId]);
  useEffect(() => {
    // StrictMode replays effects before this microtask: don't launch an obsolete open.
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void open(); });
    return () => { cancelled = true; };
  }, [open]);
  /** `replace` is a confirmed rewrite of the tip (an amend): the selection and scroll anchor that were on `from`
   * follow it to `to`, and the history walk looks for `to` rather than the now unreachable `from`. */
  const refresh = useCallback(async (force = false, replace?: { from: string; to: string }, excludeKeepVisible: string[] = [], reloadHistory = false) => {
    const current = session.current;
    if (!current) return;
    if (!force && (lock.current || mutationLock.current)) return;
    if (force) {
      await waitForReads(() => session.current?.session.handle === current.session.handle);
      if (session.current?.session.handle !== current.session.handle) throw new Error('Repository session changed.');
    }
    const token = epoch.current; lock.current = true;
    const startedNavigation = navigation.current;
    try {
      const handle = current.session.handle;
      const snapshot = await readNativeSnapshot(handle, {
        previous: { state: current, commits: history.current, cursor: nextCursor.current, generation: generation.current },
        forceHistory: reloadHistory,
        preserve: [selectedRef.current, graph.current?.anchor()?.id ?? ''],
        excludeKeepVisible,
        remap: replace,
        current: () => token === epoch.current,
      });
      const activeOperation = snapshot.operation;
      if (token !== epoch.current) return;
      // Anchors are captured here, after the walk, and must name a row that exists in the new history.
      const follow = (value: GraphAnchor | null) => replace && snapshot.state.session.head === replace.to && value?.id === replace.from ? { ...value, id: replace.to } : value;
      anchor.current = follow(anchor.current);
      // Content, not fingerprint: the fingerprint also covers status and index, so it moves on every stage.
      const content = operationContent(activeOperation);
      const operationChanged = operationSig.current !== content;
      operationSig.current = content;
      setOperation(previous => operationChanged || !previous ? activeOperation : previous);
      const { state: updated, status: working } = snapshot;
      const changed = reloadHistory || updated.fingerprint !== current.fingerprint;
      const workingChanged = working.fingerprint !== fingerprint.current;
      if (changed) {
        anchor.current = follow(graph.current?.anchor() ?? null);
        generation.current = snapshot.generation;
        installHistory(snapshot.commits, snapshot.cursor);
        if (!mutationLock.current && !messageEditing.current && !replace && updated.session.head && updated.session.head !== current.session.head && selectedRef.current === current.session.head && navigation.current === startedNavigation) {
          setSelected(updated.session.head);
          jumpTo.current = updated.session.head;
          anchor.current = null;
        }
      }
      if (workingChanged && !anchor.current) anchor.current = follow(graph.current?.anchor() ?? null);
      session.current = updated;
      if (changed || force) setState(updated);
      if (changed || workingChanged || force) setStatus(working);
      fingerprint.current = working.fingerprint;
      if (changed) setStateRevision(value => value + 1);
      // A partial fingerprint cannot detect edits to an existing untracked file.
      if (changed || workingChanged || operationChanged || force || working.warning) setRevision(value => value + 1);
      setError('');
      setBlocked(false);
    } catch (e) { if (token === epoch.current) setError(errorMessage(e)); if (force) throw e; }
    finally { if (token === epoch.current) lock.current = false; }
  }, []);
  /** After a stage/unstage/discard only the working tree can have changed, so read
   * status alone (about 3 git processes) instead of the whole snapshot. HEAD moving
   * under us falls back to the full refresh. Same lock and error contract as `refresh(true)`. */
  const refreshStatus = useCallback(async () => {
    const current = session.current;
    if (!current) return;
    await waitForReads(() => session.current?.session.handle === current.session.handle);
    if (session.current?.session.handle !== current.session.handle) throw new Error('Repository session changed.');
    const token = epoch.current; lock.current = true;
    let moved = false;
    try {
      const working = await native<RepositoryStatus>('repository_status', { handle: current.session.handle });
      if (token !== epoch.current) return;
      if (working.head !== current.session.head || working.headRef !== current.session.headRef) moved = true;
      else {
        if (working.fingerprint !== fingerprint.current && !anchor.current) anchor.current = graph.current?.anchor() ?? null;
        fingerprint.current = working.fingerprint;
        setStatus(working); setRevision(value => value + 1);
        setError(''); setBlocked(false);
      }
    } catch (e) { if (token === epoch.current) setError(errorMessage(e)); throw e; }
    finally { if (token === epoch.current) lock.current = false; }
    if (moved) await refresh(true);
  }, [refresh]);
  // Refresh once when this tab becomes the active one again: the background
  // poll and focus listener are both gated on `active` below, so a tab left
  // open in the background can otherwise show stale ahead/behind, refs, and
  // operation state until the next successful write happens in it.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      if (!lock.current && !mutationLock.current) {
        changeRefresher.current?.clear();
        void refresh().then(() => autoFetchRef.current());
      } else changeRefresher.current?.request();
    }
    wasActive.current = active;
  }, [active, refresh]);
  async function mutate(mutation: RepositoryMutation): Promise<MutationOutcome> {
    const write = beginWrite();
    if (!write) return { error: 'Repository mutations are blocked. Wait for the operation or refresh successfully.' };
    const { current, isCurrent } = write;
    try {
      // Let an already-running read finish, then exclude polling/paging until the
      // write AND its required refresh complete. No dropped post-write reloads.
      await waitForReads(isCurrent);
      const outcome = await writeAndRefresh(current.session.handle, mutation, written => {
        if (mutation.kind === 'amend') return refresh(true, written.oid && !written.error ? { from: mutation.expectedHead, to: written.oid } : undefined);
        return mutation.kind === 'commit' ? refresh(true) : refreshStatus();
      }, isCurrent);
      if (outcome.refreshError && isCurrent()) setBlocked(true);
      return outcome;
    } finally { endMutation(isCurrent); }
  }
  /** Selects and reveals the amended HEAD. Not a user navigation: it must not advance the navigation counter. */
  function followAmendedHead(id: string) {
    if (!history.current.some(commit => commit.id === id)) return;
    setSelected(id); jumpTo.current = id; setRevealTick(value => value + 1);
  }
  /** Rewrites the message of the commit the inspector's editor was opened on, which must still be HEAD on the
   * same branch. It never retargets: any mismatch is an explicit error and the draft stays with the editor. */
  async function editHeadMessage({ oid, headRef, message }: { oid: string; headRef: string; message: string }): Promise<MutationOutcome> {
    const current = session.current;
    const working = statusRef.current;
    if (!current) return { error: 'No repository is open.' };
    if (isDemoHandle(current.session.handle)) return { error: 'Editing commit messages is not available in the demo workspace.' };
    if (current.session.head !== oid || current.session.headRef !== headRef) return { error: 'HEAD changed since editing started, so the message was not saved. Your draft is kept.' };
    if (!working || working.head !== oid || working.headRef !== headRef) return { error: 'The working-tree status is not current for this commit. Wait for the refresh to finish and try again.' };
    if (working.warning) return { error: working.warning };
    const handle = current.session.handle;
    const generation = navigation.current;
    // Expectations are read now, after the target, branch and session were validated, not when the editor opened.
    const outcome = await mutate({ kind: 'amend', message, expectedHead: oid, expectedHeadRef: headRef, expectedStatusFingerprint: fingerprint.current, messageOnly: true, requireUnpushed: true });
    const settled = !!outcome.oid && !outcome.error && !outcome.refreshError && !outcome.superseded;
    if (settled && session.current?.session.handle === handle && selectedRef.current === oid && navigation.current === generation) followAmendedHead(outcome.oid!);
    return outcome;
  }
  async function operationWrite(command: string, args: Record<string, unknown>) {
    const write = beginWrite();
    if (!write) throw new Error('Repository mutations are blocked. Refresh successfully before retrying.');
    const { current, isCurrent } = write;
    try {
      await waitForReads(isCurrent);
      if (!isCurrent()) throw new Error('Repository session changed.');
      const outcome = await operationAndRefresh(current.session.handle, command, args, () => refresh(true), isCurrent);
      if (outcome.superseded) throw new Error('Repository session changed.');
      if (outcome.notice) setNotice(outcome.notice);
      if (outcome.refreshError) setBlocked(true);
      if (outcome.error || outcome.refreshError) throw writeFailure(outcome);
    } finally { endMutation(isCurrent); }
  }
  async function switchBranch(ref: string) {
    const current = session.current;
    const target = current?.refs.find(item => item.fullName === ref && (item.kind === 'local' || (item.kind === 'remote' && ref.startsWith('refs/remotes/origin/') && ref !== 'refs/remotes/origin/HEAD')));
    const localRef = ref.replace(/^refs\/remotes\/origin\//, 'refs/heads/');
    if (!current || !target || switchPending.current) return;
    if (localRef === current.session.headRef) {
      if (target.kind === 'remote' && !mutationLock.current && !blockedRef.current && (target.commitId !== current.session.head || statusRef.current?.entries.some(entry => !entry.untracked))) setOriginReset(ref);
      return;
    }
    const branchName = localRef.replace(/^refs\/heads\//, '');
    if (mutationLock.current || blockedRef.current) { setBlockedSwitch({ branch: target.name, ref, oid: target.commitId, reason: blockedRef.current ? 'Refresh the repository before another write.' : 'Another repository operation is running. Wait for it to finish.' }); return; }
    switchPending.current = true;
    const token = epoch.current;
    try {
      // Working changes travel with the switch; overlapping ones become conflicts for the editor.
      const request = await captureOperation(current.session.handle, { kind: 'switchBranch', branch: ref, carryChanges: true });
      if (epoch.current !== token || session.current?.session.handle !== current.session.handle) return;
      await operationWrite('repository_run_operation', { request });
      if (epoch.current !== token) return;
      const after = await native<OperationState>('repository_operation_state', { handle: current.session.handle });
      if (epoch.current !== token) return;
      if (after.conflicts.length) { setNotice(`Switched to ${branchName} with conflicts to resolve.`); setConflictPath(after.conflicts[0]); }
      else setNotice(`Switched to ${branchName}.`);
    } catch (error) {
      if (epoch.current === token) setBlockedSwitch({ branch: target.name, ref, oid: target.commitId, reason: errorMessage(error) });
    } finally { switchPending.current = false; }
  }
  /** Same write+refresh lifecycle as `operationWrite`, for the remote/stash
   * IPC contract, which returns Git report text instead of a void result.
   * Callers summarize successful reports for this tab's notifications. */
  async function remoteWrite(command: string, args: Record<string, unknown>, options: { quiet?: boolean; reloadHistory?: boolean } = {}): Promise<string> {
    // Background fetch only moves remote-tracking refs: it must not block local writes such as switching branches.
    const holdsLock = !options.quiet;
    const write = beginWrite(holdsLock);
    if (!write) throw new Error('Repository mutations are blocked. Refresh successfully before retrying.');
    const { current, isCurrent } = write;
    const kind = (args.action as { kind?: string } | undefined)?.kind;
    const fetching = command === 'repository_remote_action' && isFetchingAction(args.action);
    // Background fetch reports through the toolbar's fetch status instead of
    // clearing or replacing an error banner the user has not dismissed yet.
    if (!options.quiet) setActionError('');
    if (fetching) { lastFetchAttempt.current = Date.now(); setFetchStatus({ kind: 'fetching', since: Date.now() }); }
    try {
      await waitForReads(isCurrent);
      if (!isCurrent()) throw new Error('Repository session changed.');
      const outcome = await remoteAndRefresh(current.session.handle, command, args, () => refresh(true, undefined, [], options.reloadHistory), isCurrent);
      if (outcome.superseded) throw new Error('Repository session changed.');
      if (fetching && isCurrent()) {
        // A failed pull may have fetched and then refused to integrate; only a
        // failed fetch is a fetch failure.
        if (!outcome.error) setFetchStatus({ kind: 'fetched', at: Date.now() });
        else if (kind !== 'pull') setFetchStatus({ kind: 'failed', at: Date.now(), message: outcome.error });
        else setFetchStatus(previous => previous.kind === 'fetching' ? { kind: 'idle' } : previous);
      }
      if (outcome.refreshError) setBlocked(true);
      if (outcome.error || outcome.refreshError) throw Object.assign(writeFailure(outcome), { writeSucceeded: !outcome.error });
      return outcome.output ?? '';
    } catch (e) {
      // A stash/publish dialog can close while its write continues. Keep errors
      // on the originating pane even after that dialog has been unmounted.
      if (isCurrent()) {
        if (!options.quiet) setActionError(errorMessage(e));
        if (fetching) setFetchStatus(previous => previous.kind === 'fetching' ? { kind: 'failed', at: Date.now(), message: errorMessage(e) } : previous);
      }
      throw e;
    } finally { if (holdsLock) endMutation(isCurrent); }
  }
  async function stashAction(action: StashActionRequest) {
    try { setNotice(stashSuccessMessage(action, await remoteWrite('repository_stash_action', { action }))); }
    catch { /* remoteWrite shows the error on this pane. */ }
  }
  async function speedUpHistory() {
    const handle = session.current?.session.handle;
    if (!handle || commitGraphLock.current) return;
    const token = epoch.current;
    const isCurrent = () => token === epoch.current && session.current?.session.handle === handle;
    commitGraphLock.current = true; setCommitGraphBusy(true); setActionError('');
    try {
      const outcome = await remoteAndRefresh(handle, 'repository_write_commit_graph', {}, async () => {
        // The long write owns no pane mutation lock. Reconcile once ordinary
        // writes settle, then use the normal read lock for a fresh history walk.
        while ((lock.current || mutationLock.current) && isCurrent()) await new Promise(resolve => setTimeout(resolve, 25));
        if (isCurrent()) await refresh(true, undefined, [], true);
      }, isCurrent);
      if (!isCurrent()) return;
      if (outcome.error || outcome.refreshError) setActionError([outcome.error, outcome.refreshError && `Refresh failed: ${outcome.refreshError}`].filter(Boolean).join('\n'));
      else setNotice('History accelerated with a commit-graph. Refs and working files are unchanged.');
    } finally {
      if (isCurrent()) { commitGraphLock.current = false; setCommitGraphBusy(false); setCommitGraphRevision(value => value + 1); }
    }
  }
  /** The last routine refresh, so an SSH session polls on its own slower cadence. */
  const lastRefresh = useRef(0);
  const remoteWriteRef = useRef(remoteWrite);
  remoteWriteRef.current = remoteWrite;
  /** Fetches the focused tab's remote when due. Never runs for a hidden tab or
   * window, and skips (rather than queues behind) any read or write in flight;
   * the periodic check retries shortly afterwards. */
  const autoFetch = useCallback(() => {
    if (document.hidden || !activeRef.current || !session.current?.remotes.length) return;
    if (!backgroundFetchAllowed(session.current.session.location.kind)) return;
    if (lock.current || mutationLock.current || blockedRef.current) return;
    if (!autoFetchDue(lastFetchAttempt.current, Date.now())) return;
    void remoteWriteRef.current('repository_remote_action', { action: { kind: 'backgroundFetch' } }, { quiet: true }).catch(() => {});
  }, []);
  autoFetchRef.current = autoFetch;
  const handle = state?.session.handle;
  useEffect(() => {
    lastFetchAttempt.current = null; lastRefresh.current = 0; setFetchStatus({ kind: 'idle' });
    if (handle) autoFetch();
  }, [handle, autoFetch]);
  /** True while the native watcher reports this session's changes; polling is then only a safety net. */
  const watching = useRef(false);
  useEffect(() => {
    watching.current = false;
    if (!handle || isDemoHandle(handle) || !watchSupported(session.current?.session.location.kind ?? location.kind)) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const changes = createChangeRefresher({
      visible: () => !document.hidden && activeRef.current,
      busy: () => lock.current || mutationLock.current,
      run: () => { lastRefresh.current = Date.now(); return refresh(); },
    });
    changeRefresher.current = changes;
    const visibility = () => changes.flush();
    document.addEventListener('visibilitychange', visibility);
    void (async () => {
      try {
        // Subscribe before watching so no change between the two is missed.
        const stop = await subscribeNative<{ handle: string }>('repository_changed', payload => { if (payload.handle === handle) changes.request(); });
        if (disposed) { stop(); return; }
        unlisten = stop;
        const watch = await native<WatchStatus>('repository_watch', { handle });
        // One catch-up read covers changes between the opening snapshot and the watch.
        if (!disposed && watch?.active === true) { watching.current = true; changes.request(); }
      } catch { /* The routine poll keeps running. */ }
    })();
    return () => { disposed = true; watching.current = false; changeRefresher.current = null; changes.dispose(); unlisten?.(); document.removeEventListener('visibilitychange', visibility); };
  }, [handle, location.kind, refresh]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden || !activeRef.current) return;
      const elapsed = Date.now() - lastRefresh.current;
      if (elapsed < routineRefreshInterval(session.current?.session.location.kind ?? 'native', watching.current)) return;
      lastRefresh.current = Date.now();
      void refresh();
    }, 5000);
    const fetchTimer = setInterval(autoFetch, AUTO_FETCH_CHECK);
    const focus = () => { if (activeRef.current) void refresh().then(autoFetch); };
    window.addEventListener('focus', focus);
    return () => { clearInterval(timer); clearInterval(fetchTimer); window.removeEventListener('focus', focus); };
  }, [refresh, autoFetch]);
  async function load(reveal?: string) {
    if (!session.current || lock.current || mutationLock.current) return;
    const token = epoch.current; const request = ++revealToken.current; lock.current = true; setBusy(true); setError('');
    try {
      let items = history.current;
      while (nextCursor.current && (!reveal || !historyIds.current.has(reveal))) {
        const page = await native<HistoryPage>('repository_history', { handle: session.current.session.handle, cursor: nextCursor.current, limit: 200, query: {} });
        if (token !== epoch.current) return;
        if (page.generation !== generation.current) throw new Error('History changed while paging. Refresh to load a consistent history.');
        if (page.cursor === nextCursor.current) throw new Error('History cursor did not advance. Refresh and retry.');
        items = appendHistoryPage(items, page.commits, historyIds.current);
        installHistory(items, page.cursor, true);
        if (request !== revealToken.current) return;
        if (!reveal) break;
      }
      if (reveal) {
        if (historyIds.current.has(reveal)) { setSelected(reveal); jumpTo.current = reveal; setCommits([...items]); }
        else setNotice(`Commit ${reveal.slice(0, 12)} is outside available history${session.current.session.shallow ? ' (shallow boundary)' : ''}.`);
      }
    } catch (e) { if (token === epoch.current) setError(errorMessage(e)); }
    finally { if (token === epoch.current) { lock.current = false; setBusy(false); } }
  }
  function reveal(id: string) {
    navigation.current++;
    setSearchView('graph');
    setNotice('');
    setActiveDiff(null);
    if (id === WORKING_ID) {
      setSelected(WORKING_ID);
      setInspectorOpen(true);
      // Row 0 can be above a scrolled list; revealing it must show it.
      graph.current?.scrollTo(0);
      return;
    }
    if (historyIds.current.has(id)) {
      setSelected(id);
      jumpTo.current = id;
      setRevealTick(value => value + 1);
    } else {
      void load(id);
    }
  }
  function updateWorkingDisclosure(update: WorkingDisclosureUpdate) {
    const handle = state?.session.handle;
    if (!handle) return;
    setWorkingDisclosure(current => ({ handle, value: update(current?.handle === handle ? current.value : DEFAULT_WORKING_DISCLOSURE) }));
  }
  // The stash record's second parent is Git's index commit: it never appears in
  // history, so the graph branches the stash from the commit it was taken from.
  const stashOids = useMemo(() => new Set(state?.refs.filter(ref => ref.kind === 'stash').map(ref => ref.commitId) ?? []), [state?.refs]);
  const baseGraphCommits = useMemo(() => commits.map(commit => graphCommit(commit, stashOids.has(commit.id))), [commits, stashOids]);
  const graphCommits = useMemo(() => {
    // Never attach live working status to a different pinned HEAD. Only the working
    // row is rebuilt when status changes; loaded history is not remapped again.
    if (status?.entries.length && status.head === state?.session.head && status.headRef === state?.session.headRef) {
      return [graphCommit({ id: WORKING_ID, parents: status.head ? [status.head] : [], subject: `Working changes · ${status.entries.length} paths`, author: 'Working tree', email: '', timestamp: 0 }), ...baseGraphCommits];
    }
    return baseGraphCommits;
  }, [baseGraphCommits, status?.entries.length, status?.head, status?.headRef, state?.session.head, state?.session.headRef]);
  const { layout, count: layoutCount, error: layoutError } = useGraphLayout(graphCommits);
  useLayoutEffect(() => { if (anchor.current && graphCommits.slice(0, layoutCount).some(commit => commit.id === anchor.current?.id)) { graph.current?.restore(anchor.current); anchor.current = null; } if (jumpTo.current) { const row = graphCommits.slice(0, layoutCount).findIndex(commit => commit.id === jumpTo.current); if (row >= 0) { graph.current?.scrollTo(row); jumpTo.current = null; } } }, [graphCommits, layoutCount, revealTick]);
  const filtering = !!(text || branch || since || until || path);
  useEffect(() => { setSearchView('results'); }, [text, branch, since, until, path]);
  function clearFilters() { setText(''); setBranch(''); setSince(''); setUntil(''); setPath(''); }
  /** Key of the last search whose result was delivered, so returning to a tab does not repeat a finished search. */
  const deliveredSearch = useRef('');
  useEffect(() => {
    const queryKey = JSON.stringify([state?.session.handle, text, branch, since, until, path]);
    let live = true;
    if (lastSearchQuery.current !== queryKey) { setResult(null); lastSearchQuery.current = queryKey; deliveredSearch.current = ''; }
    const runKey = JSON.stringify([queryKey, stateRevision, searchRetry]);
    const skip = !state || !filtering || !active || deliveredSearch.current === runKey;
    // A hidden tab starts nothing; its pending filter runs when it becomes active again.
    if (active || !filtering) { setSearchError(''); setSearchBusy(filtering && !!state && deliveredSearch.current !== runKey); }
    if (skip || !state) return;
    const handle = state.session.handle;
    let inFlight = false;
    const timer = setTimeout(() => {
      inFlight = true;
      native<SearchResult>('repository_search', { handle, query: { text, ...(branch ? { branch } : {}), ...(since ? { since } : {}), ...(until ? { until } : {}), ...(path ? { path } : {}) } })
        .then(value => { if (live) { deliveredSearch.current = runKey; setResult(value); } })
        .catch(e => { if (live && !isCancelledSearch(e)) setSearchError(errorMessage(e)); })
        .finally(() => { inFlight = false; if (live) setSearchBusy(false); });
    }, 250);
    return () => {
      live = false; clearTimeout(timer);
      if (inFlight) native('repository_cancel_search', { handle }).catch(() => {});
    };
    // History changes arrive via stateRevision, not the working-tree `revision`.
  }, [state?.session.handle, text, branch, since, until, path, filtering, stateRevision, searchRetry, active]);
  const matches = useMemo(() => result ? new Set(result.commits.map(commit => commit.id)) : null, [result]);
  function openMenu(context: ActionContext, x: number, y: number, trigger: HTMLElement) { setMenuTarget({ context, x, y, trigger }); }
  function finishBranchDelete(result: BranchDeleteResult) {
    setNotice(branchDeleteMessage(result));
    const removed = [['deleted', 'unverified'].includes(result.local?.status ?? '') ? deleteBranch?.target.localOid : undefined, ['deleted', 'unverified'].includes(result.origin?.status ?? '') ? deleteBranch?.target.originOid : undefined].filter((oid): oid is string => !!oid);
    forgetRemovedSelection(removed);
  }
  function finishFolderDelete(request: BranchBatchDeleteRequest, result: BranchBatchDeleteResult) {
    setNotice(branchBatchDeleteMessage(result));
    forgetRemovedSelection(branchBatchRemovedOids(request, result));
  }
  function forgetRemovedSelection(removed: string[]) {
    if (selectedRef.current && removed.includes(selectedRef.current) && !history.current.some(commit => commit.id === selectedRef.current)) { const fallback = session.current?.session.head ?? ''; selectedRef.current = fallback; setSelected(fallback); }
    if (anchor.current && removed.includes(anchor.current.id) && !history.current.some(commit => commit.id === anchor.current?.id)) anchor.current = null;
  }
  function compareWithCurrent(oid: string) { setBase(state?.session.head ?? ''); setTarget(oid); setInspectorOpen(true); setMenuTarget(null); setActionContext(null); }
  function setComparison(oid: string, side: 'base' | 'target') { (side === 'base' ? setBase : setTarget)(oid); reveal(oid); setInspectorOpen(true); setMenuTarget(null); }
  async function copyMenuValue(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setNotice(`${label} copied`); }
    catch { setActionError('Clipboard unavailable. Copy the text manually instead.'); }
    setMenuTarget(null);
  }
  async function runMenuRemote(action: RemoteActionRequest) {
    setMenuTarget(null);
    const currentBranch = session.current?.session.headRef?.replace(/^refs\/heads\//, '');
    try { const output = await remoteWrite('repository_remote_action', { action }); setNotice(remoteSuccessMessage(action, output, currentBranch)); }
    catch (e) { setActionError(errorMessage(e)); }
  }
  async function pushFromMenu(ref: string) {
    setMenuTarget(null);
    const current = session.current;
    if (!current || !ref.startsWith('refs/heads/')) return;
    const branch = ref.replace(/^refs\/heads\//, '');
    try {
      const info = await native<SyncInfo>('repository_sync_info', { handle: current.session.handle, branch });
      if (session.current !== current || info.branch !== branch) throw new Error('Branch changed. Open its menu again before pushing.');
      if (current.session.headRef === ref) {
        if (needsPublish(info)) setPublishInfo(info);
        else await runMenuRemote({ kind: 'push', source: branch });
        return;
      }
      const action = branchPushRequest(branch, info);
      if (!action) throw new Error('Branch changed. Open its menu again before pushing.');
      await runMenuRemote(action);
    } catch (e) { setActionError(errorMessage(e)); }
  }
  /** Runs one reviewed branch deletion under the mutation lock, then refreshes. When the write itself throws, `ifWriteFails`
   * reports every target as failed (or unverified), so the dialog never loses what happened. */
  async function branchDeleteWrite<Result>(command: string, request: unknown, ifWriteFails: (failed: (target: 'local' | 'origin') => BranchDeleteTargetResult) => Result, removedOids: (result: Result) => string[]): Promise<{ result: Result; refreshError?: string }> {
    const write = beginWrite();
    if (!write) throw new Error('Repository mutations are blocked. Refresh successfully before retrying.');
    const { current, isCurrent } = write;
    let result: Result;
    let writeError: unknown;
    let refreshError = '';
    try {
      await waitForReads(isCurrent);
      if (!isCurrent()) throw new Error('Repository session changed.');
      try { result = await native<Result>(command, { handle: current.session.handle, request }); }
      catch (error) {
        writeError = error;
        const details = typeof error === 'object' && error !== null && 'code' in error && 'message' in error
          ? { code: String(error.code), message: String(error.message) }
          : { code: 'error', message: errorMessage(error) };
        result = ifWriteFails(target => ({ target, status: details.code === 'mutationUnverified' ? 'unverified' : 'failed', error: details, note: null }));
      }
      if (!isCurrent()) throw new Error('Repository session changed.');
      try { await refresh(true, undefined, removedOids(result)); }
      catch (error) { refreshError = errorMessage(error); setBlocked(true); }
      if (writeError && !refreshError) setActionError(errorMessage(writeError));
      return { result, ...(refreshError ? { refreshError } : {}) };
    } finally { endMutation(isCurrent); }
  }
  const deleteBranchesWrite = (request: BranchBatchDeleteRequest): Promise<BranchBatchDeleteExecution> => branchDeleteWrite<BranchBatchDeleteResult>(
    'repository_delete_branches', request,
    failed => ({ branches: request.branches.map(item => ({ branch: item.branch, local: request.deleteLocal ? failed('local') : null, origin: request.deleteOrigin ? failed('origin') : null })) }),
    result => branchBatchRemovedOids(request, result));
  const deleteBranchWrite = (request: BranchDeleteRequest): Promise<BranchDeleteExecution> => branchDeleteWrite<BranchDeleteResult>(
    'repository_delete_branch', request,
    failed => ({ local: request.deleteLocal ? failed('local') : null, origin: request.deleteOrigin ? failed('origin') : null }),
    result => [['deleted', 'unverified'].includes(result.local?.status ?? '') ? request.expectedLocalOid : undefined, ['deleted', 'unverified'].includes(result.origin?.status ?? '') ? request.expectedOriginOid : undefined].filter((oid): oid is string => !!oid));
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (document.querySelector('dialog[open]')) return;
      const editable = event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
      if (event.key === '/' && !editable) { event.preventDefault(); search.current?.focus(); }
    };
    window.addEventListener('keydown', keyboard); return () => window.removeEventListener('keydown', keyboard);
  }, []);
  const filters = <div className="native-filters">
    <div className="filter-primary">
      <div className="search-field">
        <Icons.Search size={14} aria-hidden="true" />
        <input ref={search} aria-label="Search full history" placeholder="Search commits…" value={text} onChange={event => setText(event.target.value)} />
        {text ? <button className="icon-button sm" aria-label="Clear search" onClick={() => setText('')}><Icons.X size={13} /></button> : <kbd>/</kbd>}
      </div>
      <select aria-label="Branch scope" title={branch ? state?.refs.find(ref => ref.fullName === branch)?.name ?? branch : 'All branches'} value={branch} onChange={event => setBranch(event.target.value)}>
        <option value="">All branches</option>
        {state?.refs.filter(ref => ref.kind !== 'stash').map(ref => <option key={ref.fullName} value={ref.fullName}>{ref.name}</option>)}
      </select>
      <button className="head-button" title="Jump to HEAD" disabled={busy || !state?.session.head} onClick={() => state?.session.head && reveal(state.session.head)}><Icons.LocateFixed size={15} />HEAD</button>
    </div>
    <div className="filter-secondary">
      <details><summary>Date &amp; path{(since || until || path) && <span className="count">Active</span>}</summary>
        <div className="filter-disclosure">
          <label>Since <input type="date" value={since} onChange={event => setSince(event.target.value)} /></label>
          <label>Until <input type="date" value={until} onChange={event => setUntil(event.target.value)} /></label>
          <label className="path-filter">Path <input aria-label="Filter path" placeholder="src/components/" value={path} onChange={event => setPath(event.target.value)} /></label>
        </div>
      </details>
      {filtering && <button className="text-button" onClick={clearFilters}>Clear filters</button>}
    </div>
  </div>;
  function paletteCommands(): PaletteCommand[] {
    if (!state) return workspaceCommands;
    const writeBlocked = mutationBusy || mutationBlocked;
    const { head, headRef } = state.session;
    const repo: PaletteCommand[] = [
      { ...commitGraphCommand(() => void speedUpHistory(), !state || commitGraphBusy), icon: <Icons.Clock3 size={15} /> },
      { id: 'fetch', group: 'Repository', label: 'Fetch', icon: <Icons.RefreshCw size={15} />, disabled: writeBlocked, run: () => void runMenuRemote({ kind: 'fetch' }) },
      { id: 'pull', group: 'Repository', label: 'Pull', icon: <Icons.Download size={15} />, disabled: writeBlocked || !headRef, run: () => void runMenuRemote({ kind: 'pull', pullMode: DEFAULT_PULL_MODE }) },
      { id: 'push', group: 'Repository', label: 'Push', icon: <Icons.Upload size={15} />, disabled: writeBlocked || !headRef, run: () => { if (headRef) void pushFromMenu(headRef); } },
      { id: 'new-branch', group: 'Repository', label: 'New branch…', icon: <Icons.GitBranchPlus size={15} />, disabled: writeBlocked, run: () => setActionContext({ oid: head ?? '', ref: headRef ?? undefined, initial: 'createBranch' }) },
      { id: 'switch-branch', group: 'Repository', label: 'Switch branch…', icon: <Icons.GitBranch size={15} />, disabled: writeBlocked, run: () => setActionContext({ oid: head ?? '', initial: 'switchBranch' }) },
      { id: 'stash', group: 'Repository', label: 'Stash…', icon: <Icons.Archive size={15} />, disabled: writeBlocked, run: () => setStashOpen(true) },
      { id: 'working', group: 'Repository', label: 'Show working changes', icon: <Icons.FileDiff size={15} />, disabled: !status?.entries.length, run: () => reveal(WORKING_ID) },
      { id: 'search', group: 'Repository', label: 'Search history', hint: '/', icon: <Icons.Search size={15} />, run: () => requestAnimationFrame(() => search.current?.focus()) },
      { id: 'refresh', group: 'Repository', label: 'Refresh', icon: <Icons.RefreshCw size={15} />, disabled: busy, run: () => void refresh() },
      ...(head ? [{ id: 'copy-head', group: 'Repository', label: 'Copy HEAD commit SHA', hint: head.slice(0, 7), icon: <Icons.Copy size={15} />, run: () => void copyMenuValue(head, 'Commit SHA') }] : []),
    ];
    const branches = state.refs.filter(ref => ref.kind === 'local' && ref.fullName !== headRef).map(ref => ({ id: `switch:${ref.fullName}`, group: 'Switch to branch', label: `Switch to ${ref.name}`, icon: <Icons.Laptop size={15} />, disabled: writeBlocked, run: () => void switchBranch(ref.fullName) }));
    const goTo = state.refs.filter(ref => ref.kind !== 'local').map(ref => ({ id: `goto:${ref.fullName}`, group: 'Go to', label: `Go to ${ref.kind === 'stash' ? 'latest stash' : ref.name}`, hint: ref.kind, icon: ref.kind === 'tag' ? <Icons.Tag size={15} /> : ref.kind === 'stash' ? <Icons.Archive size={15} /> : <Icons.Globe2 size={15} />, run: () => reveal(ref.commitId) }));
    return [...repo, ...branches, ...goTo, ...workspaceCommands];
  }
  const image = activeDiff?.diff?.image;
  const textDiff = activeDiff?.diff && <DiffPreview
    diff={activeDiff.diff}
    split={split}
    hunkAction={activeDiff.hunkAction}
    busy={mutationBusy || mutationBlocked || activeDiff.busy}
    onHunk={activeDiff.onHunk}
  />;
  return <>
    {active && paletteOpen && <CommandPalette commands={paletteCommands()} onClose={onClosePalette} />}
    {state && <RepositoryToolbar handle={state.session.handle} active={active} stateRevision={stateRevision} busy={mutationBusy || mutationBlocked} pickCount={pickOrder.length} pickMode={pickMode}
      onCreateBranch={() => setActionContext({ oid: state.session.head ?? '', ref: state.session.headRef ?? undefined, initial: 'createBranch' })}
      onSwitchBranch={() => setActionContext({ oid: state.session.head ?? '', initial: 'switchBranch' })}
      onCherryPick={() => setActionContext({ oid: pickOrder[0], commits: pickOrder, initial: 'cherryPick' })}
      onClearPick={() => { setPickMode(false); setPickOrder([]); }}
      onStartPickMode={() => setPickMode(true)}
      selectedOid={selected === WORKING_ID ? '' : selected}
      onRefresh={() => void refresh()}
      onWrite={remoteWrite}
      fetchStatus={fetchStatus}
      notify={setNotice} />}
    {active && <>
      {state && !state.session.shallow && <CommitGraphNotice key={state.session.handle} handle={state.session.handle} repositoryKey={sessionKey(location, state.session)} active={active} firstPageMs={firstHistoryPageMs} busy={commitGraphBusy} revision={commitGraphRevision} onRun={() => void speedUpHistory()} />}
      {commitGraphBusy && <Toast tone="progress">Speeding up history… Writing commit-graph and changed-path filters.</Toast>}
      {actionError && <Toast tone="error" onDismiss={() => setActionError('')}>{actionError}</Toast>}
      {error && <Toast tone="error" action={<button className="secondary-button" disabled={busy} onClick={() => state ? void refresh() : void open()}>Retry</button>}>{error}</Toast>}
      {busy && !state && <Toast tone="progress">Opening {locationLabel(location)}…{location.kind === 'wsl' && ' A stopped WSL distribution can take a few seconds to start.'}{location.kind === 'ssh' && ' Connecting over SSH; a sleeping host can take a few seconds.'}</Toast>}
      {notice && <Toast onDismiss={() => setNotice('')}>{notice}</Toast>}
      {layoutError && <Toast tone="error">Graph layout is unavailable: {layoutError}. Rows remain navigable.</Toast>}
      {state && selected && selected !== WORKING_ID && !result?.commits.some(commit => commit.id === selected) && !commits.some(commit => commit.id === selected) && <Toast action={cursor && <button className="secondary-button" disabled={busy} onClick={() => reveal(selected)}>Reveal</button>}>Selected commit {selected.slice(0, 12)} is {cursor ? 'outside the loaded history' : 'no longer reachable from the current references'}. Its inspector remains open by object ID.</Toast>}
    </>}
    {mutationBlocked && <div className="operation-banner" role="alert">Refresh failed after a write. Further writes are blocked until a successful refresh.<button className="secondary-button compact" onClick={() => void refresh()}>Refresh now</button></div>}
    {status?.warning && <div className="operation-banner" role="status">{status.warning}</div>}
    {state && operation && (operation.kind !== 'none' || !!operation.conflicts.length) && <div className="operation-banner" role="status"><strong>{operation.label || operation.kind}</strong><span>{operation.current} {operation.incoming && `← ${operation.incoming}`}{operation.step !== null && ` · Step ${operation.step}${operation.total !== null ? ` / ${operation.total}` : ''}`}</span>{(['continue', 'skip', 'abort'] as const).map(kind => <button key={kind} className="secondary-button compact" disabled={mutationBusy || mutationBlocked || operation.kind === 'unsupported' || (kind === 'continue' && !operation.canContinue) || (kind === 'skip' && !operation.canSkip)} onClick={() => setActionContext({ oid: state.session.head ?? '', initial: kind })}>{kind === 'continue' ? 'Continue' : kind === 'skip' ? 'Skip' : 'Abort'}</button>)}{operation.conflicts.map(path => <button key={path} className="secondary-button compact" onClick={() => setConflictPath(path)}>Resolve {path}</button>)}</div>}
    {!state ? <main className="repo-skeleton" aria-busy={!error}>
      <div className="skeleton-sidebar" aria-hidden="true">{[70, 45, 90, 60, 80, 50].map((w, i) => <span key={i} className="skeleton" style={{ width: `${w}%` }} />)}</div>
      <div className="skeleton-history">
        <p role="status"><strong>{locationLabel(location)}</strong>{error ? 'This repository could not be opened. Use Retry once the problem is resolved.' : 'Reading repository state…'}</p>
        {!error && Array.from({ length: 12 }, (_, i) => <div key={i} className="skeleton-row" aria-hidden="true" style={{ animationDelay: `${i * 60}ms` }}><span className="skeleton-node" style={{ marginLeft: `${[0, 18, 0, 36, 18, 0][i % 6]}px` }} /><span className="skeleton" style={{ width: `${40 + ((i * 37) % 45)}%` }} /><span className="skeleton" style={{ width: 70 }} /></div>)}
      </div>
    </main> : <main className="workspace">
        {sidebarOpen && <><NativeSidebar selectedId={selected} onHoverRef={setHoverRef} worktreeRefs={worktreeRefs} sections={settings.sidebarSections} onSectionsChange={sidebarSections => updateSettings({ sidebarSections })} state={state} commits={commits} filters={filters} busy={busy} reveal={reveal} switchBranch={ref => void switchBranch(ref)} openMenu={openMenu} onAction={setActionContext} folderOpen={folderOpen} onFolderOpen={(key, open) => setFolderOpen(current => ({ ...current, [key]: open }))} openFolderMenu={(folder, x, y, trigger) => setFolderMenu({ folder, x, y, trigger })} worktrees={<Worktrees session={state.session} stateRevision={stateRevision} active={active} busy={mutationBusy || mutationBlocked} onOpen={onOpenWorktree} onWrite={operationWrite} />} onStash={action => void stashAction(action)} /><PaneResizer label="Resize repository sidebar" width={sidebarWidth} onChange={setSidebarWidth} min={210} max={340} direction={1} /></>}
      <div className="workspace-main">
        {!sidebarOpen && filters}
        <div className="history-workspace">
          {activeDiff ? (
            <section className="diff-view-pane" aria-label={`Diff for ${activeDiff.path}`}>
              <div className="diff-view-header">
                <div className="diff-view-file">
                  <Icons.FileCode2 size={16} />
                  <span className="diff-view-filepath">{activeDiff.path}</span>
                  {activeDiff.group && <span className="badge" data-tone={GROUP_TONE[activeDiff.group]}>{activeDiff.group}</span>}
                </div>
                <div className="diff-view-actions">
                  {activeDiff.reviewSpec && activeDiff.diff?.path === activeDiff.path &&
                    activeDiff.reviewRevision === (activeDiff.group ? revision : stateRevision) &&
                    !activeDiff.busy && !activeDiff.loading && !activeDiff.error && !mutationBusy && !mutationBlocked && !error &&
                    <ReviewCheckpoint session={state.session} spec={activeDiff.reviewSpec} diff={activeDiff.diff} notify={setNotice} />}
                  {activeDiff.onToggleStage && (
                    <button className={`secondary-button diff-stage-btn ${activeDiff.isStaged ? 'unstage' : 'stage'}`} disabled={mutationBusy || mutationBlocked} onClick={activeDiff.onToggleStage}>
                      {activeDiff.isStaged ? 'Unstage File' : 'Stage File'}
                    </button>
                  )}
                  {(!image || image.sourceDiff) && <Segmented label="Diff layout" value={split ? 'split' : 'unified'} options={[['unified', 'Unified'], ['split', 'Split']]} onChange={value => setSplit(value === 'split')} />}
                  <button className="icon-button" aria-label="Close diff and show tree" title="Close diff" onClick={() => setActiveDiff(null)}>
                    <Icons.X size={17} />
                  </button>
                </div>
              </div>
              <div className="diff-view-body">
                {activeDiff.loading && <p className="diff-placeholder" role="status">Loading diff…</p>}
                {activeDiff.error && <p className="workflow-alert error" role="alert">{activeDiff.error}</p>}
                {!activeDiff.loading && (image
                  ? <ImagePreview key={JSON.stringify([activeDiff.group, activeDiff.path])} image={image}>{textDiff}</ImagePreview>
                  : textDiff)}
              </div>
            </section>
          ) : (
            <section className="history-pane" aria-label="Repository history">
              {filtering && <><div className="search-results-header"><span role="status"><strong>Search results</strong><small>{searchBusy ? 'Searching…' : searchError ? 'Search failed' : `${result?.commits.length ?? 0}${result?.truncated ? '+' : ''} matching commits`}</small></span><Segmented label="Search view" value={searchView} options={[[ 'results', 'Results' ], [ 'graph', 'Graph' ]]} onChange={setSearchView} /><button className="icon-button sm" aria-label="Close search and clear filters" onClick={clearFilters}><Icons.X size={15} /></button></div>
                <div className="search-results-container" hidden={searchView !== 'results'}><SearchResults result={result} loading={searchBusy} error={searchError} query={text} refs={state.refs} selected={selected} onSelect={id => { navigation.current++; setSelected(id); setActiveDiff(null); setInspectorOpen(true); }} onReveal={id => { setSearchView('graph'); requestAnimationFrame(() => reveal(id)); }} onRetry={() => setSearchRetry(value => value + 1)} onClear={clearFilters} /></div></>}
              <div className="search-history-container" hidden={filtering && searchView === 'results'}>
              {!graphCommits.length && <div className="empty-state"><Icons.GitCommitHorizontal size={28} /><h2>No commits yet</h2><p>This repository has no commits or working changes. Add files, stage them, and make your first commit.</p></div>}
                <HistoryGraph ref={graph} highlightRef={hoverRef} commits={graphCommits} layout={layout} refs={state.refs} worktreeRefs={worktreeRefs} selectedId={selected} head={state.session.head ?? ''} headRef={state.session.headRef} onActions={context => setActionContext(context)} onContextActions={openMenu} onSwitchBranch={ref => void switchBranch(ref)} pickOrder={pickOrder} onTogglePick={pickMode ? id => setPickOrder(order => toggleCommit(order, id)) : undefined} matches={matches} onSelect={id => reveal(id)} onLoadMore={() => void load()} onOpenDetails={() => setInspectorOpen(true)} theme={theme} hasMore={!!cursor} paging={busy} shallow={state.session.shallow} />
              </div>
            </section>
          )}
          {inspectorOpen && <>
            <PaneResizer label="Resize inspector" width={inspectorWidth} onChange={setInspectorWidth} min={INSPECTOR_MIN_WIDTH} max={INSPECTOR_MAX_WIDTH} />
            {selected === WORKING_ID || (!selected && (status?.entries.length ?? 0) > 0) ? (
              <aside className="working-inspector-sidebar">
                <WorkingChanges
                  key={state.session.handle}
                  session={state.session}
                  status={status}
                  revision={revision}
                  busy={mutationBusy}
                  mutationBlocked={mutationBlocked}
                  onMutation={mutate}
                  onRefresh={() => refresh(true)}
                  onResolve={setConflictPath}
                  activePath={activeDiff?.path ?? null}
                  onActiveDiffChange={setActiveDiff}
                  onClose={() => setInspectorOpen(false)}
                  disclosure={workingDisclosure?.handle === state.session.handle ? workingDisclosure.value : DEFAULT_WORKING_DISCLOSURE}
                  onDisclosureChange={updateWorkingDisclosure}
                />
              </aside>
            ) : (
              <NativeInspector
                key={state.session.handle}
                session={state.session}
                selected={selected}
                revision={revision}
                stateRevision={stateRevision}
                base={base}
                target={target}
                onJump={reveal}
                onBase={() => setBase(selected)}
                onTarget={() => setTarget(selected)}
                onSwap={() => { setBase(target); setTarget(base); }}
                onClear={() => { setBase(''); setTarget(''); }}
                onClose={() => setInspectorOpen(false)}
                activePath={activeDiff?.path ?? null}
                onActiveDiffChange={setActiveDiff}
                notify={setNotice}
                onEditMessage={editHeadMessage}
                onEditingChange={onMessageEditingChange}
                writeBlocked={mutationBusy || mutationBlocked}
                 authorAvatarMode={settings.authorAvatarMode}
              />
            )}
          </>}
        </div>
      </div>
    </main>}
    <footer className="statusbar"><span><button type="button" className="text-button" onClick={() => setActivityLogOpen(true)}><Icons.ScrollText size={13} /> Activity</button><span className="live-dot" /><span className="workspace-status">{mutationBusy ? 'Updating repository…' : isDemoHandle(state?.session.handle) ? 'Demo workspace · changes are simulated in memory' : 'Local workspace · automatic refresh'}</span></span><span className="status-keys"><span className="scale-control"><button className="icon-button sm" aria-label="Zoom out" disabled={scale === SCALES[0]} onClick={() => stepScale(-1)}><Icons.ZoomOut size={13} /></button><select className="scale-value" aria-label="Interface zoom" value={scale} onChange={event => changeScale(Number(event.target.value))}>{SCALES.map(s => <option key={s} value={s}>{s}%</option>)}</select><button className="icon-button sm" aria-label="Zoom in" disabled={scale === SCALES[SCALES.length - 1]} onClick={() => stepScale(1)}><Icons.ZoomIn size={13} /></button></span><button className="text-button" disabled={!state} onClick={() => search.current?.focus()}><Icons.Search size={13} /><span className="footer-search-label">History</span><kbd>/</kbd></button><CommandSearchButton onClick={onOpenPalette} /></span></footer>
    {activityLogOpen && <ActivityLogDialog onClose={() => setActivityLogOpen(false)} />}
     {state && menuTarget && <GraphContextMenu target={menuTarget} state={state} busy={mutationBusy || mutationBlocked} hasTrackedChanges={status?.entries.some(entry => !entry.untracked)} onClose={() => setMenuTarget(null)} onOperation={context => { setMenuTarget(null); setActionContext(context); }} onSwitchBranch={ref => { setMenuTarget(null); void switchBranch(ref); }} onShowDetails={oid => { reveal(oid); setInspectorOpen(true); setMenuTarget(null); }} onSetBase={oid => setComparison(oid, 'base')} onSetTarget={oid => setComparison(oid, 'target')} onCompare={compareWithCurrent} onPullRequest={ref => { setMenuTarget(null); setPrSource(ref); }} onRemoteAction={action => void runMenuRemote(action)} onPush={ref => void pushFromMenu(ref)} onResetToOrigin={ref => { setMenuTarget(null); setOriginReset(ref); }} onDeleteBranch={(fullName, scope) => { setMenuTarget(null); const target = branchDeleteTargets(state, fullName); setDeleteBranch(target ? { target, scope } : null); }} onDeleteTag={fullName => { setMenuTarget(null); setDeleteTag(state.refs.find(ref => ref.fullName === fullName && ref.kind === 'tag') ?? null); }} onCopy={(value, label) => void copyMenuValue(value, label)} onStash={action => { setMenuTarget(null); void stashAction(action); }} />}
     {state && folderMenu && <BranchFolderMenu target={folderMenu} state={state} busy={mutationBusy || mutationBlocked} onClose={() => setFolderMenu(null)} onDelete={(folder, scope) => { setFolderMenu(null); setDeleteFolder({ folder, scope, targets: folderDeleteTargets(state, folder, scope) }); }} />}
     {state && deleteFolder && <BranchFolderDeleteDialog key={`${state.session.handle}:${deleteFolder.folder.kind}:${deleteFolder.folder.path}:${deleteFolder.scope}`} state={state} folder={deleteFolder.folder} scope={deleteFolder.scope} targets={deleteFolder.targets} onClose={() => setDeleteFolder(null)} onComplete={finishFolderDelete} onDelete={deleteBranchesWrite} />}
     {state && deleteBranch && <BranchDeleteDialog key={`${state.session.handle}:${deleteBranch.target.branch}:${deleteBranch.scope}`} state={state} target={deleteBranch.target} scope={deleteBranch.scope} onClose={() => setDeleteBranch(null)} onComplete={finishBranchDelete} onDelete={deleteBranchWrite} />}
     {state && deleteTag && <TagDeleteDialog key={`${state.session.handle}:${deleteTag.fullName}`} handle={state.session.handle} tag={deleteTag} hasOrigin={state.remotes.includes('origin')} busy={mutationBusy || mutationBlocked} onRemoteWrite={remoteWrite} onWrite={operationWrite} onClose={() => setDeleteTag(null)} onComplete={notice => { setDeleteTag(null); setNotice(notice); }} />}
     {state && originReset && <OriginResetDialog key={`${state.session.handle}:${originReset}`} handle={state.session.handle} branch={originReset} busy={mutationBusy || mutationBlocked} onWrite={operationWrite} onClose={() => setOriginReset(null)} onComplete={() => { setOriginReset(null); setNotice(`Reset ${originReset.replace(/^refs\/remotes\/origin\//, '')} to ${originReset.replace(/^refs\/remotes\//, '')}.`); }} />}
    {state && publishInfo && <PublishDialog remotes={publishInfo.remotes} branch={publishInfo.branch ?? ''} onPublish={async (remote, branch) => { const action: RemoteActionRequest = { kind: 'push', remote, branch, ...(publishInfo.branch ? { source: publishInfo.branch } : {}), setUpstream: true }; const output = await remoteWrite('repository_remote_action', { action }); setNotice(remoteSuccessMessage(action, output)); }} onClose={() => setPublishInfo(null)} />}
    {state && actionContext && <OperationDialog key={state.session.handle} state={state} operation={operation} context={actionContext} commits={commits} busy={mutationBusy || mutationBlocked} onWrite={operationWrite} onClose={() => setActionContext(null)} onCompare={compareWithCurrent} onPullRequest={source => { setPrSource(source); setActionContext(null); }} />}
    {state && blockedSwitch && <SwitchBlockedDialog branch={blockedSwitch.branch} reason={blockedSwitch.reason} hasChanges={!!status?.entries.length} onReview={() => { reveal(WORKING_ID); setBlockedSwitch(null); }} onOperations={() => { setActionContext({ oid: blockedSwitch.oid, ref: blockedSwitch.ref, initial: 'switchBranch' }); setBlockedSwitch(null); }} onClose={() => setBlockedSwitch(null)} />}
    {state && conflictPath && <ConflictEditor key={`${state.session.handle}:${conflictPath}`} handle={state.session.handle} path={conflictPath} revision={revision} busy={mutationBusy || mutationBlocked} onWrite={operationWrite} onClose={() => setConflictPath(null)} />}
    {state && prSource && <PullRequestDialog key={state.session.handle} handle={state.session.handle} source={prSource} onClose={() => setPrSource(null)} />}
    {state && stashOpen && <RemoteStashDialog key={`${state.session.handle}:stash`} handle={state.session.handle} onWrite={async (_, args) => { await stashAction(args.action as StashActionRequest); return ''; }} onClose={() => setStashOpen(false)} notify={setNotice} />}
  </>;
}
