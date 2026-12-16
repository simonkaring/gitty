// Disposable G1-05 model. Only the parent creates/mutates a repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const paths = ['partial', 'missing', 'untracked'];
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
Object.assign(env, {
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0',
});

function snapshot(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, env });
  const identity = [root, join(root, '.git')].map(path => {
    const stat = lstatSync(path, { bigint: true });
    assert.ok(stat.isDirectory());
    return `${path}:${stat.dev}:${stat.ino}`;
  });
  const files = paths.map(name => {
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    assert.ok(stat.isFile());
    return { mode: stat.mode, bytes: readFileSync(path, 'base64') };
  });
  return {
    identity,
    head: git('symbolic-ref', 'HEAD').toString('base64'),
    tip: git('rev-parse', '--verify', 'HEAD').toString().trim(),
    entries: git('ls-files', '--stage', '-z').toString('base64'),
    index: readFileSync(join(root, '.git', 'index'), 'base64'),
    files,
  };
}

function preview() {
  const { pre, post } = JSON.parse(readFileSync('record.json', 'utf8'));
  const current = snapshot(join(process.cwd(), 'repo'));
  if (!isDeepStrictEqual(current, post)) return { refused: true };
  return paths.map((name, i) => ({
    name,
    action: !pre.files[i] ? 'remove' : !post.files[i] ? 'create' : 'replace',
    bytes: pre.files[i] ? Buffer.byteLength(pre.files[i].bytes, 'base64') : null,
  }));
}

function check(dir) {
  const root = join(dir, 'repo');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { cwd: dir, env });
  const put = (name, data) => writeFileSync(join(root, name), data);
  const restart = () => {
    const before = snapshot(root);
    const result = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--preview'], {
      cwd: dir, env,
    });
    assert.deepEqual(snapshot(root), before);
    return JSON.parse(result);
  };
  execFileSync('git', ['init', '-q', '--template=', '-b', 'main', 'repo'], { cwd: dir, env });
  put('partial', 'base');
  put('missing', 'present');
  git('add', '--', 'partial', 'missing');
  const author = ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid'];
  git(...author, 'commit', '-qm', 'base');
  put('partial', 'staged');
  git('add', '--', 'partial');
  const discarded = Buffer.from([0, 255, 13, 10]);
  put('partial', discarded);
  rmSync(join(root, 'missing'));
  put('untracked', '');
  const pre = snapshot(root);
  git('restore', '--worktree', '--', 'partial', 'missing');
  git('clean', '-fq', '--', 'untracked');
  const post = snapshot(root);
  assert.equal(post.entries, pre.entries);
  assert.equal(post.tip, pre.tip);
  assert.equal(post.head, pre.head);
  assert.deepEqual(post.files.map(file => file && Buffer.from(file.bytes, 'base64').toString()),
    ['staged', 'present', null]);
  const record = join(dir, 'record.json');
  writeFileSync(record, JSON.stringify({ pre, post }), { flag: 'wx', mode: 0o600 });
  assert.deepEqual(Buffer.from(JSON.parse(readFileSync(record)).pre.files[0].bytes, 'base64'), discarded);
  assert.deepEqual(restart(), [
    { name: 'partial', action: 'replace', bytes: 4 },
    { name: 'missing', action: 'remove', bytes: null },
    { name: 'untracked', action: 'create', bytes: 0 },
  ]);
  for (const [i, name] of paths.entries()) {
    put(name, 'newer!');
    assert.deepEqual(restart(), { refused: true });
    if (post.files[i]) put(name, Buffer.from(post.files[i].bytes, 'base64'));
    else rmSync(join(root, name));
  }
  assert.deepEqual(snapshot(root), post);
  git('branch', 'same-tip');
  git('symbolic-ref', 'HEAD', 'refs/heads/same-tip');
  assert.deepEqual(restart(), { refused: true });
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  assert.deepEqual(snapshot(root), post);
  const tip = git(...author, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'new tip').toString().trim();
  git('update-ref', 'refs/heads/main', tip, post.tip);
  assert.notEqual(tip, post.tip);
  assert.deepEqual(snapshot(root), { ...post, tip });
  assert.deepEqual(restart(), { refused: true });
  git('update-ref', 'refs/heads/main', post.tip, tip);
  assert.deepEqual(snapshot(root), post);

  const stats = git('ls-files', '--debug', '--', 'missing');
  utimesSync(join(root, 'missing'), 946684800, 946684800);
  git('update-index', '--refresh');
  assert.notDeepEqual(git('ls-files', '--debug', '--', 'missing'), stats);
  const refreshed = snapshot(root);
  assert.notEqual(refreshed.index, post.index);
  assert.deepEqual(refreshed, { ...post, index: refreshed.index });
  assert.deepEqual(restart(), { refused: true });

  writeFileSync(join(root, '.git', 'index'), Buffer.from(post.index, 'base64'));
  assert.deepEqual(snapshot(root), post);
  git('update-index', '--chmod=+x', 'partial');
  assert.notEqual(snapshot(root).entries, post.entries);
  assert.deepEqual(restart(), { refused: true });
  console.log(`G1-05 passed: ${process.platform}, ${git('--version').toString().trim()}`);
}

if (process.argv[2] === '--preview') {
  process.stdout.write(JSON.stringify(preview()));
} else {
  const dir = mkdtempSync(join(tmpdir(), 'gitty-recovery-'));
  try {
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
