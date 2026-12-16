import { spawnSync } from 'node:child_process';

const env = { ...process.env };
if (process.platform === 'win32') {
  // Keep the host's Git config out of fixtures; tests can override these on their Git child.
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG(?:_(?:GLOBAL|SYSTEM|NOSYSTEM|COUNT|PARAMETERS))?$/i.test(key)) {
      delete env[key];
    }
  }
  env.GIT_CONFIG_GLOBAL = 'NUL';
  env.GIT_CONFIG_NOSYSTEM = '1';
}

const result = spawnSync('cargo', ['test', ...process.argv.slice(2)], { env, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
