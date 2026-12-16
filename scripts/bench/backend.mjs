// Times Gitty's native backend against the benchmark repositories.
//
//   node scripts/bench/backend.mjs [--repos a,b,c] [--iterations 5] [--dir <path>] [--full-history]
//
// Builds the ignored `bench_tests::backend_benchmark` test in release mode and
// runs it against each repository (defaults: every fixture from fixtures.mjs).
// --iterations counts warm samples; the first sample is reported separately.
// --full-history adds a verified walk to cursor exhaustion. For commit-graph A/B,
// set core.commitGraph on a disposable fixture and write its graph before the on run.
// Results are written to <dir>/results/backend-<timestamp>.json.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, delimiter, join, resolve } from 'node:path';
import { benchDir, median, ms, parseArgs, table } from './common.mjs';
import { backendPackage } from './backend-package.mjs';

const args = parseArgs(process.argv.slice(2));
const iterations = args.iterations ?? '5';
if (!/^[0-9]+$/.test(iterations) || !Number.isSafeInteger(Number(iterations)) || Number(iterations) < 1) {
  throw new Error('--iterations must be a positive integer');
}
const dir = resolve(args.dir ?? benchDir());
const fullHistory = args['full-history'] === true;
const fixtures = join(dir, 'repos');
const repos = typeof args.repos === 'string'
  ? args.repos.split(',').map(path => resolve(path))
  : existsSync(fixtures) ? readdirSync(fixtures).map(name => join(fixtures, name)) : [];
if (!repos.length) throw new Error('No repositories: run `npm run bench:fixtures` or pass --repos');
await mkdir(join(dir, 'results'), { recursive: true });
const out = join(dir, 'results', `backend-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);

// Rust's Windows split_paths accepts quoted entries containing semicolons.
const repoPaths = repos.map(path => process.platform === 'win32' ? `"${path}"` : path).join(delimiter);
const benchmark = backendPackage(process.cwd());
const run = spawnSync('cargo', ['test', '--release', '--manifest-path', benchmark.manifest, '--lib', 'bench_tests::backend_benchmark', '--', '--ignored', '--exact', '--nocapture'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    GITTY_BENCH_REPOS: repoPaths,
    GITTY_BENCH_ITERATIONS: String(Number(iterations)),
    GITTY_BENCH_FULL_HISTORY: fullHistory ? '1' : '0',
    GITTY_BENCH_OUT: out,
  },
});
if (run.error) throw run.error;
if (run.status !== 0) process.exitCode = run.status ?? 1;
if (!existsSync(out)) throw new Error(`Backend benchmark did not write ${out}`);

const report = JSON.parse(await readFile(out, 'utf8'));
const scenarios = ['tabOpenTotal', 'open', 'snapshotRefresh', 'snapshotHistoryRefresh', 'state', 'status', 'historyFirstPage', 'history5000', 'commitDetail', 'commitEditEligibility', 'commitFiles', 'search', 'rawGitStatus', 'rawGitFirst200'];
if (fullHistory) scenarios.push('historyFull');
const cell = result => {
  if (!result) return null;
  if (result.error) return 'error';
  const warm = result.millis.length ? `${ms(median(result.millis))} (${result.spawns} last)` : '–';
  const first = result.first ? `${ms(result.first.millis)} (${result.first.spawns})` : '–';
  const rows = result.rows === undefined ? '' : `; ${result.rows} rows`;
  return `${first} / ${warm}${rows}`;
};
console.log('\nFirst sample / warm median (Git processes: first / last warm sample)\n');
console.log(table(['Scenario', ...report.map(repo => basename(repo.path))], scenarios.map(name => [name, ...report.map(repo => cell(repo.results?.[name]))])));
for (const repo of report) {
  const errors = Object.entries(repo.results ?? {})
    .filter(([, result]) => result.error !== undefined)
    .map(([name, result]) => `${name}: ${result.error}`);
  if (repo.error !== undefined) errors.unshift(repo.error);
  if (!errors.length && fullHistory && repo.results?.historyFull?.rows === undefined) {
    errors.push('historyFull: missing verified row count');
  }
  if (errors.length) {
    if (run.status === 0) console.error(`${repo.path}: ${errors.join('; ')}`);
    process.exitCode ||= 1;
  }
}
console.log(`\nRaw results: ${out}`);
