// Compares Git clients on Windows by what a user waits for, read from each app's own UI over CDP.
//
//   npm run bench:clients:windows -- --gitty target/release/gitty-bench.exe
//     [--gitkraken <app-x.y.z/gitkraken.exe>] [--github-desktop <app-x.y.z/GitHubDesktop.exe>] [--gitcraft <gitcraft.exe>]
//     [--scenarios history,refresh,wide-status,diff,search,soak,disk] [--runs 3] [--soak-minutes 30] [--dir <root>]
//
// Gitty runs with a fresh WebView2 profile per launch; Electron apps get a loopback-only debug port and keep the
// current user's profile. GitCraft draws natively, so it only takes part in the soak and disk scenarios.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { arch, cpus, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { benchDir, median, ms, parseArgs, table, webviewEndpoint } from './common.mjs';

const APPS = {
  gitty: { kind: 'webview2', args: repo => [repo] },
  gitkraken: { kind: 'electron', args: repo => ['-p', repo], title: 'GitKraken Desktop' },
  'github-desktop': { kind: 'electron', args: repo => [`--cli-open=${repo}`] },
  gitcraft: { kind: 'native', args: repo => [repo] },
};
const SCENARIOS = ['history', 'refresh', 'wide-status', 'diff', 'search', 'soak', 'disk'];
const TIMEOUT = 120_000;
let nextPort = 9400;

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 }).trim();
const textShown = (page, text) => page.evaluate(text => document.body?.innerText.includes(text) ?? false, text);
/** Electron clients restore other repositories; only count checks once the toolbar names the one under test. */
const onRepo = (page, app, repo) => APPS[app.key].kind !== 'electron' || page.evaluate(name =>
  new RegExp(`repository\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(document.body?.innerText ?? ''), repo.split(/[\\/]/).pop());

/** In-page "is history on screen" checks; GitHub Desktop opens on Changes, so its check also switches to History. */
const HISTORY = {
  gitty: () => {
    const graph = document.querySelector('[role=listbox][aria-label="Commit history"]');
    const canvas = graph?.querySelector('canvas.graph-canvas');
    return !!canvas?.width && Number(canvas.dataset.layoutRows) > 0 && graph.querySelectorAll('.commit-row:not(.working)').length >= 5;
  },
  gitkraken: () => document.querySelectorAll('.message-zone--summary').length >= 5,
  'github-desktop': () => {
    const tab = [...document.querySelectorAll('button.tab-bar-item')].find(button => button.textContent.includes('History'));
    if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
    return document.querySelectorAll('.commit .summary').length >= 5;
  },
};

/** Starts a search for `target` after history is on screen; returns false when the app has no commit search. */
const SEARCH = {
  gitty: async (page, target) => {
    const input = page.locator('input[placeholder^="Search commits"]').first();
    await input.fill(target);
    await input.press('Enter');
    return true;
  },
  gitkraken: async (page, target) => {
    await page.locator('.message-zone--summary').first().click();
    await page.keyboard.press('Control+f');
    const input = page.locator('input[placeholder="find commit"]');
    await input.fill(target);
    await input.press('Enter');
    return true;
  },
  'github-desktop': async () => false,
};

/** Opens big.txt's diff as soon as the app allows; GitHub Desktop shows the only change's diff by itself. */
const OPEN_DIFF = {
  gitty: async page => {
    await page.locator('.commit-row.working').first().click({ timeout: TIMEOUT });
    await page.locator('.working-file', { hasText: 'big.txt' }).first().click({ timeout: TIMEOUT });
  },
  gitkraken: async page => {
    await page.getByText('big.txt', { exact: true }).first().click({ timeout: TIMEOUT });
  },
  'github-desktop': async () => {},
};

async function waitFor(check, timeout = TIMEOUT) {
  const deadline = performance.now() + timeout;
  do {
    try {
      if (await check()) return true;
    } catch (error) {
      // A WebView or renderer can navigate after discovery; retry in the new execution context.
      if (!/Execution context was destroyed|Target closed|navigat/i.test(error.message)) throw error;
    }
    await delay(25);
  } while (performance.now() < deadline);
  return false;
}

async function launch(app, repo, root) {
  const def = APPS[app.key];
  let env = process.env;
  let profile;
  let port;
  const extra = [];
  if (def.kind === 'webview2') {
    profile = await mkdtemp(join(root, 'gitty-profile-'));
    env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1' };
  } else if (def.kind === 'electron') {
    port = nextPort++;
    extra.push(`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1');
  }
  const started = performance.now();
  // Ignored stdio: nothing the app or its daemons inherit can hold this runner open.
  const child = spawn(app.exe, [...extra, ...def.args(repo)], { stdio: 'ignore', env, cwd: dirname(app.exe) });
  await new Promise((done, fail) => { child.once('spawn', done); child.once('error', fail); });
  let browser;
  return {
    child, started,
    async page() {
      const deadline = performance.now() + TIMEOUT;
      if (def.kind === 'webview2') {
        browser = await chromium.connectOverCDP(await webviewEndpoint(profile, child, deadline), { timeout: TIMEOUT });
        return browser.contexts()[0].pages()[0] ?? browser.contexts()[0].waitForEvent('page', { timeout: TIMEOUT });
      }
      await waitFor(() => fetch(`http://127.0.0.1:${port}/json/version`).then(response => response.ok, () => false));
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: TIMEOUT });
      let found;
      await waitFor(async () => {
        for (const page of browser.contexts().flatMap(context => context.pages())) {
          if (!def.title || (await page.title()).includes(def.title)) return (found = page);
        }
        return false;
      });
      if (!found) throw new Error(`${app.key}: no main window page`);
      return found;
    },
    async close() {
      await browser?.close().catch(() => {});
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
      await delay(1500);
      if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

/** Private and working-set bytes and CPU time for each root's live process tree, from one snapshot. */
function families(roots) {
  const processes = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n="created";e={$_.CreationDate.Ticks}},PrivatePageCount,WorkingSetSize,UserModeTime,KernelModeTime | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true }));
  const children = new Map();
  for (const p of processes) children.set(p.ParentProcessId, [...(children.get(p.ParentProcessId) ?? []), p]);
  return roots.map(pid => {
    const root = processes.find(p => p.ProcessId === pid);
    if (!root) return null;
    const members = [];
    for (const queue = [root]; queue.length;) {
      const p = queue.shift();
      members.push(p);
      // Windows keeps a parent PID after the parent exits; only count children created after it.
      for (const child of children.get(p.ProcessId) ?? []) if (child.created >= p.created && child.ProcessId !== p.ProcessId) queue.push(child);
    }
    return {
      privateBytes: members.reduce((sum, p) => sum + Number(p.PrivatePageCount), 0),
      workingSetBytes: members.reduce((sum, p) => sum + Number(p.WorkingSetSize), 0),
      cpu: new Map(members.map(p => [`${p.ProcessId}:${p.created}`, Number(p.UserModeTime) + Number(p.KernelModeTime)])),
      processes: members.length,
    };
  });
}

async function dirBytes(path) {
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    total += entry.isDirectory() ? await dirBytes(full) : (await stat(full)).size;
  }
  return total;
}

/** rAF frame gaps (p95) while 60 wheel steps scroll the element that shows `text`. */
async function scrollGaps(page, text) {
  const box = await page.evaluate(text => {
    const hit = [...document.querySelectorAll('body *')].find(e => e.textContent.includes(text) && ![...e.children].some(c => c.textContent.includes(text)));
    const r = hit?.getBoundingClientRect();
    return r && { x: r.left + Math.min(r.width / 2, 200), y: r.top + r.height / 2 };
  }, text);
  if (!box) return null;
  await page.mouse.move(box.x, box.y);
  const sample = page.evaluate(() => new Promise(done => {
    const gaps = [];
    let previous;
    const frame = now => { if (previous !== undefined) gaps.push(now - previous); previous = now; if (gaps.length < 90) requestAnimationFrame(frame); else done(gaps); };
    requestAnimationFrame(frame);
  }));
  for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, 400); await delay(16); }
  const gaps = (await sample).sort((a, b) => a - b);
  return gaps[Math.ceil(gaps.length * 0.95) - 1];
}

async function measure(scenario, app, repos, root) {
  const repoFor = { history: repos.history, refresh: repos.refresh, 'wide-status': repos.wide, diff: repos.diff, search: repos.history };
  const results = [];
  for (const repo of scenario === 'history' || scenario === 'search' ? repos.historyAll : [repoFor[scenario]]) {
    let session;
    let restore;
    try {
      const result = { repo };
      if (scenario === 'refresh') {
        // Write the commit object before launch; the timed change is only the ref update.
        const old = git(repo, ['rev-parse', 'refs/heads/main']);
        result.subject = `External benchmark commit ${Date.now()}`;
        // Dated just after its parent, so date-sorted lists put it beside HEAD (in view), not above newer side branches.
        const date = `${Number(git(repo, ['log', '-1', '--format=%ct', old])) + 1} +0000`;
        const next = execFileSync('git', ['-c', 'user.name=Bench', '-c', 'user.email=bench@example.com', 'commit-tree', `${old}^{tree}`, '-p', old, '-m', result.subject],
          { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).trim();
        let written = false;
        restore = () => written && git(repo, ['update-ref', 'refs/heads/main', old, next]);
        result.write = () => { git(repo, ['update-ref', 'refs/heads/main', next, old]); written = true; };
      }
      if (scenario === 'search') {
        // About 500 commits back: inside every client's loaded history, out of view at launch.
        result.target = git(repo, ['log', '--skip=500', '-1', '--format=%s', 'HEAD']);
      }
      session = await launch(app, repo, root);
      const page = await session.page();
      const since = start => performance.now() - start;
      if (!await waitFor(() => onRepo(page, app, repo))) throw new Error('the app never showed the repository under test');
      if (scenario === 'wide-status') {
        result.ms = await waitFor(() => page.evaluate(() => /\b10,?000\b/.test(document.body?.innerText ?? ''))) ? since(session.started) : null;
      } else if (scenario === 'diff') {
        await OPEN_DIFF[app.key](page);
        result.ms = await waitFor(() => textShown(page, '(edited)')) ? since(session.started) : null;
        if (result.ms !== null) result.scrollP95Ms = await scrollGaps(page, '(edited)');
      } else {
        const ready = await waitFor(() => page.evaluate(HISTORY[app.key]));
        result.historyMs = ready ? since(session.started) : null;
        if (ready && scenario === 'refresh') {
          await delay(3000); // let launch-time refreshes settle so the watcher, not startup, picks up the change
          const t = performance.now();
          result.write();
          result.ms = await waitFor(() => textShown(page, result.subject), 60_000) ? since(t) : null;
          if (result.ms === null) {
            // Distinguish "refreshes only when focused" from "never noticed the change": give it real window focus.
            try {
              execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
                fileURLToPath(new URL('./focus-windows.ps1', import.meta.url)), '-ProcessId', String(session.child.pid)], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
              const focused = performance.now();
              result.afterFocusMs = await waitFor(() => textShown(page, result.subject), 20_000) ? since(focused) : null;
            } catch (error) {
              result.focusError = String(error.stderr || error.message).trim().split('\n')[0];
            }
          }
        }
        if (ready && scenario === 'search') {
          if (await textShown(page, result.target)) result.note = 'target already visible';
          const t = performance.now();
          const failed = () => textShown(page, 'Search couldn’t finish');
          result.ms = await SEARCH[app.key](page, result.target)
            ? (await waitFor(async () => await textShown(page, result.target) || await failed(), 60_000) && !await failed() ? since(t) : null)
            : undefined;
          if (await failed()) result.error = 'Search couldn’t finish';
        }
        if (scenario === 'history') result.ms = result.historyMs;
      }
      delete result.write;
      results.push(result);
      console.log(`  ${app.key} · ${scenario} · ${repo.split(/[\\/]/).pop()}: ${result.ms === undefined ? 'n/a' : result.ms === null ? 'not shown' : ms(result.ms)}${result.scrollP95Ms ? `, scroll p95 ${ms(result.scrollP95Ms)}` : ''}${'afterFocusMs' in result ? `, after focus ${result.afterFocusMs === null ? 'not shown' : ms(result.afterFocusMs)}` : ''}`);
    } catch (error) {
      results.push({ repo, error: error.message.split('\n')[0] });
      console.log(`  ${app.key} · ${scenario} · ${repo.split(/[\\/]/).pop()}: error ${error.message.split('\n')[0]}`);
    } finally {
      await session?.close();
      restore?.();
    }
  }
  return results;
}

/** All apps open the same repository at once; memory at fixed times, CPU averaged over 10 s windows. */
async function soak(apps, repo, minutes, root) {
  const sessions = [];
  for (const app of apps) sessions.push({ app, session: await launch(app, repo, root) });
  const start = performance.now();
  const samples = Object.fromEntries(apps.map(app => [app.key, []]));
  const marks = [1, 2, 5, 10, 20, 30, 45, 60].filter(m => m <= minutes);
  try {
    for (const minute of marks) {
      await delay(Math.max(0, start + minute * 60_000 - 10_000 - performance.now()));
      const before = families(sessions.map(s => s.session.child.pid));
      const t = performance.now();
      await delay(10_000);
      const after = families(sessions.map(s => s.session.child.pid));
      const seconds = (performance.now() - t) / 1000;
      sessions.forEach(({ app }, i) => {
        const a = after[i], b = before[i];
        // Only processes alive in both snapshots: one that exits in between would otherwise subtract its whole lifetime.
        let cpu100ns = 0;
        if (a && b) for (const [id, time] of a.cpu) if (b.cpu.has(id)) cpu100ns += time - b.cpu.get(id);
        samples[app.key].push({ minute, privateBytes: a?.privateBytes ?? null, workingSetBytes: a?.workingSetBytes ?? null,
          cpuPercent: a && b ? 100 * cpu100ns / (seconds * 1e7) : null, processes: a?.processes ?? null });
      });
      console.log(`  soak ${minute} min: ${apps.map(app => `${app.key} ${Math.round((samples[app.key].at(-1).privateBytes ?? 0) / 2 ** 20)} MiB / ${(samples[app.key].at(-1).cpuPercent ?? NaN).toFixed(1)}%`).join(', ')}`);
    }
  } finally {
    for (const { session } of sessions) await session.close();
  }
  return samples;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return console.log('See the header of scripts/bench/clients-windows.mjs.');
  if (process.platform !== 'win32') throw new Error('This comparison runs on Windows only.');
  const dir = resolve(args.dir ?? benchDir());
  const runs = Number(args.runs ?? 3);
  const minutes = Number(args['soak-minutes'] ?? 30);
  const scenarios = String(args.scenarios ?? SCENARIOS.join(',')).split(',');
  for (const s of scenarios) if (!SCENARIOS.includes(s)) throw new Error(`Unknown scenario ${s}`);
  const apps = [];
  for (const key of Object.keys(APPS)) {
    const path = args[key] ?? (key === 'gitty' ? 'target/release/gitty-bench.exe' : null);
    if (path) apps.push({ key, exe: await realpath(path) });
  }
  const repo = name => join(dir, 'repos', name);
  const repos = { history: repo('large-history'), refresh: repo('large-history'), wide: repo('wide-status'), diff: repo('large-diff'),
    historyAll: [repo('large-history'), repo('linux')].filter(existsSync), soak: existsSync(repo('linux')) ? repo('linux') : repo('large-history') };
  const root = await mkdtemp(join(dir, 'clients-'));
  const report = {
    date: new Date().toISOString(),
    machine: { windows: release(), arch: arch(), cpu: cpus()[0]?.model.trim(), logicalProcessors: cpus().length, memoryBytes: totalmem() },
    git: git(dir, ['--version']), runs, apps, results: {},
  };
  try {
    for (const scenario of scenarios) {
      console.log(`${scenario}`);
      if (scenario === 'disk') {
        // Installed footprint: the app folder for Squirrel/portable apps; Gitty's executable plus its bundled credential manager.
        report.results.disk = {};
        for (const app of apps) {
          const folder = dirname(app.exe);
          report.results.disk[app.key] = app.key === 'gitty'
            ? (await stat(app.exe)).size + (existsSync(join(folder, 'gcm')) ? await dirBytes(join(folder, 'gcm')) : 0)
            : await dirBytes(folder);
          console.log(`  ${app.key}: ${(report.results.disk[app.key] / 2 ** 20).toFixed(0)} MiB`);
        }
      } else if (scenario === 'soak') {
        report.results.soak = { repo: repos.soak, minutes, samples: await soak(apps, repos.soak, minutes, root) };
      } else {
        report.results[scenario] = {};
        for (const app of apps.filter(app => APPS[app.key].kind !== 'native')) {
          report.results[scenario][app.key] = [];
          for (let run = 0; run <= runs; run++) {
            const results = await measure(scenario, app, repos, root);
            if (run) report.results[scenario][app.key].push(...results.map(r => ({ run, ...r })));
          }
        }
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    const out = join(dir, 'results', `clients-windows-${report.date.replace(/[:.]/g, '-')}.json`);
    await mkdir(join(dir, 'results'), { recursive: true });
    await writeFile(out, JSON.stringify(report, null, 2));
    const rows = Object.entries(report.results).filter(([name]) => !['disk', 'soak'].includes(name)).flatMap(([name, byApp]) => {
      const repoNames = [...new Set(Object.values(byApp).flat().map(r => r.repo))];
      return repoNames.map(path => [`${name} · ${path.split(/[\\/]/).pop()}`, ...apps.filter(a => APPS[a.key].kind !== 'native').map(app => {
        const values = (byApp[app.key] ?? []).filter(r => r.repo === path);
        if (values.length && values.every(r => r.ms === undefined)) return 'n/a';
        const done = values.map(r => r.ms).filter(Number.isFinite);
        return `${done.length ? ms(median(done)) : 'not shown'} (${done.length}/${values.length})`;
      })]);
    });
    if (rows.length) console.log(`\n${table(['Median', ...apps.filter(a => APPS[a.key].kind !== 'native').map(a => a.key)], rows)}`);
    console.log(`Raw results: ${out}`);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
