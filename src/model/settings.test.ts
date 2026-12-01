import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_KEY, persistSettings, readSettings, resolveTheme, validateSettings } from './settings';
import { BUILTIN_THEMES, COLOR_KEYS, contrastRatio, exportTheme, importTheme, themeTokens, validateTheme } from './themes';
import { materialColors } from './materialPalette';
import { commitProfileRepositoryKey, validateCommitProfile } from './commitProfiles';
import type { RepositorySession } from './repository';

const custom = () => ({ ...BUILTIN_THEMES[0], id: 'custom-test', name: 'My theme', colors: { ...BUILTIN_THEMES[0].colors } });
function storage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries));
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}
describe('local preferences', () => {
  it('migrates legacy appearance and clamps existing pane sizes without altering old keys', () => {
    const store = storage({ 'gitty:theme': 'dark', 'gitty:sidebar-width': '900', 'gitty:inspector-width': '510' });
    const { settings, error } = readSettings(store);
    expect(error).toBeNull();
    expect(settings).toMatchObject({ themeMode: 'fixed', themeId: 'gitty-dark', paneWidths: { sidebar: 400, inspector: 510 } });
    expect(persistSettings(store, settings)).toBeNull();
    expect(readSettings(store).settings).toEqual(settings);
    expect(store.getItem('gitty:theme')).toBe('dark');
  });
  it('ignores preferences written by a newer build instead of discarding the rest', () => {
    const newer = { ...DEFAULT_SETTINGS, themeId: 'dracula', diffWrap: true, futurePreference: 'value' };
    const store = storage({ [SETTINGS_KEY]: JSON.stringify(newer) });
    const { settings, error } = readSettings(store);
    expect(error).toBeNull();
    expect(settings).toMatchObject({ themeId: 'dracula', diffWrap: true });
    expect((settings as unknown as Record<string, unknown>).futurePreference).toBe('value');
    expect(persistSettings(store, settings)).toBeNull();
    expect(readSettings(store).settings).toMatchObject({ themeId: 'dracula', diffWrap: true });
  });
  it('adds the stashes section to settings saved before it existed', () => {
    const older = { ...DEFAULT_SETTINGS, sidebarSections: DEFAULT_SETTINGS.sidebarSections.filter(section => section.id !== 'stash') };
    expect(validateSettings({ ...DEFAULT_SETTINGS }).sidebarSections.map(section => section.id)).toContain('stash');
    const { settings, error } = readSettings(storage({ [SETTINGS_KEY]: JSON.stringify(older) }));
    expect(error).toBeNull();
    expect(settings.sidebarSections.find(section => section.id === 'stash')).toEqual({ id: 'stash', visible: true });
  });
  it('keeps corrupt and future stored data untouched and reports fallback', () => {    for (const value of ['{broken', JSON.stringify({ ...DEFAULT_SETTINGS, version: 2 }), JSON.stringify({ ...DEFAULT_SETTINGS, diffWrap: 'yes' }), JSON.stringify({ ...DEFAULT_SETTINGS, authorAvatarMode: 'remote' })]) {
      const store = storage({ [SETTINGS_KEY]: value });
      expect(readSettings(store).error).toBeTruthy();
      expect(readSettings(store).settings).toEqual(DEFAULT_SETTINGS);
      expect(store.getItem(SETTINGS_KEY)).toBe(value);
    }
  });
  it('handles storage access and quota failures', () => {
    const broken = { getItem: () => { throw Error('denied'); }, setItem: () => { throw Error('quota'); } };
    expect(readSettings(broken).error).toBeTruthy();
    expect(persistSettings(broken, DEFAULT_SETTINGS)).toContain('session');
  });
  it('rejects invalid ranges, references, modes, fonts and duplicates', () => {
    for (const patch of [{ fontSize: 10 }, { fontSize: 13.5 }, { monoFont: 'https://font' }, { paneWidths: { sidebar: Infinity, inspector: 400 } }, { themeId: 'missing' }, { lightThemeId: 'gitty-dark' }, { customThemes: [custom(), custom()] }, { customThemes: Array(31).fill(custom()) }, { historyColumns: [] }, { historyColumns: [{ id: 'unknown', visible: true }] }, { historyColumns: DEFAULT_SETTINGS.historyColumns.slice(0, 5) }, { sidebarSections: [] }, { sidebarSections: DEFAULT_SETTINGS.sidebarSections.map(section => ({ ...section, id: 'local' })) }, { sidebarSections: DEFAULT_SETTINGS.sidebarSections.map(section => ({ ...section, visible: 'yes' })) }]) expect(() => validateSettings({ ...DEFAULT_SETTINGS, ...patch })).toThrow();
  });
  it('migrates older settings missing historyColumns to default columns', () => {
    const withoutCols = { ...DEFAULT_SETTINGS };
    delete (withoutCols as any).historyColumns;
    const store = storage({ [SETTINGS_KEY]: JSON.stringify(withoutCols) });
    const { settings, error } = readSettings(store);
    expect(error).toBeNull();
    expect(settings.historyColumns).toEqual(DEFAULT_SETTINGS.historyColumns);
    expect(settings.commitProfiles).toEqual([]);
    expect(settings.repositoryCommitProfiles).toEqual({});
    expect(settings.authorAvatarMode).toBe('initials');
  });
  it('preserves saved preferences while migrating avatar mode and persists its selection', () => {
    expect(DEFAULT_SETTINGS.authorAvatarMode).toBe('initials');
    expect(readSettings(storage()).settings.authorAvatarMode).toBe('initials');
    const older = { ...DEFAULT_SETTINGS, themeId: 'dracula', diffWrap: true } as any;
    delete older.authorAvatarMode;
    const store = storage({ [SETTINGS_KEY]: JSON.stringify(older) });
    const migrated = readSettings(store).settings;
    expect(migrated).toMatchObject({ themeId: 'dracula', diffWrap: true, authorAvatarMode: 'initials' });
    expect(persistSettings(store, { ...migrated, authorAvatarMode: 'gravatar' })).toBeNull();
    expect(readSettings(store).settings.authorAvatarMode).toBe('gravatar');
  });
  it('keeps an explicit stored Gravatar choice and defaults to initials for new installs', () => {
    const store = storage({ [SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_SETTINGS, authorAvatarMode: 'gravatar' }) });
    expect(readSettings(store).settings.authorAvatarMode).toBe('gravatar');
    expect(readSettings(storage({ 'gitty:theme': 'light' })).settings.authorAvatarMode).toBe('initials');
  });
  it('saves profiles and per-worktree selections without changing other settings', () => {
    const store = storage();
    const profile = { id: 'profile-test', name: 'Zoë', email: 'zoe@example.org' };
    const session = { root: '/repo', location: { kind: 'native', path: '/repo' } } as RepositorySession;
    const key = commitProfileRepositoryKey(session);
    expect(key).not.toBe(commitProfileRepositoryKey({ ...session, root: '/other' }));
    expect(key).not.toBe(commitProfileRepositoryKey({ ...session, location: { kind: 'wsl', distribution: 'Ubuntu', path: '/repo' } }));
    expect(persistSettings(store, { ...DEFAULT_SETTINGS, commitProfiles: [profile], repositoryCommitProfiles: { [key]: profile.id } })).toBeNull();
    expect(readSettings(store).settings).toMatchObject({ commitProfiles: [profile], repositoryCommitProfiles: { [key]: profile.id } });
  });
  it('keeps commit-profile selections stored under the pre-SSH key payload', () => {
    const session = { root: '/repo', location: { kind: 'native', path: '/repo' } } as RepositorySession;
    const wsl = { ...session, location: { kind: 'wsl', distribution: 'Ubuntu', path: '/repo' } } as RepositorySession;
    const profile = { id: 'profile-legacy', name: 'Legacy', email: 'legacy@example.org' };
    const nativeKey = '["native","","/repo"]';
    const wslKey = '["wsl","Ubuntu","/repo"]';
    expect(commitProfileRepositoryKey(session)).toBe(nativeKey);
    expect(commitProfileRepositoryKey(wsl)).toBe(wslKey);
    const store = storage({
      [SETTINGS_KEY]: JSON.stringify({
        ...DEFAULT_SETTINGS,
        commitProfiles: [profile],
        repositoryCommitProfiles: { [nativeKey]: profile.id, [wslKey]: profile.id },
      }),
    });
    expect(readSettings(store).settings.repositoryCommitProfiles).toEqual({ [nativeKey]: profile.id, [wslKey]: profile.id });
    const ssh = { ...session, location: { kind: 'ssh', host: 'home', user: 'me', path: '/repo' } } as RepositorySession;
    expect(commitProfileRepositoryKey(ssh)).not.toBe(nativeKey);
  });
  it('keeps GitHub no-reply profiles off by default and drops selections of the removed automatic ones', () => {
    const profile = { id: 'profile-kept', name: 'Kept', email: 'kept@example.org' };
    const store = storage({
      [SETTINGS_KEY]: JSON.stringify({ ...DEFAULT_SETTINGS, githubNoReplyProfiles: undefined, commitProfiles: [profile], repositoryCommitProfiles: { a: profile.id, b: 'github-12345678-1234-1234-1234-123456789abc' } }),
    });
    expect(readSettings(store)).toMatchObject({ settings: { githubNoReplyProfiles: false, repositoryCommitProfiles: { a: profile.id } }, error: null });
    expect(readSettings(store).settings.repositoryCommitProfiles).not.toHaveProperty('b');
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, githubNoReplyProfiles: 'yes' })).toThrow();
  });
  it('migrates graph avatar nodes to off and persists the toggle independently of avatar mode', () => {
    const older = { ...DEFAULT_SETTINGS, themeId: 'dracula', authorAvatarMode: 'initials' } as any;
    delete older.graphAuthorAvatars;
    const store = storage({ [SETTINGS_KEY]: JSON.stringify(older) });
    const { settings, error } = readSettings(store);
    expect(error).toBeNull();
    expect(settings).toMatchObject({ themeId: 'dracula', authorAvatarMode: 'initials', graphAuthorAvatars: false });
    expect(persistSettings(store, { ...settings, graphAuthorAvatars: true })).toBeNull();
    expect(readSettings(store).settings).toMatchObject({ authorAvatarMode: 'initials', graphAuthorAvatars: true });
    expect(persistSettings(store, settings)).toBeNull();
    expect(readSettings(store).settings.graphAuthorAvatars).toBe(false);
    for (const graphAuthorAvatars of ['true', null, 1]) expect(() => validateSettings({ ...DEFAULT_SETTINGS, graphAuthorAvatars })).toThrow();
  });
  it('rejects malformed identity fields and broken selections', () => {
    const valid = { id: 'profile-1', name: 'Valid', email: 'valid@example.org' };
    for (const profile of [{ ...valid, name: 'bad\nname' }, { ...valid, email: 'bad>\n@example.org' }, { ...valid, email: 'missing-at' }, { ...valid, id: '--bad' }]) expect(() => validateCommitProfile(profile)).toThrow();
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, commitProfiles: [valid, valid] })).toThrow();
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, repositoryCommitProfiles: { repo: valid.id } })).toThrow();
  });
  it('persists reordered and hidden history columns across reloads', () => {
    const store = storage();
    const historyColumns = DEFAULT_SETTINGS.historyColumns.map(col => ({ ...col, visible: col.id === 'date' || col.id === 'graph' })).reverse();
    expect(persistSettings(store, { ...DEFAULT_SETTINGS, historyColumns })).toBeNull();
    expect(readSettings(store)).toMatchObject({ settings: { historyColumns }, error: null });
  });
  it('resolves system pairs and fixed themes independently of OS appearance', () => {
    const settings = { ...DEFAULT_SETTINGS, themeMode: 'system' as const, lightThemeId: 'catppuccin-latte', darkThemeId: 'nord' };
    expect(resolveTheme(settings, false).id).toBe('catppuccin-latte');
    expect(resolveTheme(settings, true).id).toBe('nord');
    expect(resolveTheme({ ...settings, themeMode: 'fixed', themeId: 'dracula' }, false).id).toBe('dracula');
  });
});
describe('theme files and render tokens', () => {
  it('round trips a complete versioned custom theme', () => { expect(importTheme(exportTheme(custom()))).toEqual(custom()); });
  it('accepts and drops the retired graphMerge color from older theme files', () => {
    const legacy = custom(); (legacy.colors as Record<string, string>).graphMerge = '#123456';
    expect(validateTheme(legacy)).toEqual(custom());
  });
  it('keeps a valid design family through export/import and rejects unknown ones', () => {
    const material = { ...custom(), design: 'material' as const };
    expect(importTheme(exportTheme(material)).design).toBe('material');
    expect(() => validateTheme({ ...custom(), design: 'nope' })).toThrow();
  });
  it('ships the Apple presets in both modes on the Apple design family', () => {
    expect(BUILTIN_THEMES.filter(t => t.design === 'apple').map(t => [t.id, t.name, t.mode])).toEqual([['apple-light', 'Apple', 'light'], ['apple-dark', 'Apple Dark', 'dark']]);
    expect(importTheme(exportTheme({ ...BUILTIN_THEMES.at(-1)!, id: 'custom-apple' })).design).toBe('apple');
    expect(() => validateTheme({ ...custom(), design: 'apple' })).not.toThrow();
  });
  it('generates readable Material palettes from any seed color', () => {
    for (const seed of ['#6750a4', '#0b57d0', '#ff0000', '#00ff00', '#ffee00', '#808080'] as const) for (const mode of ['light', 'dark'] as const) {
      const colors = materialColors(seed, mode);
      expect(() => validateTheme({ ...custom(), mode, design: 'material', colors })).not.toThrow();
      expect(contrastRatio(colors.text, colors.bg)).toBeGreaterThan(10);
      expect(contrastRatio(colors.muted, colors.bg)).toBeGreaterThan(4.5);
      expect(contrastRatio(colors.buttonForeground, colors.accentText)).toBeGreaterThan(4.5);
    }
  });
  it('rejects missing or unknown tokens, CSS injection, oversized files and future versions', () => {
    const missing = custom(); delete (missing.colors as Partial<typeof missing.colors>).graphHead;
    const unknown = custom(); (unknown.colors as Record<string, string>).remote = '#ffffff';
    const invalid = custom(); invalid.colors.bg = 'url(https://example.org)';
    const translucent = custom(); translucent.colors.text = '#ffffff88';
    for (const theme of [missing, unknown, invalid, translucent, { ...custom(), name: 'x'.repeat(61) }, { ...custom(), id: 'gitty-light' }]) expect(() => validateTheme(theme)).toThrow();
    expect(() => importTheme(JSON.stringify({ version: 2, theme: custom() }))).toThrow();
    expect(() => importTheme(' '.repeat(100_001))).toThrow();
  });
  it('renders complete semantic and graph tokens for all builtins', () => {
    expect(BUILTIN_THEMES).toHaveLength(12);
    for (const theme of BUILTIN_THEMES) {
      expect(Object.keys(theme.colors)).toEqual([...COLOR_KEYS]);
      expect(() => validateTheme({ ...theme, id: 'custom-check' })).not.toThrow();
      const tokens = themeTokens(theme);
      expect(tokens['--accent-text']).toBe(theme.colors.accentText);
      expect(tokens['--button-foreground']).toBe(theme.colors.buttonForeground);
      expect(tokens['--graph-lane8']).toBe(theme.colors.graphLane8);
      expect(tokens['--shadow']).toBe(`0 12px 40px ${theme.colors.shadow}`);
    }
  });
  it('keeps Gitty presets at WCAG AA for text on every surface', () => {
    for (const { colors } of BUILTIN_THEMES.slice(0, 2)) {
      for (const fg of ['text', 'secondary', 'muted'] as const) for (const bg of ['bg', 'chrome', 'sidebar', 'raised', 'subtle'] as const) expect(contrastRatio(colors[fg], colors[bg])).toBeGreaterThanOrEqual(4.5);
      for (const [fg, bg] of [['buttonForeground', 'accentText'], ['accentText', 'accentWash'], ['accentText', 'selected'], ['green', 'greenWash'], ['red', 'redWash']] as const) expect(contrastRatio(colors[fg], colors[bg])).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('keeps Apple presets at WCAG AA for text on every surface', () => {
    for (const { colors } of BUILTIN_THEMES.slice(-2)) {
      for (const fg of ['text', 'secondary', 'muted'] as const) for (const bg of ['bg', 'chrome', 'sidebar', 'raised', 'subtle'] as const) expect(contrastRatio(colors[fg], colors[bg])).toBeGreaterThanOrEqual(4.5);
      for (const [fg, bg] of [['accentText', 'accentWash'], ['accentText', 'selected'], ['green', 'greenWash'], ['red', 'redWash']] as const) expect(contrastRatio(colors[fg], colors[bg])).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('keeps every built-in theme at WCAG AA for text, accent and diff colors', () => {
    for (const { id, colors } of BUILTIN_THEMES) {
      for (const fg of ['text', 'secondary', 'muted', 'accentText', 'green', 'red'] as const) for (const bg of ['bg', 'chrome', 'sidebar', 'raised', 'subtle'] as const) expect(contrastRatio(colors[fg], colors[bg]), `${id}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      for (const [fg, bg] of [['accentText', 'accentWash'], ['accentText', 'selected'], ['green', 'greenWash'], ['red', 'redWash']] as const) expect(contrastRatio(colors[fg], colors[bg]), `${id}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('keeps the palette hues of derived presets on fills and graph lanes', () => {
    const nord = BUILTIN_THEMES.find(theme => theme.id === 'nord')!.colors;
    expect([nord.accent, nord.graphLane1, nord.graphLane2, nord.graphLane3]).toEqual(['#88c0d0', '#88c0d0', '#bf616a', '#a3be8c']);
    // Nord's red is too dim to label a surface, so the text token moves toward the text color.
    expect(nord.red).not.toBe('#bf616a');
  });
  it('computes WCAG luminance contrast with symmetry and known endpoints', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.478, 3);
    expect(contrastRatio('#ffffff', '#777777')).toBe(contrastRatio('#777777', '#ffffff'));
    expect(() => contrastRatio('red', '#ffffff')).toThrow();
  });
});
