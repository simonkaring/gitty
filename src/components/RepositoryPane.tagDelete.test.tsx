// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { forwardRef, useImperativeHandle } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { RepositoryPane } from './RepositoryPane';
import { BUILTIN_THEMES } from '../model/themes';
import { ToastProvider } from './ui';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../model/settings', async original => ({ ...await original<typeof import('../model/settings')>(), useSettings: () => ({ theme: BUILTIN_THEMES[0], settings: { diffView: 'unified' } }) }));
vi.mock('../graph/useGraphLayout', () => ({ useGraphLayout: () => ({ layout: { nodes: [], edges: [], laneCount: 0 }, count: 1 }) }));
vi.mock('./RepositoryToolbar', () => ({ RepositoryToolbar: () => null }));
vi.mock('./NativeInspector', () => ({ NativeInspector: () => null }));
vi.mock('./HistoryGraph', () => ({ HistoryGraph: forwardRef<unknown, object>((_, ref) => {
  useImperativeHandle(ref, () => ({ anchor: () => null, restore() {}, focus() {}, scrollTo() {} }));
  return null;
}) }));

const state = { session: { handle: 'real', location: { kind: 'native', path: '/repo' }, name: 'repo', root: '/repo', gitDir: '/repo/.git', commonDir: '/repo/.git', linkedWorktree: false, shallow: false, bare: false, head: 'head', headRef: 'refs/heads/main' }, refs: [
  { name: 'v1', fullName: 'refs/tags/v1', kind: 'tag', commitId: 'head' },
], remotes: ['origin'], fingerprint: 'refs' };
const operation = { kind: 'none', label: '', current: null, incoming: null, step: null, total: null, conflicts: [], canContinue: false, canSkip: false, fingerprint: 'reviewed' };
const status = { head: 'head', headRef: 'refs/heads/main', fingerprint: 'status', entries: [] };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', ''); } });
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === 'repository_open' || command === 'repository_state') return state;
    if (command === 'repository_snapshot') return { state, status, operation, history: { commits: [{ id: 'head', parents: [], subject: 'head', author: 'Ada', email: 'ada@example.com', timestamp: 1 }], cursor: null, generation: 'g', shallow: false } };
    if (command === 'repository_operation_state') return operation;
    if (command === 'repository_worktrees' || command === 'repository_diff_files') return [];
    if (command === 'repository_remote_action' && (args.action as { kind: string }).kind === 'deleteRemoteTag') throw { code: 'mutationUnverified', message: 'Remote outcome unknown.' };
    if (command === 'repository_remote_action') return { output: '' };
    return undefined;
  });
});

it('preserves an unverified remote deletion through refresh and blocks a second remote attempt', async () => {
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const toasts = document.createElement('div'); document.body.append(toasts);
  root.render(<ToastProvider value={toasts}><RepositoryPane tabId="t" location={{ kind: 'native', path: '/repo' }} active sidebarOpen inspectorOpen={false} inspectorWidth={400} sidebarWidth={240} setInspectorWidth={() => {}} setSidebarWidth={() => {}} setInspectorOpen={() => {}} onIdentity={() => {}} onBusyChange={() => {}} onMeta={() => {}} /></ToastProvider>);
  try {
    await vi.waitFor(() => expect(host.querySelector('button[title="refs/tags/v1"]')).not.toBeNull());
    host.querySelector('button[title="refs/tags/v1"]')!.closest('.ref-action-row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    const menu = await vi.waitFor(() => {
      const button = [...host.querySelectorAll('button')].find(item => item.textContent === 'Delete tag v1…');
      expect(button).toBeDefined(); return button!;
    });
    menu.click();
    await vi.waitFor(() => expect(host.querySelector('dialog')).not.toBeNull());
    host.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!.click();
    const deleteButton = () => [...host.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Delete tag')!;
    deleteButton().click();
    await vi.waitFor(() => expect(host.textContent).toContain('close and reopen'));
    expect(deleteButton().disabled).toBe(true);
    const calls = mocks.invoke.mock.calls;
    const remoteIndex = calls.findIndex(([command, args]) => command === 'repository_remote_action' && (args as { action?: { kind?: string } }).action?.kind === 'deleteRemoteTag');
    expect(remoteIndex).toBeGreaterThanOrEqual(0);
    expect(calls.slice(remoteIndex + 1).some(([command]) => command === 'repository_snapshot')).toBe(true);
    deleteButton().click();
    expect(calls.filter(([command, args]) => command === 'repository_remote_action' && (args as { action?: { kind?: string } }).action?.kind === 'deleteRemoteTag')).toHaveLength(1);
    expect(calls.some(([command]) => command === 'repository_run_operation')).toBe(false);
  } finally { root.unmount(); host.remove(); toasts.remove(); }
});

it('does not replay a confirmed origin deletion after its refresh fails', async () => {
  const invoke = mocks.invoke.getMockImplementation()!;
  let failRefresh = false;
  mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === 'repository_remote_action' && (args.action as { kind: string }).kind === 'deleteRemoteTag') {
      failRefresh = true;
      return { output: '' };
    }
    if (command === 'repository_snapshot' && failRefresh) {
      failRefresh = false;
      throw new Error('snapshot failed');
    }
    return invoke(command, args);
  });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const toasts = document.createElement('div'); document.body.append(toasts);
  root.render(<ToastProvider value={toasts}><RepositoryPane tabId="t" location={{ kind: 'native', path: '/repo' }} active sidebarOpen inspectorOpen={false} inspectorWidth={400} sidebarWidth={240} setInspectorWidth={() => {}} setSidebarWidth={() => {}} setInspectorOpen={() => {}} onIdentity={() => {}} onBusyChange={() => {}} onMeta={() => {}} /></ToastProvider>);
  try {
    await vi.waitFor(() => expect(host.querySelector('button[title="refs/tags/v1"]')).not.toBeNull());
    host.querySelector('button[title="refs/tags/v1"]')!.closest('.ref-action-row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    const menu = await vi.waitFor(() => {
      const button = [...host.querySelectorAll('button')].find(item => item.textContent === 'Delete tag v1…');
      expect(button).toBeDefined(); return button!;
    });
    menu.click();
    await vi.waitFor(() => expect(host.querySelector('dialog')).not.toBeNull());
    const checkbox = () => host.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!;
    const deleteButton = () => [...host.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Delete tag')!;
    checkbox().click();
    deleteButton().click();
    await vi.waitFor(() => expect(host.textContent).toContain('deleted on origin, but not locally'));
    expect(checkbox().checked).toBe(false);
    expect(checkbox().disabled).toBe(true);
    expect(deleteButton().disabled).toBe(true);
    expect(mocks.invoke.mock.calls.some(([command]) => command === 'repository_run_operation')).toBe(false);
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Refresh now')!.click();
    await vi.waitFor(() => expect(deleteButton().disabled).toBe(false));
    checkbox().click();
    expect(checkbox().checked).toBe(false);
    deleteButton().click();
    await vi.waitFor(() => expect(mocks.invoke.mock.calls.some(([command]) => command === 'repository_run_operation')).toBe(true));
    expect(mocks.invoke.mock.calls.filter(([command, args]) => command === 'repository_remote_action' && (args as { action?: { kind?: string } }).action?.kind === 'deleteRemoteTag')).toHaveLength(1);
  } finally { root.unmount(); host.remove(); toasts.remove(); }
});
