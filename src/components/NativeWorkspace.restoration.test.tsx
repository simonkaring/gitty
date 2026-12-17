// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setDemoMode } from '../model/native';
import type { RepositoryLocation } from '../model/repository';
import { SettingsProvider } from '../model/settings';
import { TABS_STORAGE_KEY } from '../model/tabs';
import { NativeWorkspace } from './NativeWorkspace';

const invoke = vi.hoisted(() => vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>());
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

const location = (name: string): RepositoryLocation => ({ kind: 'native', path: `/repos/${name}` });
const tabs = ['alpha', 'beta', 'gamma'].map(id => ({ id, location: location(id) }));
const persist = (activeId: string) => window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify({ tabs, activeId }));
const stored = () => window.localStorage.getItem(TABS_STORAGE_KEY);
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  invoke.mockImplementation(async (command, args) => {
    if (command === 'repository_recent') return [];
    if (command === 'repository_watch') return { active: false };
    if (command === 'repository_worktrees') return [];
    if (command === 'repository_open' || command === 'repository_snapshot') {
      const path = command === 'repository_open' ? (args?.location as RepositoryLocation).path : String(args?.handle);
      const headRef = 'refs/heads/main';
      const state = {
        session: { handle: path, location: { kind: 'native', path }, name: path.split('/').at(-1), root: path, gitDir: `${path}/.git`, commonDir: `${path}/.git`, linkedWorktree: false, shallow: false, bare: false, head: null, headRef },
        refs: [], remotes: [], fingerprint: path,
      };
      return command === 'repository_open' ? state : {
        state,
        status: { entries: [], head: null, headRef, fingerprint: path },
        operation: { kind: 'none', conflicts: [], fingerprint: 'none' },
        history: { commits: [], cursor: null, generation: path, shallow: false },
      };
    }
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  invoke.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setDemoMode(false);
});

const render = (demo = false, initialLocation?: RepositoryLocation, strict = false) => act(async () => {
  setDemoMode(demo);
  const workspace = <SettingsProvider><NativeWorkspace key={String(demo)} demo={demo} initialLocation={initialLocation} /></SettingsProvider>;
  root.render(strict ? <StrictMode>{workspace}</StrictMode> : workspace);
});
const restart = async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
};
const tabButton = (id: string) => host.querySelector<HTMLButtonElement>(`#tab-${id}`)!;
const repositoryTabs = (selector: string) => host.querySelectorAll(`[aria-label="Open repositories"] ${selector}`);
const order = () => Array.from(repositoryTabs('[role="tab"]'), tab => tab.id);
const opened = () => invoke.mock.calls.filter(([command]) => command === 'repository_open').map(([, args]) => args?.location);
const panel = (id: string) => host.querySelector<HTMLElement>(`#tabpanel-${id}`)!;
const alert = () => host.querySelector('[role="alert"]');
const press = async (key: string, altKey = false) => {
  const event = new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true });
  await act(async () => document.activeElement?.dispatchEvent(event));
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  expect(event.defaultPrevented).toBe(true);
};
function expectActive(id: string) {
  expect([...repositoryTabs('[role="tab"][aria-selected="true"]')]).toEqual([tabButton(id)]);
  expect([...repositoryTabs('[role="tab"][tabindex="0"]')]).toEqual([tabButton(id)]);
  expect([...host.querySelectorAll('.tab-pane-host:not([hidden])')]).toEqual([panel(id)]);
  expect(tabButton(id).getAttribute('aria-controls')).toBe(panel(id).id);
  expect(panel(id).getAttribute('aria-labelledby')).toBe(tabButton(id).id);
}

it('restores a keyboard-reordered workspace and navigates its saved order after a cold remount', async () => {
  persist('beta');
  await render();
  expect(order()).toEqual(['tab-alpha', 'tab-beta', 'tab-gamma']);
  expectActive('beta');
  tabButton('beta').focus();
  await press('ArrowRight', true);
  expect(order()).toEqual(['tab-alpha', 'tab-gamma', 'tab-beta']);
  expect(document.activeElement).toBe(tabButton('beta'));
  expect(opened()).toEqual([location('beta')]);
  expect(JSON.parse(stored()!)).toEqual({ tabs: [tabs[0], tabs[2], tabs[1]], activeId: 'beta' });

  await restart();
  expect(invoke).toHaveBeenCalledWith('repository_close', { handle: '/repos/beta' });
  invoke.mockClear();
  await render();
  expect(order()).toEqual(['tab-alpha', 'tab-gamma', 'tab-beta']);
  expectActive('beta');
  expect(opened()).toEqual([location('beta')]);
  expect(panel('alpha').childElementCount).toBe(0);
  expect(panel('gamma').childElementCount).toBe(0);

  tabButton('beta').focus();
  for (const [key, id] of [['ArrowRight', 'alpha'], ['ArrowLeft', 'beta'], ['Home', 'alpha'], ['ArrowRight', 'gamma'], ['End', 'beta']]) {
    await press(key);
    expect(document.activeElement).toBe(tabButton(id));
    expectActive(id);
    expect(JSON.parse(stored()!).activeId).toBe(id);
  }
  expect(opened()).toEqual([location('beta'), location('alpha'), location('gamma')]);
});

it('keeps demo changes and an explicit fixture out of the native workspace', async () => {
  persist('gamma');
  const nativeWorkspace = stored();
  await render(true);
  expect(order()).toEqual(['tab-demo']);
  expect(panel('demo').querySelector('.workspace')).not.toBeNull();
  expect(opened()).toEqual([]);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click());
  expect(order()).toHaveLength(2);
  expect(stored()).toBe(nativeWorkspace);

  await render();
  expect(order()).toEqual(['tab-alpha', 'tab-beta', 'tab-gamma']);
  expectActive('gamma');
  expect(opened()).toEqual([location('gamma')]);

  await restart();
  await render(false, location('fixture'));
  expect(order()).toEqual(['tab-fixture']);
  expectActive('fixture');
  expect(opened()).toEqual([location('gamma'), location('fixture')]);
  expect(stored()).toBe(nativeWorkspace);
});

it('contains a restored repository open error and retries the same location', async () => {
  persist('alpha');
  const perform = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) => {
    if (command === 'repository_open' && (args?.location as RepositoryLocation).path === '/repos/alpha') {
      throw new Error('Repository directory is unavailable.');
    }
    return perform(command, args);
  });
  await render();
  expectActive('alpha');
  expect(alert()?.textContent).toContain('Repository directory is unavailable.');
  expect(opened()).toEqual([location('alpha')]);

  tabButton('alpha').focus();
  await press('ArrowRight');
  expectActive('beta');
  expect(alert()).toBeNull();
  expect(panel('beta').querySelector('.workspace')).not.toBeNull();
  await press('ArrowLeft');
  expectActive('alpha');
  expect(alert()?.textContent).toContain('Repository directory is unavailable.');

  invoke.mockImplementation(perform);
  await act(async () => alert()!.querySelector('button')!.click());
  expect(opened()).toEqual([location('alpha'), location('beta'), location('alpha')]);
  expectActive('alpha');
  expect(alert()).toBeNull();
  expect(panel('alpha').querySelector('.workspace')).not.toBeNull();
  expect(JSON.parse(stored()!)).toEqual({ tabs, activeId: 'alpha' });
});

it('renders a usable start page when the window denies localStorage access', async () => {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('Denied', 'SecurityError'); },
  });
  await render();
  expect(order()).toEqual([]);
  expect(host.textContent).toContain('Open a repository to get started');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click());
  expect(order()).toHaveLength(1);
  expect(repositoryTabs('[role="tab"][aria-selected="true"]')[0]?.textContent).toContain('New tab');
});

it('preserves saved tabs when storage access recovers after the initial read failed', async () => {
  persist('beta');
  const saved = stored();
  const storage = window.localStorage;
  const getItem = vi.spyOn(storage, 'getItem').mockImplementation(key => {
    if (key === TABS_STORAGE_KEY) throw new DOMException('Denied', 'SecurityError');
    return null;
  });
  const setItem = vi.spyOn(storage, 'setItem');

  await render(false, undefined, true);
  expect(order()).toEqual([]);
  expect(host.textContent).toContain('Open a repository to get started');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click());
  expect(order()).toHaveLength(1);
  expect(setItem.mock.calls.filter(([key]) => key === TABS_STORAGE_KEY)).toEqual([]);
  await restart();

  getItem.mockRestore();
  setItem.mockRestore();
  expect(stored()).toBe(saved);
  await render(false, undefined, true);
  expect(order()).toEqual(['tab-alpha', 'tab-beta', 'tab-gamma']);
  expectActive('beta');
  tabButton('beta').focus();
  await press('ArrowRight');
  expect(JSON.parse(stored()!).activeId).toBe('gamma');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close gamma"]')!.click());
  expect(order()).toEqual(['tab-alpha', 'tab-beta']);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close beta"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close alpha"]')!.click());
  expect(order()).toEqual([]);
  expect(JSON.parse(stored()!)).toEqual({ tabs: [], activeId: null });
});
