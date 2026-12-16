// Compares Git clients on Windows by what a user waits for, read from what each app actually shows.
//
//   npm run bench:clients:windows -- --gitty target/release/gitty-bench.exe
//     [--gitkraken <app-x.y.z/gitkraken.exe>] [--github-desktop <app-x.y.z/GitHubDesktop.exe>] [--gitcraft <gitcraft.exe>]
//     [--gitty-tui target/release/gitty-cli.exe] [--gitui <gitui.exe>]
//     [--scenarios history,refresh,wide-status,diff,search,soak,disk] [--runs 3] [--soak-minutes 30] [--dir <root>]
//
// Three drivers read the screen: web UIs over a loopback-only debug port (Gitty's WebView2 with a fresh profile
// per launch; Electron apps keep the user's profile), natively drawn windows through window-ocr.ps1 (PrintWindow +
// Windows OCR, ~0.5 s per reading), and terminal apps in a pseudo console through conpty-windows.ps1.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { arch, cpus, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { benchDir, median, ms, parseArgs, table, webviewEndpoint } from './common.mjs';

const APPS = {
  gitty: { kind: 'web', webview2: true, args: repo => [repo] },
  gitkraken: { kind: 'web', args: repo => ['-p', repo], title: 'GitKraken Desktop' },
  'github-desktop': { kind: 'web', args: repo => [`--cli-open=${repo}`] },
  gitcraft: { kind: 'ocr', args: repo => [repo] },
  'gitty-tui': { kind: 'tui', args: () => ['tui'], refreshKey: 'r' },
  // gitui opens on its Status tab; "2" switches to the commit log, as a user would.
  gitui: { kind: 'tui', args: () => [], historyKeys: '2', refreshKey: 'r' },
};
const SCENARIOS = ['history', 'refresh', 'wide-status', 'diff', 'search', 'soak', 'disk'];
const TIMEOUT = 120_000;
// Some clients need minutes to show a 1.5-million-commit history; give every app the same longer limit there.
const HISTORY_TIMEOUT = 300_000;
const TERMINAL = { columns: 160, rows: 48 };
const script = name => fileURLToPath(new URL(`./${name}`, import.meta.url));
let nextPort = 9400;

const git = (cwd, args, env) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26, env: { ...process.env, ...env } }).trim();
/** Letters and digits only: OCR and narrow columns keep a subject's start but not its spacing or punctuation. */
const norm = text => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const key = text => norm(text).slice(0, 14);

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

/** Starts a commit search for `target`; false when the app has none. */
const SEARCH = {
  gitty: async (view, target) => {
    const input = view.page.locator('input[placeholder^="Search commits"]').first();
    await input.fill(target);
    await input.press('Enter');
    return true;
  },
  gitkraken: async (view, target) => {
    await view.page.locator('.message-zone--summary').first().click();
    await view.page.keyboard.press('Control+f');
    const input = view.page.locator('input[placeholder="find commit"]');
    await input.fill(target);
    await input.press('Enter');
    return true;
  },
  'github-desktop': async () => false,
};

/** Types a commit search without submitting it, for apps whose screen is read as text (the query echoes on screen). */
const TYPE_SEARCH = {
  // The magnifier sits just right of the "Terminal" toolbar button and opens a search over all history.
  gitcraft: async (view, target) => {
    const terminal = (await view.lines()).find(line => /Terminal/.test(line.text));
    if (!terminal) throw new Error('GitCraft toolbar not found');
    await view.ocr.ask({ op: 'click', x: terminal.x + terminal.w + 24, y: terminal.y + Math.round(terminal.h / 2) });
    await delay(500);
    await view.ocr.ask({ op: 'type', text: target });
  },
  'gitty-tui': async (view, target) => view.send(`/${target}`),
  // gitui ignores Find until its log has loaded, and the query must not arrive before the popup (an "h" in it
  // would open Help). Press f until the popup's "Confirm" hint shows, then type.
  gitui: async (view, target) => {
    const open = () => view.matches(/Confirm \[/);
    for (const deadline = performance.now() + TIMEOUT; !await open() && performance.now() < deadline;) { await view.send('f'); await delay(500); }
    if (!await open()) throw new Error('gitui Find did not open');
    await view.send(target);
  },
};

/** The 10,000-entry status is listed. gitui shows no total, only a tree it fills once status has loaded. */
const WIDE_STATUS = {
  gitui: view => view.shows('file-0.txt'),
};

/** Opens big.txt's diff as soon as the app allows; GitHub Desktop and gitui show the only change's diff by themselves. */
const OPEN_DIFF = {
  gitty: async view => {
    await view.page.locator('.commit-row.working').first().click({ timeout: TIMEOUT });
    await view.page.locator('.working-file', { hasText: 'big.txt' }).first().click({ timeout: TIMEOUT });
  },
  gitkraken: async view => { await view.page.getByText('big.txt', { exact: true }).first().click({ timeout: TIMEOUT }); },
  'github-desktop': async () => {},
  gitcraft: async view => {
    let file;
    if (!await waitFor(async () => (file = (await view.lines()).find(line => /big\.txt/.test(line.text))))) throw new Error('big.txt not listed');
    await view.ocr.ask({ op: 'click', x: file.x + Math.min(file.w, 40), y: file.y + Math.round(file.h / 2) });
  },
  // Wait for the header's change count: before that the Changes view has nothing to open.
  'gitty-tui': async view => { await waitFor(() => view.matches(/\d+ changed/)); await view.send('w'); },
  gitui: async () => {},
};

async function waitFor(check, timeout = TIMEOUT) {
  const deadline = performance.now() + timeout;
  do {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      // A WebView or renderer can navigate after discovery; retry in the new execution context.
      if (!/Execution context was destroyed|Target closed|navigat/i.test(error.message)) throw error;
    }
    await delay(25);
  } while (performance.now() < deadline);
  return false;
}

/** Enough of a terminal to know what is on screen: cursor moves, erases and printing, ignoring colors. */
export class Screen {
  constructor(columns, rows) {
    this.columns = columns; this.rows = rows; this.x = 0; this.y = 0; this.pending = '';
    this.grid = Array.from({ length: rows }, () => Array(columns).fill(' '));
    this.decoder = new StringDecoder('utf8');
  }
  write(chunk) {
    const s = this.pending + this.decoder.write(chunk);
    this.pending = '';
    for (let i = 0; i < s.length;) {
      if (s[i] === '\x1b') {
        const rest = s.slice(i, i + 256);
        const csi = /^\x1b\[([?>=]?)([0-9;:]*)[ -/]*([@-~])/.exec(rest);
        if (csi) { this.csi(csi[2], csi[3]); i += csi[0].length; continue; }
        const osc = /^\x1b\][\s\S]*?(\x07|\x1b\\)/.exec(s.slice(i));
        if (osc) { i += osc[0].length; continue; }
        if (/^\x1b(\[[?>=]?[0-9;:]*[ -/]*|\][\s\S]*)?$/.test(rest)) { this.pending = s.slice(i); break; } // split across chunks
        i += 2;
        continue;
      }
      const c = s[i++];
      if (c === '\r') this.x = 0;
      else if (c === '\n') this.lineFeed();
      else if (c === '\b') this.x = Math.max(0, this.x - 1);
      else if (c >= ' ') {
        if (this.x >= this.columns) { this.x = 0; this.lineFeed(); }
        this.grid[this.y][this.x++] = c;
      }
    }
  }
  lineFeed() {
    if (this.y < this.rows - 1) this.y++;
    else { this.grid.shift(); this.grid.push(Array(this.columns).fill(' ')); }
  }
  csi(params, final) {
    const n = params.split(';').map(v => Number(v) || 0);
    const count = n[0] || 1;
    const row = this.grid[this.y];
    const clamp = (v, max) => Math.max(0, Math.min(max - 1, v));
    switch (final) {
      case 'H': case 'f': this.y = clamp((n[0] || 1) - 1, this.rows); this.x = clamp((n[1] || 1) - 1, this.columns); break;
      case 'A': this.y = clamp(this.y - count, this.rows); break;
      case 'B': this.y = clamp(this.y + count, this.rows); break;
      case 'C': this.x = clamp(this.x + count, this.columns); break;
      case 'D': this.x = clamp(this.x - count, this.columns); break;
      case 'G': this.x = clamp(count - 1, this.columns); break;
      case 'd': this.y = clamp(count - 1, this.rows); break;
      case 'X': for (let x = this.x; x < Math.min(this.columns, this.x + count); x++) row[x] = ' '; break;
      case 'K': {
        const [from, to] = n[0] === 1 ? [0, this.x + 1] : n[0] === 2 ? [0, this.columns] : [this.x, this.columns];
        for (let x = from; x < to; x++) row[x] = ' ';
        break;
      }
      case 'J':
        if (n[0] === 2 || n[0] === 3) this.grid.forEach(r => r.fill(' '));
        else if (!n[0]) { for (let x = this.x; x < this.columns; x++) row[x] = ' '; for (let y = this.y + 1; y < this.rows; y++) this.grid[y].fill(' '); }
        break;
      default: break; // colors, modes and queries do not change the text
    }
  }
  lines() { return this.grid.map(r => r.join('')); }
}

/** GitCraft's session file; it reopens saved tabs and keeps a saved active tab over the requested repository. */
const GITCRAFT_STATE = join(process.env.APPDATA ?? '', 'gitcraft', 'data', 'app.ron');

/** Starts GitCraft with no saved tabs, like Gitty's fresh profile; other settings stay as the user left them. */
async function resetGitCraftTabs() {
  if (!existsSync(GITCRAFT_STATE)) return;
  // Text edit: the file is JSON-like with trailing commas, not strict JSON.
  const state = await readFile(GITCRAFT_STATE, 'utf8');
  await writeFile(GITCRAFT_STATE, state.replace(/open:\[[^\]]*\]/, 'open:[]').replace(/active:\d+/, 'active:0'));
}

async function launch(app, repo, root) {
  const def = APPS[app.key];
  if (def.kind === 'tui') return launchTerminal(app, repo);
  if (app.key === 'gitcraft') await resetGitCraftTabs();
  let env = process.env;
  let profile;
  let port;
  const extra = [];
  if (def.webview2) {
    profile = await mkdtemp(join(root, 'gitty-profile-'));
    env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1' };
  } else if (def.kind === 'web') {
    port = nextPort++;
    extra.push(`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1');
  }
  const started = performance.now();
  // Ignored stdio: nothing the app or its daemons inherit can hold this runner open.
  const child = spawn(app.exe, [...extra, ...def.args(repo)], { stdio: 'ignore', env, cwd: dirname(app.exe) });
  await new Promise((done, fail) => { child.once('spawn', done); child.once('error', fail); });
  let browser;
  let ocr;
  return {
    pid: child.pid, started,
    async view() {
      if (def.kind === 'ocr') {
        ocr = ocrClient(child.pid);
        if (!await waitFor(async () => (await ocr.ask({ op: 'text' })).lines?.length)) throw new Error('no readable window');
        await ocr.ask({ op: 'maximize' });
        return ocrView(ocr);
      }
      const deadline = performance.now() + TIMEOUT;
      let page;
      if (def.webview2) {
        browser = await chromium.connectOverCDP(await webviewEndpoint(profile, child, deadline), { timeout: TIMEOUT });
        page = browser.contexts()[0].pages()[0] ?? await browser.contexts()[0].waitForEvent('page', { timeout: TIMEOUT });
      } else {
        await waitFor(() => fetch(`http://127.0.0.1:${port}/json/version`).then(response => response.ok, () => false));
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: TIMEOUT });
        await waitFor(async () => {
          for (const candidate of browser.contexts().flatMap(context => context.pages())) {
            if (!def.title || (await candidate.title()).includes(def.title)) return (page = candidate);
          }
          return false;
        });
        if (!page) throw new Error(`${app.key}: no main window page`);
      }
      return webView(page, app, repo);
    },
    async close() {
      ocr?.close();
      await browser?.close().catch(() => {});
      kill(child.pid);
      await delay(1500);
      if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

async function launchTerminal(app, repo) {
  const def = APPS[app.key];
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script('conpty-windows.ps1'),
    '-CommandLine', [`"${app.exe}"`, ...def.args(repo)].join(' '), '-WorkingDirectory', repo,
    '-Columns', String(TERMINAL.columns), '-Rows', String(TERMINAL.rows)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const screen = new Screen(TERMINAL.columns, TERMINAL.rows);
  // Keys typed before the app first draws can be dropped while it sets up the console, so hold them until then.
  let drawn;
  const firstDraw = new Promise(done => { drawn = done; });
  helper.stdout.on('data', chunk => { screen.write(chunk); if (screen.lines().some(line => line.trim())) drawn(); });
  let errors = '';
  // The clock starts when the pseudo console has created the app, not while PowerShell compiles the helper.
  const started = await new Promise((done, fail) => {
    helper.stderr.on('data', chunk => { errors += chunk; if (/PID \d+/.test(errors)) done(performance.now()); });
    helper.once('exit', code => fail(new Error(`ConPTY helper exited ${code}: ${errors.trim()}`)));
  });
  const pid = Number(/PID (\d+)/.exec(errors)[1]);
  const send = async keys => { await firstDraw; await delay(200); helper.stdin.write(keys); };
  return {
    pid, started,
    async view() { return tuiView(screen, send); },
    async close() { kill(pid); helper.kill(); await delay(500); },
  };
}

function kill(pid) {
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
}

function ocrClient(pid) {
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script('window-ocr.ps1'), '-ProcessId', String(pid)],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const replies = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  let queue = Promise.resolve();
  return {
    // One command at a time: the helper answers in order on a single pipe.
    ask: op => (queue = queue.then(async () => {
      helper.stdin.write(`${JSON.stringify(op)}\n`);
      const reply = await replies.next();
      if (reply.done) throw new Error('OCR helper exited');
      return JSON.parse(Buffer.from(reply.value.trim(), 'base64').toString('utf8'));
    })),
    close: () => helper.kill(),
  };
}

/** `rows()` yields { row, text } for each line on screen; `row` identifies its position (terminal line or OCR y). */
const textView = rows => ({
  async rowsWith(text, length = 14) { const k = norm(text).slice(0, length); return new Set((await rows()).filter(r => norm(r.text).includes(k)).map(r => r.row)); },
  async shows(text) { return (await this.rowsWith(text)).size > 0; },
  async matches(pattern) { return pattern.test((await rows()).map(r => r.text).join('\n')); },
  async onRepo() { return true; }, // checks below look for repository-specific text
  async history(subjects) { const screen = (await rows()).map(r => norm(r.text)); return subjects.filter(s => screen.some(line => line.includes(s))).length >= 3; },
});

function webView(page, app, repo) {
  const text = () => page.evaluate(() => document.body?.innerText ?? '');
  return {
    page,
    shows: async value => (await text()).includes(value),
    matches: async pattern => pattern.test(await text()),
    // Electron clients restore other repositories; only count checks once the toolbar names the one under test.
    onRepo: async () => !!APPS[app.key].webview2 || new RegExp(`repository\\s+${repo.split(/[\\/]/).pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(await text()),
    history: () => page.evaluate(HISTORY[app.key]),
    scrollGaps: target => scrollGaps(page, target),
  };
}

function ocrView(ocr) {
  const lines = async () => (await ocr.ask({ op: 'text' })).lines ?? [];
  // OCR line heights are ~14 px; rounding y groups a line's readings across frames.
  const view = textView(async () => (await lines()).map(line => ({ row: Math.round(line.y / 10), text: line.text })));
  return Object.assign(view, { ocr, lines, enter: () => ocr.ask({ op: 'key', vk: 13 }) });
}

function tuiView(screen, send) {
  const view = textView(async () => screen.lines().map((text, row) => ({ row, text })));
  return Object.assign(view, { send, screen, enter: () => send('\r') });
}

/** Private and working-set bytes and CPU time for each root's live process tree, from one snapshot. */
export function families(roots) {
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

/** The newest commits' subject keys, across all branches and on HEAD alone (some logs show only HEAD's history). */
// 1,000 deep: some apps open their list hundreds of commits below the newest (GitCraft on the Linux kernel).
const subjectsOf = repo => [...new Set([...git(repo, ['log', '--all', '--date-order', '-n', '1000', '--format=%s']).split('\n'),
  ...git(repo, ['log', '-n', '1000', '--format=%s', 'HEAD']).split('\n')]
  // 10 characters: with hundreds of graph lanes, a terminal's subject column can be that narrow.
  .map(subject => norm(subject).slice(0, 10)).filter(k => k.length >= 8))];

/** The external commit was noticed. The Gitty TUI doesn't scroll to HEAD, so its header's ahead count is the sign. */
const REFRESH_SEEN = {
  'gitty-tui': view => view.matches(/main\s+↑1\b/),
};

async function measure(scenario, app, repos, root) {
  const def = APPS[app.key];
  const repoFor = { history: repos.history, refresh: repos.refresh, 'wide-status': repos.wide, diff: repos.diff, search: repos.history };
  const results = [];
  for (const repo of scenario === 'history' || scenario === 'search' ? repos.historyAll : [repoFor[scenario]]) {
    let session;
    let restore;
    try {
      const result = { repo };
      const subjects = def.kind === 'web' ? null : subjectsOf(repo);
      if (scenario === 'refresh') {
        // Write the commit object before launch; the timed change is only the ref update. A short, distinctive
        // subject survives narrow columns and OCR.
        const old = git(repo, ['rev-parse', 'refs/heads/main']);
        result.subject = `Bench refresh ${String(Date.now()).slice(-6)}`;
        // Dated just after its parent, so date-sorted lists put it beside HEAD (in view), not above newer side branches.
        const date = `${Number(git(repo, ['log', '-1', '--format=%ct', old])) + 1} +0000`;
        const next = git(repo, ['-c', 'user.name=Bench', '-c', 'user.email=bench@example.com', 'commit-tree', `${old}^{tree}`, '-p', old, '-m', result.subject],
          { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
        let written = false;
        restore = () => written && git(repo, ['update-ref', 'refs/heads/main', old, next]);
        result.write = () => { git(repo, ['update-ref', 'refs/heads/main', next, old]); written = true; };
      }
      if (scenario === 'search') {
        // About 500 commits back: inside every client's loaded history, out of view at launch.
        result.target = git(repo, ['log', '--skip=500', '-1', '--format=%s', 'HEAD']);
        // Every app searches the subject's first words: some finds treat a full subject's / or . specially.
        result.query = result.target.slice(0, 24).replace(/\s+\S*$/, '');
      }
      session = await launch(app, repo, root);
      const view = await session.view();
      const since = start => performance.now() - start;
      if (!await waitFor(() => view.onRepo())) throw new Error('the app never showed the repository under test');
      if (scenario === 'wide-status') {
        result.ms = await waitFor(() => WIDE_STATUS[app.key]?.(view) ?? view.matches(/\b10,?000\b/)) ? since(session.started) : null;
      } else if (scenario === 'diff') {
        await OPEN_DIFF[app.key](view);
        result.ms = await waitFor(() => view.shows('(edited)')) ? since(session.started) : null;
        if (result.ms !== null && view.scrollGaps) result.scrollP95Ms = await scrollGaps(view.page, '(edited)');
      } else {
        if (def.historyKeys) view.send(def.historyKeys);
        const ready = await waitFor(() => view.history(subjects), HISTORY_TIMEOUT);
        result.historyMs = ready ? since(session.started) : null;
        if (!ready && def.kind !== 'web') result.screen = view.screen?.lines().map(line => line.trimEnd()) ?? (await view.lines()).map(line => `${line.y} ${line.text}`);
        if (ready && scenario === 'refresh') {
          await delay(3000); // let launch-time refreshes settle so the watcher, not startup, picks up the change
          const t = performance.now();
          result.write();
          const seen = () => REFRESH_SEEN[app.key]?.(view) ?? view.shows(result.subject);
          result.ms = await waitFor(seen, 60_000) ? since(t) : null;
          if (result.ms === null && def.refreshKey) {
            // Terminal apps that don't watch the repository: how quickly the change shows after their refresh key.
            const pressed = performance.now();
            await view.send(def.refreshKey);
            result.afterRefreshKeyMs = await waitFor(seen, 20_000) ? since(pressed) : null;
          } else if (result.ms === null) {
            // Distinguish "refreshes only when focused" from "never noticed the change": give it real window focus.
            try {
              execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script('focus-windows.ps1'), '-ProcessId', String(session.pid)],
                { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
              const focused = performance.now();
              result.afterFocusMs = await waitFor(() => view.shows(result.subject), 20_000) ? since(focused) : null;
            } catch (error) {
              result.focusError = String(error.stderr || error.message).trim().split('\n')[0];
            }
          }
        }
        if (ready && scenario === 'search') {
          if (await view.shows(result.target)) result.note = 'target already visible';
          // Gitty's search error, as the desktop app and the TUI word it.
          const failed = async () => await view.shows('Search couldn’t finish') || await view.shows('Non-UTF-8 Git paths or metadata');
          if (TYPE_SEARCH[app.key]) {
            // The typed query echoes on screen; time from Enter until the commit shows on any other row.
            await TYPE_SEARCH[app.key](view, result.query);
            await delay(700);
            const echo = await view.rowsWith(result.query);
            const t = performance.now();
            await view.enter();
            // A commit row continues past the query ("… update src/m"); status lines that only repeat it don't count.
            const resultLength = norm(result.query).length + 4;
            result.ms = await waitFor(async () => [...await view.rowsWith(result.target, resultLength)].some(row => !echo.has(row)) || await failed(), TIMEOUT)
              && !await failed() ? since(t) : null;
            if (await failed()) result.error = 'Search couldn’t finish';
            // Keep what was on screen when a search isn't seen, so a miss can be told from a broken check.
            if (result.ms === null) result.screen = view.screen?.lines().map(line => line.trimEnd()) ?? (await view.lines()).map(line => `${line.y} ${line.text}`);
            if (result.ms === null) result.echoRows = [...echo];
          } else {
            const t = performance.now();
            result.ms = await SEARCH[app.key](view, result.query)
              ? (await waitFor(async () => await view.shows(result.target) || await failed(), TIMEOUT) && !await failed() ? since(t) : null)
              : undefined;
            if (await failed()) result.error = 'Search couldn’t finish';
          }
        }
        if (scenario === 'history') result.ms = result.historyMs;
      }
      delete result.write;
      results.push(result);
      console.log(`  ${app.key} · ${scenario} · ${repo.split(/[\\/]/).pop()}: ${result.ms === undefined ? 'n/a' : result.ms === null ? 'not shown' : ms(result.ms)}${result.scrollP95Ms ? `, scroll p95 ${ms(result.scrollP95Ms)}` : ''}${'afterFocusMs' in result ? `, after focus ${result.afterFocusMs === null ? 'not shown' : ms(result.afterFocusMs)}` : ''}${'afterRefreshKeyMs' in result ? `, after refresh key ${result.afterRefreshKeyMs === null ? 'not shown' : ms(result.afterRefreshKeyMs)}` : ''}`);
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
      const before = families(sessions.map(s => s.session.pid));
      const t = performance.now();
      await delay(10_000);
      const after = families(sessions.map(s => s.session.pid));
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
    const path = args[key] ?? (key === 'gitty' && !args['no-gitty'] ? 'target/release/gitty-bench.exe' : null);
    if (path) apps.push({ key, exe: await realpath(path) });
  }
  const repo = name => join(dir, 'repos', name);
  const repos = { history: repo('large-history'), refresh: repo('large-history'), wide: repo('wide-status'), diff: repo('large-diff'),
    historyAll: [repo('large-history'), repo('linux')].filter(existsSync), soak: existsSync(repo('linux')) ? repo('linux') : repo('large-history') };
  const root = await mkdtemp(join(dir, 'clients-'));
  const gitcraftState = apps.some(app => app.key === 'gitcraft') && existsSync(GITCRAFT_STATE) ? await readFile(GITCRAFT_STATE) : null;
  const report = {
    date: new Date().toISOString(),
    machine: { windows: release(), arch: arch(), cpu: cpus()[0]?.model.trim(), logicalProcessors: cpus().length, memoryBytes: totalmem() },
    git: git(dir, ['--version']), runs, apps, results: {},
  };
  try {
    for (const scenario of scenarios) {
      console.log(`${scenario}`);
      if (scenario === 'disk') {
        // Installed footprint: the app folder for installed/portable apps; Gitty's executable plus its bundled
        // credential manager; a terminal app's single executable.
        report.results.disk = {};
        for (const app of apps) {
          const folder = dirname(app.exe);
          report.results.disk[app.key] = app.key === 'gitty'
            ? (await stat(app.exe)).size + (existsSync(join(folder, 'gcm')) ? await dirBytes(join(folder, 'gcm')) : 0)
            : APPS[app.key].kind === 'tui' ? (await stat(app.exe)).size : await dirBytes(folder);
          console.log(`  ${app.key}: ${(report.results.disk[app.key] / 2 ** 20).toFixed(0)} MiB`);
        }
      } else if (scenario === 'soak') {
        report.results.soak = { repo: repos.soak, minutes, samples: await soak(apps, repos.soak, minutes, root) };
      } else {
        report.results[scenario] = {};
        for (const app of apps) {
          report.results[scenario][app.key] = [];
          for (let run = 0; run <= runs; run++) {
            const results = await measure(scenario, app, repos, root);
            if (run) report.results[scenario][app.key].push(...results.map(r => ({ run, ...r })));
          }
        }
      }
    }
  } finally {
    if (gitcraftState) await writeFile(GITCRAFT_STATE, gitcraftState);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    const out = join(dir, 'results', `clients-windows-${report.date.replace(/[:.]/g, '-')}.json`);
    await mkdir(join(dir, 'results'), { recursive: true });
    await writeFile(out, JSON.stringify(report, null, 2));
    const rows = Object.entries(report.results).filter(([name]) => !['disk', 'soak'].includes(name)).flatMap(([name, byApp]) => {
      const repoNames = [...new Set(Object.values(byApp).flat().map(r => r.repo))];
      return repoNames.map(path => [`${name} · ${path.split(/[\\/]/).pop()}`, ...apps.map(app => {
        const values = (byApp[app.key] ?? []).filter(r => r.repo === path);
        if (values.length && values.every(r => r.ms === undefined)) return 'n/a';
        const done = values.map(r => r.ms).filter(Number.isFinite);
        return `${done.length ? ms(median(done)) : 'not shown'} (${done.length}/${values.length})`;
      })]);
    });
    if (rows.length) console.log(`\n${table(['Median', ...apps.map(a => a.key)], rows)}`);
    console.log(`Raw results: ${out}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
