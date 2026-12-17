// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiffSpec, FileDiff, RepositorySession } from '../model/repository';
import { ReviewCheckpoint } from './ReviewCheckpoint';

const session: RepositorySession = {
  handle: 'session-one', location: { kind: 'native', path: '/repo' }, root: '/repo',
  name: 'repo', gitDir: '/repo/.git', commonDir: '/repo/.git', linkedWorktree: false,
  shallow: false, bare: false, head: 'head', headRef: 'refs/heads/main',
};
const digest = 'a'.repeat(64);
const diff: FileDiff = {
  path: 'file.txt', hunks: [], binary: false, truncated: false, message: null,
  reviewFingerprint: digest,
};
const unstaged: DiffSpec = { kind: 'unstaged' };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const notify = vi.fn();
  const render = async (props: { session?: RepositorySession; spec?: DiffSpec; diff?: typeof diff; key?: string } = {}) => {
    await act(async () => {
      root.render(<ReviewCheckpoint key={props.key} session={props.session ?? session} spec={props.spec ?? unstaged} diff={props.diff ?? diff} notify={notify} />);
    });
  };
  const button = () => host.querySelector<HTMLButtonElement>('button[aria-label="Reviewed"]');
  const toggle = async () => { expect(button()).not.toBeNull(); await act(async () => button()!.click()); };
  const cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  return { render, button, toggle, cleanup, notify };
}

it('restores a checkpoint after rerender and remount, and persists toggling it off', async () => {
  const view = await mount();
  try {
    await view.render();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    expect(view.button()?.textContent).toBe('Reviewed');
    expect(view.button()?.title).toBe('Mark this patch reviewed on this device');
    expect(view.button()?.querySelector('svg')).toBeNull();
    await view.toggle();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
    expect(view.button()?.textContent).toBe('Reviewed');
    expect(view.button()?.title).toBe('Remove local review checkpoint');
    expect(view.button()?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    await view.render();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
    await view.render({ key: 'new-session', session: { ...session, handle: 'session-two' } });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
    await view.toggle();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    await view.render({ key: 'third-session' });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
  } finally { await view.cleanup(); }
});

it('recovers malformed JSON as empty and can save a new checkpoint', async () => {
  localStorage.setItem('gitty:reviewed-patches:v1', '{broken');
  const view = await mount();
  try {
    await view.render();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    expect(view.notify).not.toHaveBeenCalled();
    await view.toggle();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
    await view.render({ key: 'remount' });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
  } finally { await view.cleanup(); }
});

it('retains 256 checkpoints and evicts the oldest when adding the 257th', async () => {
  const view = await mount();
  try {
    for (let i = 0; i < 256; i++) {
      await view.render({ diff: { ...diff, path: `file-${i}` } });
      await view.toggle();
    }
    await view.render({ key: 'boundary', diff: { ...diff, path: 'file-0' } });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
    await view.render({ diff: { ...diff, path: 'file-256' } });
    await view.toggle();
    await view.render({ key: 'oldest', diff: { ...diff, path: 'file-0' } });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    await view.render({ diff: { ...diff, path: 'file-1' } });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
    await view.render({ diff: { ...diff, path: 'file-256' } });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
  } finally { await view.cleanup(); }
});

it('reports storage read failures', async () => {
  vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('unavailable'); });
  const view = await mount();
  try {
    await view.render();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    expect(view.notify).toHaveBeenCalled();
  } finally { await view.cleanup(); }
});

it('invalidates a changed digest permanently, even if the old digest returns', async () => {
  const view = await mount();
  try {
    await view.render();
    await view.toggle();
    await view.render({ diff: { ...diff, reviewFingerprint: 'b'.repeat(64) } });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    await view.render({ key: 'remount', diff });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
  } finally { await view.cleanup(); }
});

it.each([
  ['another worktree', { session: { ...session, root: '/other', location: { kind: 'native', path: '/other' } } as RepositorySession }],
  ['another host', { session: { ...session, location: { kind: 'ssh', host: 'other', path: '/repo' } } as RepositorySession }],
  ['another path', { diff: { ...diff, path: 'other.txt' } }],
  ['staged changes', { spec: { kind: 'staged' } as DiffSpec }],
])('isolates checkpoints for %s', async (_label, other) => {
  const view = await mount();
  try {
    await view.render();
    await view.toggle();
    await view.render(other);
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    await view.render();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
  } finally { await view.cleanup(); }
});

it.each([
  ['commit parent', { kind: 'commit', oid: 'commit', parent: 'parent-one' }, { kind: 'commit', oid: 'commit', parent: 'parent-two' }],
  ['comparison target', { kind: 'compare', base: 'base', target: 'one' }, { kind: 'compare', base: 'base', target: 'two' }],
  ['comparison base', { kind: 'compare', base: 'one', target: 'target' }, { kind: 'compare', base: 'two', target: 'target' }],
] as [string, DiffSpec, DiffSpec][])('isolates checkpoints by %s', async (_label, first, second) => {
  const view = await mount();
  try {
    await view.render({ spec: first });
    await view.toggle();
    await view.render({ spec: second });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    await view.render({ spec: first });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('true');
  } finally { await view.cleanup(); }
});

it.each([
  ['missing fingerprint', { ...diff, reviewFingerprint: undefined }, unstaged],
  ['binary', { ...diff, binary: true }, unstaged],
  ['truncated', { ...diff, truncated: true }, unstaged],
  ['image', { ...diff, image: { before: null, after: null, sourceDiff: false } }, unstaged],
  ['conflict', diff, { kind: 'conflict' } as DiffSpec],
])('does not offer a checkpoint for %s', async (_label, value, spec) => {
  const view = await mount();
  try {
    await view.render({ diff: value, spec });
    expect(view.button()).toBeNull();
  } finally { await view.cleanup(); }
});

it('does not claim success when storage fails and notifies the user', async () => {
  const view = await mount();
  try {
    await view.render();
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota exceeded'); });
    await view.toggle();
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
    expect(view.notify).toHaveBeenCalled();
    await view.render({ key: 'remount' });
    expect(view.button()?.getAttribute('aria-pressed')).toBe('false');
  } finally { await view.cleanup(); }
});
