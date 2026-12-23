// Compares terminal Git clients on macOS and Linux by what a user waits for, read from a virtual terminal.
//
//   npm run bench:tui -- --gitty-tui target/release/gitty-cli --gitui "$(command -v gitui)"
//     --lazygit "$(command -v lazygit)" --tig "$(command -v tig)"
//     [--repos linux,large-history] [--scenarios history,refresh,search,soak,disk]
//     [--runs 3] [--soak-minutes 2] [--search-back 500] [--dir <root>]
//
// Each client runs in a 160×48 pseudo terminal through `script`, so the same keys and the same screen checks
// apply to every one of them. History on screen counts when three of the newest commit subjects are visible.
// It is the scenario the published terminal-client numbers use ("reading the whole history").
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { benchDir, median, ms, parseArgs, table } from './common.mjs';
import { Screen } from './screen.mjs';

const TERMINAL = { columns: 160, rows: 48 };
const TIMEOUT = 30_000;
const HISTORY_TIMEOUT = 300_000;
const SCENARIOS = ['history', 'refresh', 'search', 'soak', 'disk'];
// findKey opens the client's own search; historyKeys switches to the commit list where the client opens elsewhere.
// skips name the scenarios a client has no matching feature for, so they read "n/a" instead of "not shown".
const APPS = {
  'gitty-tui': { args: () => ['tui'], findKey: '/', refreshKey: 'r' },
  // gitui ignores Find until its log has loaded and before its popup is up; its hint is the sign it is ready.
  gitui: { args: () => [], findKey: 'f', findReady: /Confirm \[/, historyKeys: '2', skips: ['refresh'] },
  // lazygit watches the repository itself and refreshes; its "/" filters the list instead of finding a commit.
  lazygit: { args: () => [], skips: ['search'] },
  tig: { args: () => [], refreshKey: 'R', skips: ['search'] },
};

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
/** Letters and digits only: a narrow subject column keeps a subject's start but not its spacing or punctuation. */
const norm = text => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const script = name => fileURLToPath(new URL(`./${name}`, import.meta.url));

async function waitFor(check, timeout = TIMEOUT) {
  const deadline = performance.now() + timeout;
  do {
    const value = await Promise.resolve().then(check).catch(() => false);
    if (value) return value;
    await delay(25);
  } while (performance.now() < deadline);
  return false;
}

/** The newest commits' subject keys, across all branches and on HEAD alone (some logs show only HEAD's history). */
const subjectsOf = repo => [...new Set([...git(repo, ['log', '--all', '--date-order', '-n', '1000', '--format=%s']).split('\n'),
  ...git(repo, ['log', '-n', '1000', '--format=%s', 'HEAD']).split('\n')]
  .map(subject => norm(subject).slice(0, 10)).filter(k => k.length >= 8))];

function tuiView(screen, send) {
  const rows = () => screen.lines().map((text, row) => ({ row, text }));
  return {
    send, screen,
    async rowsWith(text, length = 14) { const k = norm(text).slice(0, length); return new Set(rows().filter(r => norm(r.text).includes(k)).map(r => r.row)); },
    async shows(text) { return (await this.rowsWith(text)).size > 0; },
    async matches(pattern) { return pattern.test(rows().map(r => r.text).join('\n')); },
    async history(subjects) { const lines = rows().map(r => norm(r.text)); return subjects.filter(s => lines.some(line => line.includes(s))).length >= 3; },
    enter: async () => send('\r'),
  };
}

/** Starts the client in a pseudo terminal; keys are held until it first draws, while it sets up the console. */
function launch(app, repo) {
  const def = APPS[app.key];
  const child = spawn('python3', [script('pty-bridge.py'), String(TERMINAL.columns), String(TERMINAL.rows), app.exe, ...def.args(repo)],
    { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
      env: { ...process.env, TERM: 'xterm-256color', COLUMNS: String(TERMINAL.columns), LINES: String(TERMINAL.rows) } });
  const started = performance.now();
  const screen = new Screen(TERMINAL.columns, TERMINAL.rows);
  let drawn;
  const firstDraw = new Promise(done => { drawn = done; });
  child.stdout.on('data', chunk => { screen.write(chunk); if (screen.lines().some(line => line.trim())) drawn(); });
  child.stderr.on('data', () => {});
  const send = async keys => { await firstDraw; await delay(250); child.stdin.write(keys); };
  return {
    pid: child.pid, started, screen,
    async view() { return tuiView(screen, send); },
    async close() {
      // The client owns the pseudo terminal, so kill the group: `script` alone leaves it running.
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
      await delay(300);
    },
  };
}

/** Resident bytes, CPU time and process count for the live tree under `root`, from one `ps` snapshot. */
function family(root) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,time='], { encoding: 'utf8' }).trim().split('\n').map(line => {
    const [pid, ppid, rss, ...rest] = line.trim().split(/\s+/);
    return { pid: Number(pid), ppid: Number(ppid), rss: Number(rss) * 1024, time: rest.join(' ') };
  });
  const cpuSeconds = text => {
    const [days, clock] = text.includes('-') ? text.split('-') : [0, text];
    const parts = clock.split(':').map(Number);
    return Number(days) * 86_400 + (parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1]);
  };
  const members = [];
  for (const queue = [root]; queue.length;) {
    const pid = queue.shift();
    const found = rows.find(p => p.pid === pid);
    if (!found) continue;
    members.push(found);
    for (const child of rows) if (child.ppid === found.pid) queue.push(child.pid);
  }
  return { rss: members.reduce((sum, p) => sum + p.rss, 0), cpu: members.reduce((sum, p) => sum + cpuSeconds(p.time), 0), processes: members.length };
}

async function measure(scenario, app, repo, searchBack) {
  const def = APPS[app.key];
  const result = { repo };
  if (def.skips?.includes(scenario)) return { repo, ms: undefined };
  let session;
  let restore;
  try {
    if (scenario === 'refresh') {
      // The commit object is written before launch; the timed change is only the branch update.
      const branch = `refs/heads/${git(repo, ['symbolic-ref', '--short', 'HEAD'])}`;
      const old = git(repo, ['rev-parse', branch]);
      result.subject = `Bench refresh ${String(Date.now()).slice(-6)}`;
      // Dated just after its parent, so date-sorted lists put it beside HEAD, not above newer side branches.
      const date = `${Number(git(repo, ['log', '-1', '--format=%ct', old])) + 1} +0000`;
      const next = git(repo, ['-c', 'user.name=Bench', '-c', 'user.email=bench@example.com', 'commit-tree', `${old}^{tree}`, '-p', old, '-m', result.subject]);
      let written = false;
      restore = () => written && git(repo, ['update-ref', branch, old, next]);
      result.write = () => { git(repo, ['update-ref', branch, next, old]); written = true; };
    }
    if (scenario === 'search') {
      // Out of view at launch but inside the loaded history: 500 back by default, fewer for a 48-row terminal.
      result.target = git(repo, ['log', `--skip=${searchBack}`, '-1', '--format=%s', 'HEAD']);
      result.query = result.target.slice(0, 24).replace(/\s+\S*$/, '');
    }
    // Read the subjects before launch: `git log` on a 1.5-million-commit repository blocks this process,
    // and time taken here would be charged to the client's launch.
    const subjects = subjectsOf(repo);
    session = launch(app, repo);
    const view = await session.view();
    const since = start => performance.now() - start;
    if (def.historyKeys) await view.send(def.historyKeys);
    const ready = await waitFor(() => view.history(subjects), HISTORY_TIMEOUT);
    result.historyMs = ready ? since(session.started) : null;
    if (!ready) result.screen = session.screen.lines().map(line => line.trimEnd());
    if (ready && scenario === 'refresh') {
      await delay(3000); // let launch-time refreshes settle, so the watcher picks up the change
      const t = performance.now();
      result.write();
      // The Gitty TUI keeps HEAD off screen when it is scrolled elsewhere, so its header's ahead count counts.
      const seen = () => view.shows(result.subject) || (app.key === 'gitty-tui' && view.matches(/\bmain\s+↑1\b/));
      const watching = await waitFor(seen, 60_000);
      result.ms = watching ? since(t) : null;
      if (result.ms === null && def.refreshKey) {
        // Clients that don't watch the repository: how fast the change shows after their refresh key.
        const pressed = performance.now();
        await view.send(def.refreshKey);
        result.afterRefreshKeyMs = await waitFor(seen, 20_000) ? since(pressed) : null;
      }
    }
    if (ready && scenario === 'search') {
      const t = performance.now();
      if (def.findReady) {
        for (const deadline = performance.now() + TIMEOUT; !await view.matches(def.findReady) && performance.now() < deadline;) {
          await view.send(def.findKey);
          await delay(500);
        }
        if (!await view.matches(def.findReady)) throw new Error('the find popup never opened');
      } else {
        await view.send(def.findKey);
        await delay(500);
      }
      await view.send(result.query);
      await delay(700);
      const echo = await view.rowsWith(result.query);
      const typed = performance.now();
      await view.enter();
      // A commit row continues past the query ("… update src/m"); a status line that only repeats it does not count.
      const length = norm(result.query).length + 4;
      const found = await waitFor(async () => [...await view.rowsWith(result.target, length)].some(row => !echo.has(row)), TIMEOUT);
      result.ms = found ? since(t) : null;
      result.searchMs = since(typed);
      // Gitty refuses to search repositories it cannot map to its JSON contract, such as the Linux kernel.
      if (result.ms === null && (await view.matches(/Non-UTF-8|Search couldn’t finish/))) result.error = 'search refused: non-UTF-8 data';
      if (result.ms === null) result.screen = session.screen.lines().map(line => line.trimEnd());
    }
    if (scenario === 'history') result.ms = result.historyMs;
    return result;
  } catch (error) {
    return { repo, error: error.message.split('\n')[0] };
  } finally {
    await session?.close();
    restore?.();
  }
}

/** One client stays open on the repository; memory at fixed minutes and CPU averaged over a 10 s window. */
async function soak(app, repo, minutes) {
  const marks = [1, 2, 5, 10, 20, 30, 45, 60].filter(m => m <= minutes);
  const session = launch(app, repo);
  const samples = [];
  try {
    await waitFor(() => session.screen.lines().some(line => line.trim()), TIMEOUT);
    for (const mark of marks) {
      // The CPU window ends at the mark, so every client is sampled at the same age.
      await delay(Math.max(0, session.started + mark * 60_000 - 10_000 - performance.now()));
      const before = family(session.pid);
      const t = performance.now();
      await delay(10_000);
      const after = family(session.pid);
      const seconds = (performance.now() - t) / 1000;
      samples.push({ minute: mark, rss: after.rss, cpuPercent: 100 * (after.cpu - before.cpu) / seconds, processes: after.processes });
      console.log(`  soak ${mark} min · ${app.key}: ${Math.round(after.rss / 2 ** 20)} MiB, ${samples.at(-1).cpuPercent.toFixed(1)}% of one core`);
    }
  } finally {
    await session.close();
  }
  return samples;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return console.log('See the header of scripts/bench/tui.mjs.');
  if (platform() === 'win32') throw new Error('This comparison runs on macOS and Linux; use bench:clients:windows on Windows.');
  const dir = resolve(args.dir ?? benchDir());
  const runs = Number(args.runs ?? 3);
  const minutes = Number(args['soak-minutes'] ?? 2);
  const searchBack = Number(args['search-back'] ?? 500);
  const scenarios = String(args.scenarios ?? SCENARIOS.join(',')).split(',');
  for (const scenario of scenarios) if (!SCENARIOS.includes(scenario)) throw new Error(`Unknown scenario ${scenario}`);
  const repos = String(args.repos ?? 'linux,large-history').split(',').map(name => join(dir, 'repos', name)).filter(existsSync);
  if (!repos.length) throw new Error('No fixture found; run npm run bench:fixtures -- --linux first.');
  const apps = [];
  for (const key of Object.keys(APPS)) if (args[key]) apps.push({ key, exe: await realpath(args[key]) });
  if (!apps.length) throw new Error('Pass at least one client, such as --gitty-tui target/release/gitty-cli.');
  const report = {
    date: new Date().toISOString(),
    machine: { platform: platform(), os: release(), arch: arch(), cpu: cpus()[0]?.model.trim(), logicalProcessors: cpus().length, memoryBytes: totalmem() },
    git: git(dir, ['--version']), terminal: TERMINAL, runs, apps, results: {},
  };
  try {
    for (const scenario of scenarios) {
      console.log(scenario);
      if (scenario === 'disk') {
        report.results.disk = {};
        for (const app of apps) {
          report.results.disk[app.key] = (await stat(app.exe)).size;
          console.log(`  ${app.key}: ${(report.results.disk[app.key] / 2 ** 20).toFixed(1)} MiB`);
        }
      } else if (scenario === 'soak') {
        report.results.soak = { repo: repos[0], minutes, samples: {} };
        for (const app of apps) report.results.soak.samples[app.key] = await soak(app, repos[0], minutes);
      } else {
        report.results[scenario] = {};
        for (const app of apps) {
          report.results[scenario][app.key] = [];
          // History, search and refresh run on every fixture, so each client is asked the same questions.
          const targets = repos;
          for (let run = 0; run <= runs; run++) {
            for (const repo of targets) {
              const result = await measure(scenario, app, repo, searchBack);
              if (run) report.results[scenario][app.key].push({ run, ...result });
              console.log(`  ${app.key} · ${scenario} · ${basename(repo)}: ${result.error ? `error ${result.error}` : result.ms === undefined ? 'n/a' : result.ms === null ? 'not shown' : ms(result.ms)}${result.afterRefreshKeyMs !== undefined ? `, after refresh key ${result.afterRefreshKeyMs === null ? 'not shown' : ms(result.afterRefreshKeyMs)}` : ''}`);
            }
          }
        }
      }
    }
  } finally {
    const out = join(dir, 'results', `tui-${report.date.replace(/[:.]/g, '-')}.json`);
    await mkdir(join(dir, 'results'), { recursive: true });
    await writeFile(out, JSON.stringify(report, null, 2));
    const rows = Object.entries(report.results).filter(([name]) => !['disk', 'soak'].includes(name)).flatMap(([name, byApp]) => {
      const names = [...new Set(Object.values(byApp).flat().map(r => r.repo))];
      return names.map(path => [`${name} · ${basename(path)}`, ...apps.map(app => {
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
