// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SettingsDialog } from './Settings';
import { SettingsProvider, useSettings } from '../model/settings';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../model/native', async original => ({ ...await original<typeof import('../model/native')>(), isDesktopHost: () => true, native: invoke }));
vi.mock('./IntegrationsSettings', () => ({ IntegrationsSettings: () => null }));

it('offers GitHub no-reply identities only after the setting is turned on, as an editable fill', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  invoke.mockReset().mockResolvedValue([{ id: 'github-1', name: 'Octo Cat', email: '1+octocat@users.noreply.github.com' }]);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Harness() { const api = useSettings(); return <><button onClick={() => api.openSettings('Commit profiles')}>Open</button><SettingsDialog /></>; }
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === text)!;
  try {
    await act(async () => root.render(<SettingsProvider><Harness /></SettingsProvider>));
    await act(async () => button('Open').click());
    await act(async () => button('Add profile').click());
    expect(invoke).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('Fill from a connected GitHub account');
    await act(async () => button('Cancel').click());
    const toggle = [...document.querySelectorAll<HTMLLabelElement>('label')].find(l => l.textContent?.includes('Offer GitHub no-reply emails'))!.querySelector('input')!;
    await act(async () => toggle.click());
    await act(async () => button('Add profile').click());
    expect(invoke).toHaveBeenCalledWith('provider_github_commit_profiles');
    const fill = [...document.querySelectorAll('label')].find(l => l.textContent?.startsWith('Fill from a connected GitHub account'))!.querySelector('select')!;
    await act(async () => { fill.value = 'github-1'; fill.dispatchEvent(new Event('change', { bubbles: true })); });
    const inputs = [...document.querySelectorAll<HTMLInputElement>('.profile-editor input')];
    expect(inputs.map(input => input.value)).toEqual(['Octo Cat', '1+octocat@users.noreply.github.com']);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
