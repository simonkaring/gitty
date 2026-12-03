import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** CDP endpoint of a WebView2 started with WEBVIEW2_USER_DATA_FOLDER=profile and --remote-debugging-port=0. */
export async function webviewEndpoint(profile, child, deadline) {
  const files = [join(profile, 'EBWebView', 'DevToolsActivePort'), join(profile, 'DevToolsActivePort')];
  while (performance.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Gitty exited before its WebView was available.');
    for (const file of files) {
      // EBUSY: WebView2 still has the file open while writing it; retry on the next poll.
      const text = await readFile(file, 'utf8').catch(error => { if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error; });
      const [port, path] = text?.trim().split(/\r?\n/) ?? [];
      if (/^\d{1,5}$/.test(port ?? '') && Number(port) > 0 && Number(port) <= 65535 && /^\/devtools\/browser\/[\w-]+$/.test(path ?? '')) {
        return `ws://127.0.0.1:${port}${path}`;
      }
    }
    await delay(25);
  }
  throw new Error('Timed out waiting for a loopback WebView2 endpoint in the fresh profile.');
}

/** Default working directory for fixtures, probe builds and results. */
export function benchDir() {
  return process.env.GITTY_BENCH_DIR ?? join(tmpdir(), 'gitty-bench');
}

/** `--key value` and bare `--flag` arguments; comma lists stay strings. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function table(headers, rows) {
  const cells = [headers, ...rows].map(row => row.map(cell => cell === null || cell === undefined ? '–' : String(cell)));
  const widths = headers.map((_, i) => Math.max(...cells.map(row => row[i].length)));
  const line = row => `| ${row.map((cell, i) => cell.padEnd(widths[i])).join(' | ')} |`;
  return [line(cells[0]), `| ${widths.map(w => '-'.repeat(w)).join(' | ')} |`, ...cells.slice(1).map(line)].join('\n');
}

export const ms = value => value === null || value === undefined ? null : value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value.toFixed(value < 10 ? 1 : 0)} ms`;
export const mb = bytes => bytes === null || bytes === undefined ? null : `${(bytes / 1024 / 1024).toFixed(0)} MB`;
